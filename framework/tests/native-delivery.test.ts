import { mkdirSync, realpathSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, it, expect, afterEach, vi } from "vitest";
import {
  RequirementLifecycleStore,
  computeReleaseReadiness,
  contractKey,
  nativeCases,
  nativeScope,
  prepare,
} from "@client-agent-os/durable-engine";
import { digest, nativeKeyId, sha256, verifyCodeReceipt } from "@client-agent-os/verifier-engine";
import { once } from "node:events";
import { DatabaseSync } from "node:sqlite";
import { createControlPlaneServer } from "@client-agent-os/control-plane";
import { hash, other, publicKey, signature, signed, mockProof } from "./native-candidate-fixture.js";
import { embedded, platformFixture } from "./platform-fixture.js";
import { publish, trust } from "./device-fixture.js";

const prdMarkdown = "仅调整展示\n## 验收标准\n1. 保留正常标签\n- 空值不展示\n  包括纯空格";
const title = "标签展示";
const open = new Set<RequirementLifecycleStore>();
afterEach(() => {
  vi.useRealTimers();
  for (const store of open) store.close();
  open.clear();
});

function flow(withDevices = true) {
  const ci = platformFixture(true);
  const root = realpathSync(ci.root);
  let authority = hash;
  function load() {
    const store = new RequirementLifecycleStore(join(root, "queue.sqlite"), {
      artifactsDir: root,
      profiles: [ci.profile],
      ciPublicKey: ci.publicKey,
      deviceTrust: withDevices ? trust : undefined,
      approvedModules: [ci.profile.module],
    });
    open.add(store);
    store.tasks.nativeSpec = (r) => {
      if (r.title !== title || r.prdMarkdown !== prdMarkdown || r.clarifications[0]?.answer !== prdMarkdown)
        throw Error("unregistered");
      return hash;
    };
    store.promotions.authority = () => ({ publicKey, reviewer: "rd", hash: authority });
    store.promotions.input = (j, r) => ({
      patch: "recorded",
      proposal: {},
      check: (p) => {
        expect(p.results.regression).toBe(3);
      },
      subject: {
        reqId: r.reqId,
        jobId: j.jobId,
        revision: r.revision,
        module: r.targetModule,
        parentAttempt: null,
        parentId: null,
        platforms: ["android", "ios"],
        head: "e".repeat(40),
        tree: hash,
        policy: hash,
        contract: contractKey(r),
        profile: hash,
        plan: hash,
        draft: hash,
        turn: 1,
        proposal: hash,
        patch: sha256("recorded"),
        checks: hash,
        authority,
      },
    });
    return store;
  }
  let store = load();
  const input = {
    title,
    prdMarkdown,
    targetModule: ci.profile.module,
    platforms: ["android", "ios"] as ["android", "ios"],
  };
  const { reqId: id } = store.createRequirement(input);
  const current = () => store.getRequirement(id)!;
  const view = () => store.delivery.view(current())!;
  const start = () => store.delivery.start(id, 1, view().planHash!);
  const restart = () => {
    open.delete(store);
    store.close();
    store = load();
    store.resumeDeliveries();
  };
  const prep = () => {
    for (let i = 0; i < 3; i++) {
      const j = store.tasks.claim()!;
      if (j.kind !== "preparation") throw Error("unexpected task");
      store.tasks.settle(j, prepare(current(), j.node as "impact" | "design" | "tests"));
    }
  };
  const develop = (status = "review") => {
    prep();
    const q = store.tasks,
      j = q.claim()!;
    expect(j).toMatchObject({ automatic: true, action: "dev", body: { nativeSpec: hash } });
    const outcome = { status, turn: 1, hash, summary: status };
    q.execute(j, () => q.nativeStep("outcome", outcome, "sealed"));
    q.settle(j, outcome);
    return j.jobId;
  };
  const verify = (jobId: string) => {
    const ledger = store.promotions,
      ticket = ledger.latest(jobId)!.ticket;
    ledger.runner(jobId, "claim", signature({ action: "claim", ticket }));
    const proof = mockProof(ticket);
    for (const p of ["android", "ios"] as const)
      proof[p] = { sha256: sha256(embedded[p]), size: embedded[p].length, fingerprint: hash };
    const { receiptHash } = ledger.receive(jobId, signed(proof));
    return { revision: 1, draft: hash, receiptHash, requestId: "review-01" };
  };
  const build = () => {
    const parent = current().candidate!.platformReview!.round;
    ci.write(parent, (r) => {
      r.runner = "reference-local-build-v1";
      for (const report of r.reports) {
        delete report.smoke;
        report.buildId = "20020008";
      }
    });
    const c = current().candidate!;
    const subject = { revision: 1, candidateId: c.id, manifestHash: c.manifestHash, attemptId: parent.attemptId };
    const b = store.reviewPlatformRound(id, subject);
    return { ...subject, buildReceiptHash: b.receiptHash };
  };
  return {
    id,
    input,
    ci,
    current,
    start,
    view,
    prep,
    develop,
    verify,
    build,
    restart,
    get store() {
      return store;
    },
    revoke: () => {
      authority = other;
    },
  };
}

