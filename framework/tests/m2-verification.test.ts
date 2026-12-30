import { generateKeyPairSync, sign } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { startControlPlane, type ControlPlaneOptions } from "@client-agent-os/control-plane";
import { ReproBundleSchema, type CandidateManifest, type VerificationProfile } from "@client-agent-os/core-types";
import { applyVerification, type RequirementRecord } from "@client-agent-os/durable-engine";
import { encodePng, freezePlatformRound, readPlatformReceipt, readJvmReceipt, readVerification, runCiJob, sha256 } from "@client-agent-os/verifier-engine";
import { platformFixture } from "./platform-fixture.js";
import { replayOf } from "../apps/control-plane/src/inspector.js";
import { draftPlan } from "../packages/durable-engine/src/verification-review.js";
import * as workflows from "../packages/durable-engine/src/workflows.js";
import { fixturePlan, fixtureRunner, testCard } from "./acceptance-fixture.js";

const cleanup: Array<() => void | Promise<void>> = [];
afterEach(async () => {
  vi.restoreAllMocks();
  while (cleanup.length) await cleanup.pop()!();
});

async function start(opts: ControlPlaneOptions = {}, automatic = false) {
  const root = mkdtempSync(join(tmpdir(), "aos-m2-"));
  cleanup.push(() => rmSync(root, { recursive: true, force: true }));
  const ci = fixtureRunner(root);
  const cp = await startControlPlane({ seedDemo: false, configPath: "agentic.config.example.yaml", port: 0,
    sqlitePath: join(root, "test.db"), artifactsDir: root, ciPublicKey: ci.publicKey, approvedModules: ["shared"], ...opts });
  cleanup.push(cp.close);
  const api = async (path: string, body?: object, status = 200) => {
    const res = await fetch(cp.url + "/api/" + path, { method: body ? "POST" : "GET",
      headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
    const data = await res.json();
    expect(res.status, JSON.stringify(data).slice(0, 150)).toBe(status);
    return data;
  };
  const card = testCard();
  card.changedFiles = ["shared/src/Feature.kt"];
  card.acceptanceContract!.methodHints = card.acceptanceContract!.reproTestScenarios.map((_, i) =>
    ({ scenario: i + 1, method: "Suite#test" }));
  vi.spyOn(workflows, "runSpec2KmpFeatureWorkflow").mockResolvedValue(card);
  const { requirement } = await api("requirements", { title: "收藏入口", prdMarkdown: "点击后加入收藏", platforms: ["android", "ios"] });
  const path = "requirements/" + requirement.reqId;
  await api(path + "/clarify", { autoDevelop: !automatic, autoAdvance: automatic, driverMode: "triad", runLiveTier0Gradle: true });
  if (automatic) await vi.waitFor(async () => expect((await api("jobs?pending=verify")).jobs.length).toBe(1));
  const draft = await api(path + "/candidate") as CandidateManifest;
  const freeze = async () => {
    await api(path + "/verification-plan", { candidateId: draft.candidateId, plan: fixturePlan(draft) });
    return await api(path + "/candidate") as CandidateManifest;
  };
  const current = async () => (await api("requirements")).requirements[0];
  return { root, url: cp.url, api, ci, path, draft, freeze, current };
}

describe("M2 · 复核、复测与分发", () => {
  it("uses frozen KMP targets in the common platform protocol without rewriting a legacy manifest", async () => {
    const { freeze, api, path } = await start();
    const m = await freeze(), ci = platformFixture();
    const round = freezePlatformRound(m, { publicKey: ci.publicKey, profile: ci.profile,
      issuedAt: new Date().toISOString(), attemptId: "attempt-001", previousAttemptId: null });
    expect(round.tasks.map(({ buildTaskId, ...target }) => target)).toEqual(m.plan.targets);
    ci.write(round);
    expect(readPlatformReceipt(ci.root, round, ci.publicKey).platforms.map(p => p.qaReady)).toEqual([true, true]);
    expect(await api(path + "/candidate")).toEqual(m);
  });

  it("routes a scoped worker, derives mappings from signed XML and rejects stale or cross-scope evidence", async () => {
    const keys = generateKeyPairSync("ed25519");
    const key = keys.publicKey.export({ type: "spki", format: "pem" }).toString();
    const { root, url, api, path, draft, ci, current } = await start({ jvmPublicKey: key }, true);
    const job = (await api("jobs?pending=verify")).jobs[0];
    expect(job.action).toBe("verify-shared");
    await api("jobs/" + job.jobId + "/claim", { scope: "platform" }, 409);
    const first = await api(path + "/verification-draft");
    const xml = Buffer.from('<testsuite><testcase classname="Suite" name="test[jvm]"/></testsuite>');
    const result = await runCiJob({ url, scope: "shared", job: job.jobId, execute: async ({ attemptId, manifest }) => {
      const dir = join(root, "verification", manifest.candidateId, "runs", attemptId);
      mkdirSync(dir, { recursive: true });
      const bytes = Buffer.from(JSON.stringify({
        schemaVersion: "m2.jvm", candidateId: manifest.candidateId, manifestHash: manifest.manifestHash,
        treeHash: manifest.treeHash, sourceHash: manifest.sourceHash, attemptId, runner: "fixture", toolchain: "test",
        executedAt: new Date().toISOString(), sharedJUnit: [sha256(xml)], passed: true,
      }));
      writeFileSync(join(dir, "jvm.json"), bytes);
      writeFileSync(join(dir, "jvm.sig"), sign(null, bytes, keys.privateKey));
      writeFileSync(join(dir, sha256(xml) + ".xml"), xml);
      expect(() => readJvmReceipt(root, manifest, attemptId, ci.publicKey)).toThrow(/签名/);
      expect(readVerification(root, manifest, attemptId, key).origin).toBe("untrusted");
    } });
    expect(result.status).toBe("completed");
    const r = await current();
    expect(r.candidate.origin).toBe("signed-jvm");
    expect(r.readiness).toMatchObject({ readyForQa: false, readyForIntegration: false });
    const proposal = await api(path + "/verification-draft");
    expect(proposal.plan.mappings).toHaveLength(draft.cases.length);
    expect(proposal.gaps).toHaveLength(3 + draft.visualMatrix.length);
    expect(proposal.complete).toBe(false);
    const plan = fixturePlan(draft);
    const profile: VerificationProfile = { module: draft.contract.module, targets: plan.targets, apiVersion: "v4",
      baselines: plan.baselines.map((b, i) => {
        const { theme, fontScale, stateVariant } = draft.visualMatrix[i]!;
        return { ...b, theme, fontScale, stateVariant };
      }) };
    const ok = draftPlan(draft, r.candidate, profile);
    expect(ok.complete).toBe(true);
    profile.baselines[0]!.stateVariant = "other";
    expect(draftPlan(draft, r.candidate, profile).gaps).toHaveLength(1);
    expect(draftPlan(draft, r.candidate, { ...profile, module: "unrelated" })).toEqual(proposal);
    await api(path + "/verification-plan", { candidateId: draft.candidateId, plan, draftHash: first.draftHash }, 409);
    await api(path + "/verification-plan", { candidateId: draft.candidateId, plan: { ...plan, targets: [] }, draftHash: proposal.draftHash }, 400);
    expect((await current()).candidate.id).toBe(draft.candidateId);
    await api(path + "/verification-plan", { candidateId: draft.candidateId, plan, draftHash: proposal.draftHash });
    const platform = (await api("jobs?pending=verify")).jobs[0];
    expect((await runCiJob({ url, scope: "platform", job: platform.jobId, execute: async ({ attemptId, manifest }) => {
      ci.write(manifest, attemptId);
    } })).status).toBe("completed");
    expect((await current()).readiness).toMatchObject({ readyForQa: true, readyForIntegration: false });
    writeFileSync(join(root, "verification", draft.candidateId, "runs", job.jobId, sha256(xml) + ".xml"), "changed");
    expect(() => readJvmReceipt(root, draft, job.jobId, key)).toThrow(/摘要/);
  });

  it("compares real slots across attempts, flags misses without reusing results and restricts package downloads", async () => {
    const { root, api, path, ci, url, freeze } = await start();
    const m = await freeze();
    const run = async (attemptId: string) => (await api(path + "/qa/run-tests", { candidateId: m.candidateId, attemptId })).requirement;
    const file = ci.write(m, "approved");
    const good = await run("approved");
    const rc = good.candidate;
    const p = rc.checks[0];
    const first = p.visuals[0];
    const get = (suffix: string) => fetch(url + "/api/" + path + "/" + suffix);
    const build = "build/" + rc.id + "/approved/android/" + p.artifactSha256;
    expect((await get(build)).status).toBe(200);
    expect((await get("diff/approved/" + first.referenceSha256 + "/" + first.actualSha256 + ".png")).status).toBe(200);
    const apk = readFileSync(join(file, "android.apk"));
    writeFileSync(join(file, "android.apk"), "changed");
    expect((await get(build)).status).toBe(409);
    await api(path + "/approve", { candidateId: rc.id, attemptId: "approved" }, 409);
    writeFileSync(join(file, "android.apk"), apk);
    expect((await api(path + "/approve", { candidateId: rc.id, attemptId: "approved" })).requirement.readiness.readyForIntegration).toBe(true);
    ci.write(m, "broken", (b, dir) => {
      const img = encodePng(2, 2, Buffer.alloc(16, 0));
      b.reports[0]!.visuals[0]!.actualSha256 = sha256(img);
      writeFileSync(join(dir, sha256(img) + ".png"), img);
      b.reports[0]!.visuals.pop();
    });
    const broken = await run("broken");
    expect(broken.candidate.comparison.missed).toContain("android/" + first.slotId);
    expect(broken.candidate.comparison.visuals[0].delta).toBe("变化");
    expect(broken.candidate.comparison.visuals.some((v: { delta: string }) => v.delta === "未覆盖")).toBe(true);
    expect(broken.readiness.readyForIntegration).toBe(false);
    expect((await get(build)).status).toBe(404);
    expect((await get("compare/" + rc.id + "/approved/" + first.actualSha256 + ".png")).status).toBe(200);
    ci.write(m, "fixed");
    const next = await run("fixed");
    expect(next.candidate.comparison.visuals[0]).toMatchObject({ delta: "已修复", historic: "与已验收画面一致" });
    expect(next.candidate.reviewedAt).toBeUndefined();
    expect(readVerification(root, m, "fixed", ci.publicKey).origin).toBe("signed-ci");
  });

  it("quarantines reports without a matching build and strips arbitrary payloads before replay", async () => {
    const { api, current, ci, freeze } = await start();
    const m = await freeze();
    ci.write(m, "live");
    await api("requirements/" + m.reqId + "/qa/run-tests", { candidateId: m.candidateId, attemptId: "live" });
    const b = ReproBundleSchema.parse({ kind: "bug", bundleId: "rb-1", title: "error", description: "failure",
      route: "/cart?token=leak", deviceModel: "Pixel", osVersion: "android", platform: "android",
      stateSnapshot: { reqId: m.reqId, candidateId: m.candidateId, attemptId: "stale", isLoading: true, user: "leak" },
      recentIntents: [{ name: "SubmitOrder", offsetMs: -1, payload: { id: "leak" } }],
      networkHar: [{ method: "POST", url: "https://example.com/leak", requestBody: "leak", status: 504, durationMs: 30 }] });
    for (const reqId of [m.reqId, "REQ-MISSING"]) expect((await api("inspector/ingest", { bundle: b, reqId }, 202)).routedTo).toBe("triage");
    expect((await api("inspector/triage")).incidents).toHaveLength(1);
    expect((await current()).qaBugs).toHaveLength(0);
    expect(JSON.stringify(replayOf(b))).not.toContain("leak");
    expect(replayOf(b)).toMatchObject({ flags: { isLoading: true }, sequence: [{ name: "SubmitOrder" }], requests: [{ status: 504 }] });
  });

  it("binds an authorized device report to one build, preserves replay data and requires a fresh candidate", async () => {
    const { api, current, ci, path, freeze } = await start();
    const m = await freeze();
    ci.write(m, "phone");
    await api(path + "/qa/run-tests", { candidateId: m.candidateId, attemptId: "phone" });
    const check = (await current()).candidate.checks[0];
    await api(path + "/automation", { revision: m.revision, command: "start", driverMode: "triad", runLiveTier0Gradle: true });
    const fix = vi.spyOn(workflows, "runBug2VerifiedPRWorkflow").mockResolvedValue({
      ...testCard(), decision: "READY_FOR_QA_DESIGNER", changedFiles: ["shared/src/Feature.kt"], acceptanceContract: undefined,
      workflowKind: "bug_to_verified_pr", reproTransition: "RED_TO_GREEN", regressionTests: ["Suite#V1-T1"],
    });
    const snapshot = { reqId: m.reqId, candidateId: m.candidateId, attemptId: "phone",
      buildId: check.build.buildId, artifactSha256: "0".repeat(64), isLoading: true };
    const report = { driverMode: "triad", runLiveTier0Gradle: true, bundle: {
      kind: "bug", bundleId: "checkout-retry", title: "网络重试", description: "提交超时", deviceModel: "Pixel",
      route: "/cart?token=private", osVersion: "android", platform: "android", stateSnapshot: snapshot,
      recentIntents: [{ name: "SubmitOrder", offsetMs: -1, payload: { user: "private" } }],
    } };
    expect((await api("inspector/ingest", report, 202)).routedTo).toBe("triage");
    expect(fix).not.toHaveBeenCalled();
    snapshot.artifactSha256 = check.build.sha256;
    const job = await api("inspector/ingest", report, 202);
    expect(job.routedTo).toBe("repair");
    await vi.waitFor(async () => expect((await api("jobs/" + job.jobId)).status).toBe("completed"));
    expect(fix).toHaveBeenCalledTimes(1);
    const replay = fix.mock.calls[0]![0];
    expect(replay).toMatchObject({ route: "/cart", recentIntents: [{ name: "SubmitOrder" }], stateSnapshot: { isLoading: true } });
    expect(JSON.stringify(replay)).not.toContain("private");
    const updated = await current();
    expect(updated.qaBugs[0].reportedOn).toMatchObject({ candidateId: m.candidateId, attemptId: "phone", buildId: check.build.buildId });
    expect(updated.candidate.parentId).toBe(m.candidateId);
    expect(updated.readiness.readyForQa).toBe(false);
    expect((await api("inspector/triage")).incidents).toEqual([]);
  });

  it("does not allow a green suite to hide a missing reproduction method", async () => {
    const { current, ci, freeze, root } = await start();
    const m = await freeze();
    const r: RequirementRecord = await current();
    ci.write(m, "fixture");
    const evidence = readVerification(root, m, "fixture", ci.publicKey);
    r.qaBugs.push({ reproduction: { methods: [{ method: "Suite#missing", red: "a", green: "b" }] } } as RequirementRecord["qaBugs"][number]);
    applyVerification(r, evidence);
    expect(r.candidate?.codeCheckFailed).toBe(true);
    expect(r.qaBugs[0]!.retest).toMatchObject({ passed: false, missing: ["Suite#missing"] });
  });
});
