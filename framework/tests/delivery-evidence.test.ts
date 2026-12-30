import { execFileSync } from "node:child_process";
import { startControlPlane } from "@client-agent-os/control-plane";
import { DatabaseSync } from "node:sqlite";
import { testCard, fixtureApp, fixturePlan, fixtureRunner, fixtureZip } from "./acceptance-fixture.js";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { loadAgenticConfig } from "@client-agent-os/core-types";
import { computeReleaseReadiness, RequirementLifecycleStore, SqliteWorkflowStore, type RequirementRecord, type ReleaseReadinessSummary } from "@client-agent-os/durable-engine";
import * as workflows from "../packages/durable-engine/src/workflows.js";
import { createIsolatedSandbox, runKmpTier0Verification, sha256, inspectArtifact, parseJUnit, readVerification } from "@client-agent-os/verifier-engine";
import { parsePlannerOutput } from "../packages/durable-engine/src/acceptance.js";

const temps: string[] = [];
function temp() {
  const dir = mkdtempSync(join(tmpdir(), "aos-evidence-"));
  temps.push(dir);
  return dir;
}

afterEach(() => {
  vi.restoreAllMocks();
  for (const dir of temps.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe("Independent verification", () => {
  it("binds a signed platform attempt and all approvals to a frozen manifest, never to a release", async () => {
    // Only exercise the acceptance policy here, with a synthetic card and fixture bytes in a private database.
    const dir = temp();
    const store = new SqliteWorkflowStore(":memory:");
    const db = join(dir, "db.sqlite");
    const ci = fixtureRunner(dir);
    const options = { ciPublicKey: ci.publicKey };
    let reqs = new RequirementLifecycleStore(db, options);
    const config = loadAgenticConfig("agentic.config.example.yaml");
    const card = testCard();
    vi.spyOn(workflows, "runSpec2KmpFeatureWorkflow").mockResolvedValue(card);
    try {
      const { reqId } = reqs.createRequirement({ platforms: ["android", "ios"], title: "收藏入口", prdMarkdown: "点击后加入收藏" });
      reqs.confirmClarifications(reqId);
      const { requirement } = await reqs.executeKmpDevAndReview(reqId, { store, config });
      const rc = requirement.candidate!;
      expect(reqs.exportCandidate(reqId)).toMatchObject({
        candidateId: rc.id, sourceHash: rc.sourceHash, patch: "patch", baseRevision: card.baseRevision,
      });
      const initial = reqs.exportCandidate(reqId);
      expect(requirement.testCases.every(c => c.status === "uncovered")).toBe(true);
      expect(() => reqs.approveCandidate(reqId, rc.id)).toThrow();
      const plan = fixturePlan(initial);
      expect(() => reqs.freezeVerificationPlan(reqId, rc.id, { ...plan, mappings: [...plan.mappings, plan.mappings[0]] })).toThrow(/重复/);
      expect(() => reqs.freezeVerificationPlan(reqId, rc.id, { ...plan, baselines: plan.baselines.map(b => ({
        ...b, fileKey: "figma-demo-kmp-checkout",
      })) })).toThrow(/基线/);
      reqs.freezeVerificationPlan(reqId, rc.id, plan);
      const manifest = reqs.exportCandidate(reqId);
      const candidateId = manifest.candidateId;
      expect(manifest.parentId).toBe(rc.id);
      expect(manifest.sourceHash).toBe(initial.sourceHash);
      expect(manifest.designHash).not.toBe(initial.designHash);
      const verify = async (attempt: string) => computeReleaseReadiness(await reqs.runQaTestSuite(reqId, dir, attempt));
      expect((await verify("absent")).readyForQa).toBe(false);
      ci.write(manifest, "positive");
      expect(await verify("positive")).toMatchObject({ codeVerified: true, readyForQa: true, readyForIntegration: false });
      expect(reqs.getRequirement(reqId)!.testCases[0]!.lastRunMs).toBeUndefined();
      expect(reqs.getRequirement(reqId)!.testCases[1]!.lastRunMs).toBe(12);
      await expect(verify("positive")).rejects.toThrow(/已归档/);
      expect(() => reqs.approveCandidate(reqId, candidateId, "older")).toThrow();
      const approved = reqs.approveCandidate(reqId, candidateId, "positive");
      expect(computeReleaseReadiness(approved)).toMatchObject({
        codeVerified: true, readyForQa: true, readyForIntegration: true, readyForRelease: false, released: false,
      });
      expect(reqs.buildWorkspaceOverview().metrics).toEqual({ total: 1, ready: 1, withoutRd: 0, interventions: 1 });
      expect(reqs.buildWorkspaceOverview().previewBuilds).toHaveLength(2);
      reqs.close();
      reqs = new RequirementLifecycleStore(db, options);
      expect(reqs.getRequirement(reqId)!.currentStage).toBe("integration_ready");
      expect(reqs.exportCandidate(reqId)).toEqual(manifest);
      ci.write(manifest, "rebuild", b => { b.reports[0]!.buildId = "rebuild"; });
      expect(await verify("rebuild")).toMatchObject({ readyForQa: true, readyForIntegration: false });
      expect(reqs.getRequirement(reqId)!.candidate!.reviewedAt).toBeUndefined();
      expect(() => reqs.approveCandidate(reqId, candidateId, "positive")).toThrow();
      reqs.approveCandidate(reqId, candidateId, "rebuild");
      ci.write(manifest, "channel", b => { b.reports[0]!.channel = "different"; });
      expect((await verify("channel")).readyForQa).toBe(false);
      expect(reqs.buildWorkspaceOverview().previewBuilds).toHaveLength(1);

      const inspect = (id: string) => readVerification(dir, manifest, id, ci.publicKey);
      const negative = (id: string, change: Parameters<typeof ci.write>[2]) => {
        ci.write(manifest, id, change);
        return inspect(id).platforms[0]!;
      };
      expect(negative("duplicate", b => b.reports.push(b.reports[0]!)).blockers[0]).toMatch(/平台报告重复/);
      expect(negative("reused", b => b.reports[0]!.junit.push(...b.sharedJUnit)).blockers[0]).toMatch(/重复/);
      expect(negative("version", b => { b.manifestHash = "0".repeat(64); }).blockers[0]).toMatch(/清单摘要/);
      expect(negative("tree", b => { b.treeHash = "0".repeat(40); }).blockers[0]).toMatch(/源码树/);
      expect(negative("missing", b => { b.reports.shift(); }).blockers[0]).toMatch(/缺少平台/);
      expect(negative("wrong-os", (b, out) => {
        b.reports[0]!.artifactSha256 = b.reports[1]!.artifactSha256;
        writeFileSync(join(out, "android.apk"), readFileSync(join(out, "ios.ipa")));
      }).qaReady).toBe(false);
      expect(negative("tampered", (_, out) => writeFileSync(join(out, "android.apk"), "changed")).blockers[0]).toMatch(/摘要/);
      const missing = negative("state", b => { b.reports[0]!.visuals = b.reports[0]!.visuals.filter(v => v.stateVariant === "default"); });
      expect(missing.qaReady).toBe(true);
      expect(missing.visualPassed).toBe(false);
      expect(missing.visuals.filter(v => v.status === "blocked").map(v => v.stateVariant)).toEqual(["long_text", "network_error"]);
      expect(negative("extra", b => { b.reports[0]!.visuals.push(b.reports[0]!.visuals[0]!); }).visualPassed).toBe(false);
      expect(negative("wrong-state", b => { b.reports[0]!.visuals[0]!.stateVariant = "empty"; }).visualPassed).toBe(false);
      expect(negative("baseline", b => { b.reports[0]!.visuals[0]!.designVersion = "newer"; }).visualPassed).toBe(false);
      expect(negative("png", b => { b.reports[0]!.visuals[0]!.actualSha256 = "3".repeat(64); }).visualPassed).toBe(false);
      expect(negative("source", b => { Object.assign(b.reports[0]!.visuals[0]!, { source: "local-token-render" }); }).qaReady).toBe(false);
      expect(negative("skip", (b, out) => {
        const xml = Buffer.from('<testsuite><testcase classname="Device" name="launch"><skipped/></testcase></testsuite>');
        writeFileSync(join(out, sha256(xml) + ".xml"), xml);
        b.reports[0]!.junit = [sha256(xml)];
      }).smokePassed).toBe(false);
      const unsigned = ci.write(manifest, "signed");
      writeFileSync(join(unsigned, "bundle.sig"), "no");
      expect(inspect("signed").origin).toBe("untrusted");
      expect(readVerification(dir, manifest, "positive").origin).toBe("untrusted");
      const updated = reqs.updateClarification(reqId, "CL-02", "取消收藏时展示撤销入口");
      expect(updated.candidate).toBeUndefined();
      expect(reqs.archivedManifest(reqId, manifest.candidateId)).toEqual(manifest);
      expect(computeReleaseReadiness(updated).readyForIntegration).toBe(false);
      expect(reqs.buildWorkspaceOverview().previewBuilds).toHaveLength(0);
      const history = reqs.acceptanceHistory(reqId);
      expect(history.find(h => h.kind === "review" && h.snapshot.candidate.attemptId === "positive")!.decision.readyForIntegration).toBe(true);
      expect(history.filter(h => h.kind === "verification")).toHaveLength(4);
      const sql = new DatabaseSync(db);
      try {
        expect(() => sql.exec("UPDATE acceptance_events SET kind='mutated'")).toThrow(/append-only/);
        expect(() => sql.exec("DELETE FROM acceptance_manifests")).toThrow(/append-only/);
      } finally { sql.close(); }
    } finally {
      reqs.close();
      store.close();
    }
  });

  it("reads only pinned CI files over HTTP and never carries design or QA sign-offs to a new build", async () => {
    const root = temp();
    const ci = fixtureRunner(root);
    const sqlitePath = join(root, "state.sqlite");
    const reqs = new RequirementLifecycleStore(sqlitePath);
    const store = new SqliteWorkflowStore(":memory:");
    const config = loadAgenticConfig("agentic.config.example.yaml");
    const card = testCard();
    const fix = { ...card, acceptanceContract: undefined, decision: "READY_FOR_QA_DESIGNER" as const };
    vi.spyOn(workflows, "runSpec2KmpFeatureWorkflow").mockResolvedValue(card);
    vi.spyOn(workflows, "runUIWalkthroughFixWorkflow").mockResolvedValue({ ...fix, workflowKind: "ui_walkthrough_fix" });
    vi.spyOn(workflows, "runBug2VerifiedPRWorkflow").mockResolvedValue({
      ...fix, workflowKind: "bug_to_verified_pr", reproTransition: "RED_TO_GREEN", regressionTests: ["Suite#V1-T1"],
    });
    const cp = await startControlPlane({ sqlitePath, port: 0, artifactsDir: root, ciPublicKey: ci.publicKey,
      seedDemo: false, configPath: "agentic.config.example.yaml" });
    try {
      const { reqId } = reqs.createRequirement({ title: "收藏入口", prdMarkdown: "点击后加入收藏", platforms: ["android", "ios"] });
      reqs.confirmClarifications(reqId);
      await reqs.executeKmpDevAndReview(reqId, { store, config });
      const { issue } = await reqs.submitAndAutoFixUiIssue(reqId, { platform: "ios", theme: "light", fontScale: 1,
        pinX: 0, pinY: 0, note: "布局" }, { store, config });
      const { bug } = await reqs.submitAndAutoFixQaBug(reqId, { platform: "android", title: "收藏", description: "操作失败" }, { store, config });
      const url = cp.url + "/api/requirements/" + reqId;
      const post = (action: string, body: object) => fetch(url + "/" + action, {
        method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body),
      });
      const decode = async (response: Response) => {
        expect(response.status).toBe(200);
        return (await response.json() as { requirement: RequirementRecord & { readiness: ReleaseReadinessSummary } }).requirement;
      };
      const draft = reqs.exportCandidate(reqId);
      expect((await post("verification-plan", { candidateId: draft.candidateId, plan: fixturePlan(draft) })).status).toBe(200);
      const m = reqs.exportCandidate(reqId);
      const token = { candidateId: m.candidateId, attemptId: "first" };
      const interrupted = reqs.recordDiagnosticFailure(reqId, m.candidateId, "interrupted");
      expect(computeReleaseReadiness(interrupted).codeVerified).toBe(false);
      expect(reqs.acceptanceHistory(reqId)[0]!.evidence.diagnostic.passed).toBe(false);
      expect((await post("qa/run-tests", { ...token, attemptId: "../bad" })).status).toBe(400);
      expect((await post("qa/run-tests", { candidateId: draft.candidateId, attemptId: "stale" })).status).toBe(409);
      const forged = await post("qa/run-tests", { ...token, attemptId: "absent", passed: true, tests: [], visual: "passed",
        ciPublicKey: ci.publicKey, artifactsDir: root });
      expect((await decode(forged)).readiness.readyForQa).toBe(false);
      ci.write(m, "first");
      const result = await decode(await post("qa/run-tests", token));
      expect(result.readiness.readyForQa).toBe(true);
      expect(result.readiness.codeVerified).toBe(true);
      const hash = result.candidate!.checks[0]!.visuals![0]!.actualSha256;
      expect((await fetch(url + "/proof/first/" + hash + ".png")).status).toBe(200);
      expect((await post("approve", token)).status).toBe(200);
      expect((await post("ui-issues/" + issue.issueId + "/accept", token)).status).toBe(200);
      expect((await post("qa/bugs/" + bug.bugId + "/close", token)).status).toBe(200);
      expect(computeReleaseReadiness(reqs.getRequirement(reqId)!).readyForIntegration).toBe(true);
      ci.write(m, "second", (bundle, dir) => {
        const updated = fixtureApp(root, "simulator");
        writeFileSync(join(dir, "ios.ipa"), updated);
        bundle.reports[1]!.artifactSha256 = sha256(updated);
      });
      const changed = await decode(await post("qa/run-tests", { ...token, attemptId: "second" }));
      expect(changed.readiness.readyForQa).toBe(false);
      expect(changed.readiness.readyForIntegration).toBe(false);
      expect(changed.uiIssues[0]!.status).toBe("ready_for_designer");
      expect(changed.qaBugs[0]!.status).toBe("ready_for_qa");
      expect((await post("qa/bugs/" + bug.bugId + "/close", token)).status).toBe(409);
      expect((await fetch(url + "/proof/first/" + hash + ".png")).status).toBe(404);
      expect(await (await fetch(url + "/history/" + draft.candidateId + "/manifest")).json()).toEqual(draft);
      const events = reqs.acceptanceHistory(reqId);
      expect(events.find(e => e.kind === "qa-signoff")!.snapshot.qaBugs[0].acceptedAttempt).toBe("first");
    } finally { await cp.close(); reqs.close(); store.close(); }
  });

  it("classifies application payloads independently from filename and architecture", () => {
    const dir = temp();
    expect(inspectArtifact(fixtureApp(dir, "simulator"))).toBe("ios-simulator");
    expect(inspectArtifact(fixtureApp(dir, "framework"))).toBe("framework-only");
    expect(inspectArtifact(fixtureZip(dir, "shared", { "shared-kmp.jar": "shared" }))).toBe("shared-jar");
    expect(inspectArtifact(Buffer.from("fake artifact"))).toBe("unknown");
    expect(parseJUnit(Buffer.from('<testsuite><testcase name="x" classname="X"><failure/></testcase></testsuite>'))[0]!.status).toBe("error");
    expect(() => parseJUnit(Buffer.from('<testsuite><testcase name="x">'))).toThrow();
  });

  it("replays a candidate in a nested git project without touching the original checkout", async () => {
    const root = temp();
    const project = join(root, "example");
    mkdirSync(project);
    const git = (...args: string[]) => execFileSync("git", args, { cwd: root });
    git("init", "-q");
    writeFileSync(join(project, "app.kt"), "baseline\n");
    git("add", "--", "example/app.kt");
    git("-c", "user.name=Test", "-c", "user.email=test@example.invalid", "commit", "-qm", "fixture");
    const first = await createIsolatedSandbox(project, "first");
    let patch: string;
    let tree: string;
    try {
      writeFileSync(join(first.cwd, "app.kt"), "round-one\n");
      writeFileSync(join(first.cwd, "extra.kt"), "new-file\n");
      patch = await first.getUnifiedDiff(true);
      tree = await first.treeForPatch!(patch);
    } finally { await first.cleanup(); }
    const second = await createIsolatedSandbox(project, "second", undefined, { baseRevision: first.baseRevision!, patch });
    try {
      expect(second.baselineTree).toBe(tree);
      expect(readFileSync(join(second.cwd, "app.kt"), "utf8")).toBe("round-one\n");
      expect(readFileSync(join(second.cwd, "extra.kt"), "utf8")).toBe("new-file\n");
      expect(await second.getUnifiedDiff()).toBe("");
      writeFileSync(join(second.cwd, "app.kt"), "round-two\n");
      expect(await second.getUnifiedDiff()).toContain("-round-one");
      expect(await second.getUnifiedDiff(true)).toContain("-baseline");
      expect(readFileSync(join(project, "app.kt"), "utf8")).toBe("baseline\n");
    } finally { await second.cleanup(); }
  });

  it("never converts a missing wrapper, build error or empty test run to an assertion result", async () => {
    const dir = temp();
    expect(await runKmpTier0Verification(dir)).toMatchObject({ executed: false, passed: false });
    for (const code of [0, 1]) {
      writeFileSync(join(dir, "gradlew"), "#!/bin/sh\nexit " + code + "\n", { mode: 0o755 });
      expect(await runKmpTier0Verification(dir)).toMatchObject({ passed: false, failedTests: [], passedTests: [] });
    }
  });

  it("validates planner output and pins the contract to the requested spec", () => {
    const input = { specId: "r-v2", title: "收藏", targetModule: "shared", prdMarkdown: "收藏", platforms: [] };
    expect(parsePlannerOutput("ok", input)).toBeUndefined();
    const plan = {
      contractId: "other", specId: "other", edgeCaseGaps: [], mviStateFields: ["saved"], mviIntents: ["Save"],
      goldenScreenshots: [{ slotId: "default", theme: "light", fontScale: 1, stateVariant: "saved" }],
      analyticsEvents: [], reproTestScenarios: ["恢复后已收藏"],
    };
    expect(parsePlannerOutput(JSON.stringify(plan), input)?.specId).toBe("r-v2");
    expect(parsePlannerOutput(JSON.stringify({ ...plan, reproTestScenarios: [] }), input)).toBeUndefined();
  });
});