describe("delegated RN delivery", () => {
  it("keeps conditions in the preview and requires evidence for every case", () => {
    const cases = nativeCases(prdMarkdown, 2);
    expect(cases.map((c) => c.title)).toEqual(["仅调整展示", "保留正常标签", "空值不展示\n包括纯空格"]);
    expect(cases.every((c) => c.status === "uncovered")).toBe(true);
    expect(cases[0]!.caseId).toBe("V2-T1");
  });
  it("reaches integration only after role approvals and device evidence, and invalidates on replacement", () => {
    const f = flow(),
      { id, current, view } = f;
    expect(view()).toMatchObject({ stage: "input", active: false });
    const preview = view().cases;
    expect(current().techDesign).toBeNull();
    f.start();
    expect(view().cases).toEqual(preview);
    expect(view().stage).toBe("development");
    expect(() => f.start()).toThrow();
    const job = f.develop();
    expect(view().stage).toBe("rebuild");
    expect(f.store.buildWorkspaceOverview().inbox).toEqual([]);
    const ticket = f.store.promotions.latest(job)!.ticket;
    const pending = () => f.store.promotions.nextDelegated(f.input.targetModule, hash, nativeKeyId(publicKey));
    expect(pending()).toBe(job);
    expect(f.store.promotions.nextDelegated(f.input.targetModule, hash, other)).toBeUndefined();
    f.restart();
    expect(f.store.promotions.latest(job)!.ticket).toEqual(ticket);
    const approval = f.verify(job);
    expect(pending()).toBeUndefined();
    expect(view()).toMatchObject({ stage: "approval", shadow: expect.stringContaining("L3") });
    expect(f.store.buildWorkspaceOverview().inbox.map((x) => x.badge)).toEqual(["候选审批"]);
    expect(f.store.tasks.events(0, id).filter((e) => e.kind === "native_review_simulation")).toHaveLength(1);
    expect(current().candidate).toBeUndefined();
    expect(() => f.store.promotions.approve(job, approval)).toThrow();
    const approve = () => f.store.tasks.as("rd", () => f.store.promotions.approve(job, approval));
    const candidate = approve();
    expect(view().stage).toBe("build");
    expect(f.store.buildWorkspaceOverview().inbox).toEqual([]);
    const buildId = current().candidate!.platformReview!.round.attemptId;
    expect(approve()).toEqual(candidate);
    expect(current().candidate!.platformReview!.round.attemptId).toBe(buildId);
    const scope = f.build();
    expect(view().stage).toBe("device");
    expect(f.store.buildWorkspaceOverview().inbox.map((x) => x.badge)).toEqual(["真机授权"]);
    const device = current().candidate!.platformReview!.device!.round;
    f.restart();
    expect(current().candidate!.platformReview!.device!.round).toEqual(device);
    expect(computeReleaseReadiness(current()).readyForQa).toBe(false);
    publish(f.ci.root, device);
    f.store.reviewDeviceRound(id, { ...scope, deviceAttemptId: device.deviceAttemptId });
    expect(view().stage).toBe("signoff");
    expect(f.store.buildWorkspaceOverview().inbox.map((x) => x.targetRole)).toEqual(["designer", "qa"]);
    const sign = (role: string, platform: string) => {
      const r = current(),
        c = r.candidate!;
      f.store.nativeSignoff(
        id,
        {
          revision: 1,
          scope: nativeScope(r),
          candidateId: c.id,
          attemptId: c.attemptId,
          manifestHash: c.manifestHash,
          role,
          platform,
          caseIds: role === "qa" ? r.testCases.map((t) => t.caseId) : [],
          issueIds: [],
          note: "测试签收样本",
        },
        role
      );
    };
    const r = current(),
      c = r.candidate!;
    const entries = ["android", "ios"].map((platform) => ({
      platform,
      note: platform + " 已验收",
      caseIds: [],
      issueIds: [],
    }));
    const batch = {
      revision: 1,
      scope: nativeScope(r),
      candidateId: c.id,
      attemptId: c.attemptId,
      manifestHash: c.manifestHash,
      role: "designer",
      reviews: entries,
    };
    const before = f.store.acceptanceHistory(id);
    expect(() => f.store.nativeSignoff(id, { ...batch, reviews: [entries[0], entries[0]] }, "design")).toThrow();
    expect(() =>
      f.store.nativeSignoff(id, { ...batch, reviews: [entries[0], { ...entries[1], issueIds: ["stale"] }] }, "design")
    ).toThrow(/清单/);
    expect(current().nativeReviews).toEqual([]);
    expect(f.store.acceptanceHistory(id)).toEqual(before);
    f.store.nativeSignoff(id, batch, "design");
    expect(current().nativeReviews?.map((x) => x.platform)).toEqual(["android", "ios"]);
    sign("qa", "ios");
    expect(view().stage).toBe("signoff");
    sign("qa", "android");
    expect(view().stage).toBe("integration");
    expect(f.store.buildWorkspaceOverview().inbox).toEqual([]);
    expect(computeReleaseReadiness(current())).toMatchObject({ readyForIntegration: true, readyForRelease: false });
    f.store.openDeviceRound(id, { ...scope, previousDeviceAttemptId: device.deviceAttemptId });
    expect(view().stage).toBe("device");
    expect(computeReleaseReadiness(current()).readyForIntegration).toBe(false);
  });
  it("recovers the first registration after a lost notification, never reissues an expired ticket", () => {
    const f = flow();
    f.start();
    vi.spyOn(f.store.delivery, "advance").mockImplementationOnce(() => {});
    const j = f.develop();
    expect(f.store.promotions.latest(j)).toBeUndefined();
    f.restart();
    const t = f.store.promotions.latest(j)!.ticket;
    vi.useFakeTimers();
    vi.setSystemTime(Date.parse(t.expiresAt) + 10);
    f.store.resumeDeliveries();
    expect(f.store.promotions.latest(j)?.ticket).toEqual(t);
    expect(f.view().stage).toBe("blocked");
    expect(f.store.promotions.nextDelegated(f.input.targetModule, hash, nativeKeyId(publicKey))).toBeUndefined();
  });
  it("does not interpret an offline preflight as authorized physical execution", () => {
    const f = flow(false);
    f.start();
    const j = f.develop(),
      approval = f.verify(j);
    f.store.tasks.as("rd", () => f.store.promotions.approve(j, approval));
    f.build();
    expect(f.view()).toMatchObject({ stage: "blocked", detail: expect.stringContaining("真机") });
    expect(computeReleaseReadiness(f.current()).readyForQa).toBe(false);
  });
  it("rejects changed scope, unresolved inputs, sensitive paths, edited grants and client overrides", () => {
    const f = flow(),
      { store, id, input } = f;
    for (const prd of ["权限更新", "标题待定", "新规则", "待补充", "支付", "数据迁移"]) {
      const r = store.createRequirement({ ...input, prdMarkdown: prd });
      expect(store.delivery.view(r)).toMatchObject({
        stage: "blocked",
        registration: {
          requirement: digest([r.title, r.prdMarkdown, [r.prdMarkdown]]),
        },
      });
      if (prd === "数据迁移") expect(store.delivery.view(r)?.detail).toContain("数据迁移");
      expect(() => store.delivery.start(r.reqId, 1, hash)).toThrow();
    }
    const original = f.view().planHash!;
    expect(() => store.delivery.start(id, 1, other)).toThrow();
    expect(() => store.tasks.as("rd", () => store.delivery.start(id, 1, original))).toThrow();
    const dep = store.createRequirement(input);
    store.planIteration(id, { dependsOn: [dep.reqId] });
    expect(() => store.delivery.start(id, 1, original)).toThrow();
    f.start();
    expect(f.view().stage).toBe("waiting");
    expect(() => store.tasks.submit(id, "dev", { revision: 1, driverMode: "native-codex" })).toThrow();
    f.revoke();
    expect(f.view().stage).toBe("blocked");
  });
  it("cannot resurrect a stopped delegation by restoring an old mutable projection", () => {
    const f = flow();
    const r = f.start();
    const job = f.develop();
    const db = new DatabaseSync(join(realpathSync(f.ci.root), "queue.sqlite"));
    try {
      f.store.delivery.stop(f.id, 1, r.nativeDelivery!.planHash);
      db.prepare("UPDATE requirements SET record_json=? WHERE req_id=?").run(JSON.stringify(r), f.id);
    } finally {
      db.close();
    }
    f.restart();
    expect(f.current().nativeDelivery?.stopped).toBe(true);
    expect(() => f.verify(job)).toThrow();
    expect(f.store.promotions.nextDelegated(f.input.targetModule, hash, nativeKeyId(publicKey))).toBeUndefined();
  });
  it("does not queue failed checks or continue after cancellation, revocation or revision", () => {
    for (const action of ["inconclusive", "stop", "revoke", "revise"]) {
      const f = flow(),
        { id, store } = f;
      f.start();
      const job = f.develop(action === "inconclusive" ? action : "review");
      const issued = store.promotions.latest(job);
      if (action === "inconclusive") {
        expect(issued).toBeUndefined();
        expect(f.view().stage).toBe("blocked");
        continue;
      }
      if (action === "stop") store.delivery.stop(id, 1, f.view().planHash!);
      if (action === "revoke") f.revoke();
      if (action === "revise") store.revise(id, 1, { prdMarkdown: "修订规则", figmaUrl: "", figmaFrameName: "" });
      expect(() => f.verify(job)).toThrow();
      store.resumeDeliveries();
      expect(store.promotions.latest(job)).toEqual(issued);
      expect(f.current().candidate).toBeUndefined();
    }
  });
  it("prevents treating a single-file receipt as proof of multiple units", () => {
    const f = flow();
    f.start();
    const j = f.develop(),
      ticket = f.store.promotions.latest(j)!.ticket;
    const proof = mockProof(ticket);
    proof.files.additional = [{ ...proof.files, source: "b.ts", test: "b.test.ts" }];
    expect(() => verifyCodeReceipt(signed(proof), ticket, publicKey)).toThrow(/文件范围/);
    const t = structuredClone(ticket);
    t.subject.flowRebuild = hash;
    proof.ticket = t;
    proof.verifier = "reference.flow.rebuild.v1";
    expect(() => verifyCodeReceipt(signed(proof), t, publicKey)).toThrow();
    expect(digest(t)).not.toBe(digest(ticket));
  });
});

