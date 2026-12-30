import { realpathSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { NativeAuthority } from "../apps/control-plane/src/native-authority.js";
import { describe, expect, it } from "vitest";
import { digest, sha256 } from "@client-agent-os/verifier-engine";
import { computeReleaseReadiness, nativeScope, type RequirementRecord } from "@client-agent-os/durable-engine";
import { nativePrompt } from "@client-agent-os/cli-drivers";
import { repairEvidence, type NativeProfile } from "../packages/verifier-engine/native/runtime.js";
import { platformFixture, embedded } from "./platform-fixture.js";
import { publish, setup, trust } from "./device-fixture.js";
import { fixture, publicKey, hash, other, signature, signed } from "./native-candidate-fixture.js";

const issues = [
  { kind: "design", platform: "ios", title: "空标签", steps: "有一个空位", expected: "移除空标签" },
  { kind: "qa", platform: "android", title: "重复标签", steps: "两个同名标签", expected: "只展示一个" },
];
const selection = (r: RequirementRecord) => ({
  revision: r.revision,
  scope: nativeScope(r),
  candidateId: r.candidate!.id,
  attemptId: r.candidate!.attemptId,
  manifestHash: r.candidate!.manifestHash,
});
const signoff = (r: RequirementRecord, role: string, platform: string) => ({
  ...selection(r),
  role,
  platform,
  issueIds:
    role === "qa"
      ? r.qaBugs.filter((x) => x.platform === platform).map((x) => x.bugId)
      : r.uiIssues.filter((x) => x.platform === platform).map((x) => x.issueId),
  caseIds: role === "qa" ? r.testCases.map((x) => x.caseId) : [],
  note: "测试专用人工签收样本",
});
function approved(ci?: ReturnType<typeof platformFixture>) {
  const f = ci
    ? fixture(
        { artifactsDir: realpathSync(ci.root), profiles: [ci.profile], ciPublicKey: ci.publicKey, deviceTrust: trust },
        embedded
      )
    : fixture();
  f.claim();
  f.receive();
  f.approve();
  const current = () => f.store.getRequirement(f.reqId)!;
  const payload = { ...selection(current()), requestId: "feedback-A", issues };
  const submit = (patch: Record<string, unknown> = {}) =>
    f.store.tasks.submit(f.reqId, "native-repairs", { ...payload, ...patch });
  return { ...f, current, payload, submit };
}
describe("Native feedback lifecycle", () => {
  it("enqueues one batch on the exact parent, preserves its approval, and denies stale or unsafe input", () => {
    const { submit, store, reqId, payload, current } = approved();
    for (const bad of [
      { manifestHash: other },
      { scope: other },
      { attemptId: "old" },
      { candidateId: "old" },
      { revision: 3 },
      { issues: [] },
      { issues: [issues[0], issues[0]] },
      { issues: [{ ...issues[1], expected: "支付授权" }] },
      { issues: [{ ...issues[0], platform: "harmonyos" }] },
      { source: "changed" },
      { approved: true },
      { driverMode: "mock" },
    ])
      expect(() => submit(bad)).toThrow();
    const prior = store.deliveryManifest(reqId);
    const job = submit();
    expect(job).toMatchObject({
      node: "fix",
      action: "native-repairs",
      candidateId: prior.candidateId,
      baseAttempt: payload.attemptId,
    });
    expect(submit().jobId).toBe(job.jobId);
    expect(submit({ requestId: "feedback-B" }).jobId).toBe(job.jobId);
    expect(() => submit({ issues: [issues[1]] })).toThrow(/编号/);
    expect(() => submit({ issues: [issues[1]], requestId: "feedback-C" })).toThrow(/批次/);
    expect(current().uiIssues).toHaveLength(1);
    expect(current().qaBugs).toHaveLength(1);
    expect(current().nativeRepair?.ids).toHaveLength(2);
    expect(store.deliveryManifest(reqId)).toEqual(prior);
    expect(store.acceptanceHistory(reqId).filter((e) => e.kind === "native-feedback")).toHaveLength(1);
    expect(() => store.nativeSignoff(reqId, signoff(current(), "designer", "ios"), "designer")).toThrow();
  });
  it("recovers missing feedback and discards forged reviews in the mutable projection", () => {
    const { submit, store, reqId, current } = approved();
    const job = submit();
    const r = current();
    // Simulate a stale projection after the append-only feedback event.
    const forged = {
      ...r,
      nativeRepair: undefined,
      uiIssues: [],
      qaBugs: [],
      nativeReviews: [signoff(r, "qa", "ios")],
    };
    store["db"].prepare("UPDATE requirements SET record_json=? WHERE req_id=?").run(JSON.stringify(forged), reqId);
    const restored = current();
    expect(restored.nativeRepair?.jobId).toBe(job.jobId);
    expect(restored.nativeReviews).toEqual([]);
    expect(restored.uiIssues).toEqual(r.uiIssues);
    expect(restored.qaBugs).toEqual(r.qaBugs);
    expect(store.tasks.nativeCurrent(job, restored)).toBe(true);
  });
  it("invalidates a repair on revision and never merges a late result", () => {
    const { submit, store, reqId, current } = approved();
    submit();
    const j = store.tasks.claim()!;
    store.revise(reqId, 1, { prdMarkdown: "修订后的标签需求", figmaFrameName: "", figmaUrl: "" });
    expect(() => store.tasks.execute(j, () => store.tasks.nativeStep("plan", {}, "stale"))).toThrow();
    expect(current().nativeRepair).toBeUndefined();
    expect(current().candidate).toBeUndefined();
  });
  it("requires parent-bound repair evidence at promotion and resets platform/QA decisions", () => {
    const ci = platformFixture(true),
      f = approved(ci),
      { store, ledger, current, reqId } = f;
    const j = f.submit(),
      parent = store.deliveryManifest(reqId);
    const job = store.tasks.claim()!;
    const result = { status: "review", turn: 1, hash };
    store.tasks.execute(job, () => store.tasks.nativeStep("outcome", result, "ok"));
    store.tasks.settle(job, result);
    const old = ledger.input!;
    expect(() => ledger.request(j.jobId, 1, hash)).toThrow();
    const patch = "cumulative-fix";
    ledger.input = (task, r, authority) => {
      const input = old(task, r, authority);
      return {
        ...input,
        patch,
        subject: {
          ...input.subject,
          jobId: j.jobId,
          patch: sha256(patch),
          parentId: parent.candidateId,
          parentAttempt: j.baseAttempt!,
          repair: {
            parentManifest: parent.manifestHash,
            parentProposal: hash,
            feedback: digest(j.body.repair),
            verification: hash,
          },
        },
      };
    };
    const ticket = ledger.request(j.jobId, 1, hash);
    ledger.runner(j.jobId, "claim", signature({ action: "claim", ticket }));
    const receipt = signed({ ...f.proof, ticket, finishedAt: new Date().toISOString() });
    ledger.receive(j.jobId, receipt);
    expect(current().candidate?.id).toBe(parent.candidateId);
    store.tasks.as("rd", () =>
      ledger.approve(j.jobId, { revision: 1, draft: hash, requestId: "approved-fix", receiptHash: digest(receipt) })
    );
    const r = current();
    expect(r.candidate?.parentId).toBe(parent.candidateId);
    expect(r.candidate?.platformReview).toBeUndefined();
    expect(r.nativeRepair).toBeUndefined();
    expect(r.uiIssues[0]).toMatchObject({ status: "ready_for_designer" });
    expect(r.qaBugs[0]).toMatchObject({ status: "ready_for_qa", reproTransition: "RED_TO_GREEN" });
    expect(computeReleaseReadiness(r)).toMatchObject({
      codeVerified: true,
      readyForQa: false,
      readyForIntegration: false,
    });
    expect(store.archivedManifest(reqId, parent.candidateId)).toEqual(parent);
    expect(() => f.submit({ requestId: "different" })).toThrow();

    // Only fixture receipts, never a real package or device.
    const subject = { candidateId: r.candidate!.id, manifestHash: r.candidate!.manifestHash!, revision: r.revision };
    const build = store.openPlatformRound(reqId, { ...subject, previousAttemptId: null });
    ci.write(build, (receipt) => {
      receipt.runner = "reference-local-build-v1";
      for (const item of receipt.reports) {
        delete item.smoke;
        item.buildId = "20020008";
      }
    });
    const buildReceipt = store.reviewPlatformRound(reqId, { ...subject, attemptId: build.attemptId });
    const scope = { ...subject, attemptId: build.attemptId, buildReceiptHash: buildReceipt.receiptHash };
    const device = store.openDeviceRound(reqId, { ...scope, previousDeviceAttemptId: null });
    publish(ci.root, device);
    store.reviewDeviceRound(reqId, { ...scope, deviceAttemptId: device.deviceAttemptId });
    for (const [role, platform] of [
      ["designer", "ios"],
      ["qa", "android"],
    ] as const) {
      const body = signoff(current(), role, platform);
      expect(() => store.nativeSignoff(reqId, { ...body, issueIds: [] }, role)).toThrow(/清单/);
      store.nativeSignoff(reqId, body, role);
    }
    expect(current().uiIssues[0]).toMatchObject({
      status: "accepted",
      signedBy: "designer",
      acceptedOn: subject.candidateId,
    });
    expect(current().qaBugs[0]).toMatchObject({ status: "closed", signedBy: "qa", acceptedOn: subject.candidateId });
    expect(computeReleaseReadiness(current()).readyForIntegration).toBe(false);
    store.nativeSignoff(reqId, signoff(current(), "designer", "android"), "designer");
    store.nativeSignoff(reqId, signoff(current(), "qa", "ios"), "qa");
    expect(computeReleaseReadiness(current()).readyForIntegration).toBe(true);
  });
  it("requires a red assertion, matching green method and preserved control per issue", () => {
    const labels = ["UI1", "QA2"];
    const old = labels.flatMap((label) => [
      {
        suite: "x",
        method: label + " defect",
        kind: "assertion" as const,
        matcher: "toBe",
        via: "structured" as const,
      },
      { suite: "x", method: label + " control", kind: "pass" as const },
    ]);
    const next = old.map((r) => ({ ...r, kind: "pass" as const }));
    expect(repairEvidence(labels, old, next)).toHaveLength(2);
    for (const after of [next.slice(0, 2), old, next.map((x) => ({ ...x, method: "other" })), [...next, next[1]!]])
      expect(repairEvidence(labels, old, after)).toBeUndefined();
    expect(repairEvidence(labels, next, next)).toBeUndefined();
    expect(repairEvidence(labels, old.slice(0, 3), next.slice(0, 3))).toBeUndefined();
    expect(
      repairEvidence(
        labels,
        old.map((x) => ({ ...x, kind: "runtime" as const })),
        next
      )
    ).toBeUndefined();
  });
  it("asks for development self-checks and discloses only the parent and feedback", () => {
    const prompt = nativePrompt("/RN", {
      title: "demo",
      prd: "tags",
      decisions: [],
      repair: {
        issues,
        parent: {
          source: "approved-file",
          tests: "approved-tests",
          meta: { source: "p", test: "t", chain: "path", suites: ["t"] },
        },
      },
    });
    expect(prompt).toContain("self-review");
    expect(prompt).toContain("approved-file");
    expect(prompt).toContain(issues[1]!.title);
    expect(prompt).toContain("ONLY newly added tests");
  });
  it("enforces separate credentials and locks the accepted scope while the repair is pending", () => {
    const { store, reqId, open, review, ci, current, ready } = setup();
    const d = open();
    publish(ci.root, d);
    review(d.deviceAttemptId);
    const profile = { repo: join(ci.root, "source"), mode: "review", module: "reference/display" } as NativeProfile;
    const file = join(ci.root, "authority.json");
    const auth = {
      profile: digest(profile),
      module: profile.module,
      publicKey,
      reviewer: "rd",
      tokenSha256: sha256("owner"),
      signers: {
        designer: { reviewer: "alice", tokenSha256: sha256("design") },
        qa: { reviewer: "bob", tokenSha256: sha256("qa") },
      },
    };
    const save = () => writeFileSync(file, JSON.stringify(auth));
    save();
    const authority = new NativeAuthority(store, profile, file);
    const design = signoff(current(), "designer", "ios"),
      qa = signoff(current(), "qa", "ios");
    for (const token of [undefined, "Bearer owner", "Bearer design"])
      expect(() => authority.signoff(reqId, qa, token)).toThrow(/凭证/);
    authority.signoff(reqId, design, "Bearer design");
    authority.signoff(reqId, qa, "Bearer qa");
    expect(current().nativeReviews?.map((s) => s.reviewer)).toEqual(["alice", "bob"]);
    store.tasks.submit(reqId, "native-repairs", { ...selection(current()), requestId: "feedback-D", issues });
    expect(ready()).toMatchObject({ readyForQa: false, readyForIntegration: false });
    expect(current().nativeReviews).toEqual([]);
    expect(current().candidate!.checks.every((c) => !c.visualPassed && c.status !== "PASSED")).toBe(true);
    expect(() => open(d.deviceAttemptId)).toThrow(/在途/);
    expect(() => authority.signoff(reqId, qa, "Bearer qa")).toThrow(/未完成/);
    auth.signers.qa.reviewer = "new-reviewer";
    save();
    expect(() => authority.signoff(reqId, qa, "Bearer qa")).toThrow(/变化/);
    auth.signers.qa.tokenSha256 = auth.signers.designer.tokenSha256;
    save();
    expect(() => new NativeAuthority(store, profile, file)).toThrow(/独立/);
  });
  it("keeps design manual and requires both roles on both platforms, with complete case coverage", () => {
    const { store, reqId, open, review, ci, current, ready } = setup();
    const r = open();
    const submit = (role: string, p: string) => store.nativeSignoff(reqId, signoff(current(), role, p), role);
    expect(() => submit("designer", "ios")).toThrow();
    publish(ci.root, r);
    review(r.deviceAttemptId);
    expect(ready()).toMatchObject({ readyForQa: true, readyForIntegration: false });
    expect(() => store.nativeSignoff(reqId, { ...signoff(current(), "qa", "ios"), caseIds: [] }, "qa")).toThrow(/清单/);
    expect(() =>
      store.nativeSignoff(reqId, { ...signoff(current(), "designer", "ios"), scope: hash }, "designer")
    ).toThrow();
    expect(current().currentStage).toBe("ui_walkthrough");
    submit("designer", "ios");
    submit("designer", "android");
    expect(() => submit("designer", "ios")).toThrow();
    expect(current().currentStage).toBe("qa_test_bugfix");
    submit("qa", "ios");
    expect(ready().readyForIntegration).toBe(false);
    submit("qa", "android");
    expect(ready()).toMatchObject({ readyForIntegration: true, readyForRelease: false });
    expect(current().currentStage).toBe("integration_ready");
    const previous = signoff(current(), "qa", "ios"),
      newer = open(r.deviceAttemptId);
    expect(ready().readyForIntegration).toBe(false);
    publish(ci.root, newer);
    review(newer.deviceAttemptId);
    expect(current().nativeReviews).toEqual([]);
    expect(ready()).toMatchObject({ readyForQa: true, readyForIntegration: false });
    expect(() => store.nativeSignoff(reqId, previous, "qa")).toThrow();
  });
});