it("matches exactly once, previews and delegates a frozen version over the local API without revealing fixtures", async () => {
  const root = realpathSync(platformFixture(true).root);
  const repo = join(root, "source"),
    file = join(root, "profile.json"),
    auth = join(root, "auth.json");
  mkdirSync(join(repo, "apps/reference/RN"), { recursive: true });
  const profile = {
    version: "reference.draft.v1",
    module: "reference/display",
    repo,
    head: "a".repeat(40),
    tree: hash,
    mode: "review",
    source: "api.ts",
    reference: "__tests__/api.test.ts",
    requirement: digest([title, prdMarkdown, [prdMarkdown]]),
    required: [],
    published: "public",
    independent: "DO-NOT-EXPORT",
    callers: [{ suite: "__tests__/api.test.ts", tests: "DO-NOT-EXPORT", methods: ["read"] }],
  };
  writeFileSync(file, JSON.stringify(profile));
  writeFileSync(
    auth,
    JSON.stringify({ module: profile.module, profile: digest(profile), publicKey, reviewer: "rd", tokenSha256: other })
  );
  const app = createControlPlaneServer({
    seedDemo: false,
    configPath: "agentic.config.example.yaml",
    sqlitePath: join(root, "api.sqlite"),
    artifactsDir: join(root, "artifacts"),
    nativeProfileFile: file,
    nativeAuthorityFile: auth,
  });
  // Keep the queue offline. No model process should run in this transport test.
  await app.scheduler.stop();
  try {
    app.server.listen(0, "127.0.0.1");
    await once(app.server, "listening");
    const url = "http://127.0.0.1:" + (app.server.address() as { port: number }).port;
    const api = url + "/api/requirements";
    const send = (path: string, body: object, origin = url) =>
      fetch(api + path, {
        method: "POST",
        headers: { "content-type": "application/json", origin },
        body: JSON.stringify(body),
      });
    const create = { title, prdMarkdown, matchNative: true, requestId: "create-delegated" };
    expect((await send("", { ...create, prdMarkdown: "变更" })).ok).toBe(false);
    expect((await send("", { ...create, targetModule: "reference/other" })).ok).toBe(false);
    const created = await send("", create);
    const { requirement } = await created.json();
    expect(requirement).toMatchObject({ targetModule: profile.module, platforms: ["android", "ios"] });
    const list = async () => (await (await fetch(api)).json()).requirements;
    const [r] = await list();
    expect(JSON.stringify(r)).not.toContain("DO-NOT-EXPORT");
    expect(r.native.delivery.stage).toBe("input");
    const path = "/" + r.reqId + "/native-delivery";
    const request = { revision: 1, planHash: r.native.delivery.planHash, command: "start", requestId: "delegate-01" };
    expect((await send(path, request, "https://example.org")).status).toBe(403);
    expect((await send(path, { ...request, approved: true })).status).toBe(400);
    expect((await send(path, { ...request, planHash: other, requestId: "delegate-bad" })).ok).toBe(false);
    expect((await send(path, request)).ok).toBe(true);
    expect((await send(path, request)).ok).toBe(true);
    const [active] = await list();
    expect(active.native.delivery).toMatchObject({ stage: "development", active: true });
    expect(active.cockpit.tasks).toHaveLength(3);
    expect((await send(path, { ...request, command: "stop", requestId: "delegate-02" })).ok).toBe(true);
    const [stopped] = await list();
    expect(stopped.native.delivery.active).toBe(false);
    expect(app.requirementStore.tasks.claim()).toBeUndefined();
  } finally {
    await app.scheduler.stop();
    await new Promise<void>((resolve) => app.server.close(() => resolve()));
    for (const store of [app.requirementStore, app.canaryController, app.memoryStore, app.store]) store.close();
  }
});
