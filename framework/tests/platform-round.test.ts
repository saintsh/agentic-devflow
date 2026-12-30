import { DatabaseSync } from "node:sqlite";
import { createControlPlaneServer } from "@client-agent-os/control-plane";
import { join } from "node:path";
import { unlinkSync, writeFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { computeReleaseReadiness } from "@client-agent-os/durable-engine";
import { digest, readPlatformReceipt, sha256 } from "@client-agent-os/verifier-engine";
import { fixture, other, publicKey, seedNativeCandidate } from "./native-candidate-fixture.js";
import { embedded, platformFixture } from "./platform-fixture.js";
import { fixtureApp } from "./acceptance-fixture.js";

function setup() {
  const ci = platformFixture();
  const options = { artifactsDir: ci.root, ciPublicKey: ci.publicKey, profiles: [ci.profile] };
  const f = fixture(options, embedded);
  f.claim(); f.receive();
  const { candidateId, manifestHash } = f.approve();
  const { store, reqId } = f;
  const subject = { candidateId, manifestHash, revision: 1 };
  const open = (previousAttemptId: string | null = null) => store.openPlatformRound(reqId, { ...subject, previousAttemptId });
  const review = (attemptId: string) => store.reviewPlatformRound(reqId, { ...subject, attemptId });
  const current = () => store.getRequirement(reqId)!;
  const ready = () => computeReleaseReadiness(current());
  return { store, reqId, subject, ci, options, open, review, current, ready };
}

describe("End-device evidence for approved candidates", () => {
  it("binds both tasks, advances only the QA handoff and invalidates the previous round without changing the code approval", () => {
    const { open, ci, store, reqId, current, review, ready } = setup();
    const approved = current().candidate!, m = store.deliveryManifest(reqId);
    const first = open();
    expect(open()).toEqual(first);
    expect(first.attemptId).not.toBe(approved.attemptId);
    expect(first.codeReceiptHash).toBe(approved.native!.receiptHash);
    expect(new Set(first.tasks.map(t => t.buildTaskId)).size).toBe(2);
    expect(() => review(first.attemptId)).toThrow();
    expect(ready().readyForQa).toBe(false);
    ci.write(first);
    const signed = review(first.attemptId);
    expect(review(first.attemptId)).toEqual(signed);
    expect(ready()).toMatchObject({ codeVerified: true, readyForQa: true, readyForIntegration: false, readyForRelease: false });
    expect(current().candidate).toMatchObject({ origin: "signed-rn", attemptId: approved.attemptId, reviewedAt: approved.reviewedAt });
    expect(store.buildWorkspaceOverview().previewBuilds.map(b => b.attemptId)).toEqual([first.attemptId, first.attemptId]);
    const second = open(first.attemptId);
    expect(second.tasks[0]!.buildTaskId).not.toEqual(first.tasks[0]!.buildTaskId);
    expect(open(first.attemptId)).toEqual(second);
    expect(() => open()).toThrow();
    expect(() => review(first.attemptId)).toThrow();
    expect(ready()).toMatchObject({ codeVerified: true, readyForQa: false });
    expect(store.buildWorkspaceOverview().previewBuilds).toEqual([]);
    expect(store.deliveryManifest(reqId)).toEqual(m);
    expect(store.acceptanceHistory(reqId).filter(e => e.kind === "platform-reviewed")).toHaveLength(1);
    store.revise(reqId, 1, { prdMarkdown: "new", figmaFrameName: "", figmaUrl: "" });
    expect(() => review(second.attemptId)).toThrow();
    expect(() => open(second.attemptId)).toThrow();
    expect(store.archivedManifest(reqId, approved.id)).toEqual(m);
  });

  it("rejects stale, cross-candidate or malformed signed envelopes before recording a verdict", () => {
    const { ci, open, review, reqId, store, ready } = setup();
    const round = open();
    const submit = () => review(round.attemptId);
    for (const field of ["reqId", "candidateId", "manifestHash", "sourceHash", "treeHash", "attemptId", "roundHash"] as const) {
      ci.write(round, r => { r[field] = digest([field, r[field]]); });
      expect(submit).toThrow(field === "roundHash" ? "构建计划" : field);
    }
    ci.write(round, r => r.revision++);
    expect(submit).toThrow();
    ci.write(round, r => { r.reports[0]!.builtAt = "2000-01-01T00:00:00Z"; });
    expect(submit).toThrow(/时间/);
    ci.write(round, r => { r.reports[0]!.buildTaskId = "another-task"; });
    expect(submit).toThrow(/构建任务/);
    ci.write(round, r => { r.reports[0]!.platform = "ios"; });
    expect(submit).toThrow(/重复/);
    ci.write(round, r => { r.reports[0]!.smoke!.junit = r.reports[1]!.smoke!.junit; });
    expect(submit).toThrow(/重复/);
    ci.write(round, r => Object.assign(r, { readyForQa: true }));
    expect(submit).toThrow();
    ci.write(round);
    writeFileSync(join(ci.path(round), "platform.sig"), Buffer.alloc(64));
    expect(submit).toThrow(/签名/);
    expect(ready().readyForQa).toBe(false);
    expect(store.acceptanceHistory(reqId).filter(e => e.kind === "platform-reviewed")).toHaveLength(0);
  });

  it("diagnoses missing targets, wrong platform, replacement bytes and an old embedded bundle even with a valid signature", () => {
    const { ci, open, ready, review, current, store } = setup();
    const round = open();
    const read = () => readPlatformReceipt(ci.root, round, ci.publicKey).platforms;
    for (const [field, value, reason] of [["target","simulator","真机"],["appId","wrong","应用 ID"],
      ["signingIdentity","other","签名"],["channel","other","渠道"]] as const) {
      ci.write(round, r => Object.assign(r.reports[0]!, { [field]: value }));
      expect(read()[0]!.blockers.join()).toContain(reason);
    }
    ci.write(round, (_, dir) => unlinkSync(join(dir, "android.apk")));
    expect(read()[0]!.blockers.join()).toContain("android.apk");
    ci.write(round, (_, dir) => writeFileSync(join(dir, "android.apk"), ci.files.ios));
    expect(read()[0]!.blockers.join()).toContain("摘要");
    const replace = (data: Buffer) => ci.write(round, (r, dir) => {
      r.reports.pop();
      r.reports[0]!.artifactSha256 = r.reports[0]!.smoke!.artifactSha256 = sha256(data);
      writeFileSync(join(dir, "android.apk"), data);
    });
    replace(ci.files.ios);
    expect(read()[0]!.blockers.join()).toContain("iOS");
    const old = Buffer.alloc(embedded.android.length, 42);
    replace(fixtureApp(join(ci.root, "old"), "android", { "assets/index.android.bundle": old }));
    expect(read()[0]!.blockers.join()).toContain("内置包");
    ci.write(round, r => r.reports.pop());
    review(round.attemptId);
    expect(current().candidate!.checks.map(c => c.qaReady)).toEqual([true,false]);
    expect(ready().readyForQa).toBe(false);
    expect(store.buildWorkspaceOverview().previewBuilds).toEqual([]);
  });

  it("requires the expected smoke assertion on the same package, build and runtime code on each device", () => {
    const { ci, open, review, ready, current } = setup();
    const round = open();
    const read = () => readPlatformReceipt(ci.root, round, ci.publicKey).platforms[0]!;
    for (const field of ["target","artifactSha256","appId","buildId","loadedBundleSha256"] as const) {
      ci.write(round, r => Object.assign(r.reports[0]!.smoke!, { [field]: field === "target" ? "simulator" : other }));
      expect(read()).toMatchObject({ packageVerified: true, smokePassed: false, qaReady: false });
    }
    for (const test of ['<testcase classname="Other" name="launch"/>','<testcase classname="Device" name="launch"><skipped/></testcase>',
        '<testcase classname="Device" name="launch"/><testcase classname="Other" name="x"><error/></testcase>']) {
      ci.write(round, (r, dir) => {
        const xml = Buffer.from("<testsuite>" + test + "</testsuite>");
        writeFileSync(join(dir, sha256(xml) + ".xml"), xml);
        r.reports[0]!.smoke!.junit = [sha256(xml)];
      });
      expect(read().qaReady).toBe(false);
    }
    ci.write(round, r => { for (const p of r.reports) delete p.smoke; });
    review(round.attemptId);
    expect(current().candidate!.checks.every(c => c.packageVerified && !c.smokePassed)).toBe(true);
    expect(ready()).toMatchObject({ codeVerified: true, readyForQa: false });
  });

  it("binds HTTP downloads to the platform attempt and reconstructs the verdict after projection edits and restarts", async () => {
    const ci = platformFixture(), sqlitePath = join(ci.root, "workbench.sqlite");
    const boot = () => createControlPlaneServer({
      configPath: "agentic.config.example.yaml", sqlitePath, seedDemo: false, approvedModules: ["reference/display"],
      artifactsDir: ci.root, verificationProfiles: [ci.profile], ciPublicKey: ci.publicKey,
    });
    let cp = boot();
    const stop = async () => {
      await cp.scheduler.stop();
      if (cp.server.listening) await new Promise<void>(resolve => cp.server.close(() => resolve()));
      cp.requirementStore.close(); cp.canaryController.close(); cp.memoryStore.close(); cp.store.close();
    };
    try {
      const f = seedNativeCandidate(cp.requirementStore, embedded);
      f.claim(); f.receive();
      const { candidateId, manifestHash } = f.approve();
      const subject = { candidateId, manifestHash, revision: 1 };
      await new Promise<void>(resolve => cp.server.listen(0, "127.0.0.1", resolve));
      const address = cp.server.address() as { port: number };
      const url = "http://127.0.0.1:" + address.port + "/api/requirements/" + f.reqId;
      const post = (path: string, body: object) => fetch(url + path, {
        method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body),
      });
      const request = { ...subject, previousAttemptId: null };
      expect((await post("/platform-round", { ...request, targets: [] })).status).toBe(400);
      const response = await post("/platform-round", request);
      expect(response.status).toBe(200);
      const { round, codeAttemptId } = await response.json();
      ci.write(round);
      const review = { ...subject, attemptId: round.attemptId };
      expect((await post("/platform-review", { ...review, readyForQa: true })).status).toBe(400);
      const verified = await post("/platform-review", review);
      expect(verified.status).toEqual(200);
      expect((await verified.json()).readiness).toMatchObject({ readyForQa: true, readyForIntegration: false });
      const download = (id: string) => fetch(url + "/build/" + candidateId + "/" + id + "/android/" + sha256(ci.files.android));
      expect((await download(codeAttemptId)).status).toBe(404);
      expect(Buffer.from(await (await download(round.attemptId)).arrayBuffer())).toEqual(ci.files.android);
      const authorize = f.ledger.authority;
      await stop();
      const db = new DatabaseSync(sqlitePath);
      db.exec("UPDATE requirements SET record_json=json_remove(record_json, '$.candidate.platformReview', '$.candidate.checks[0]')");
      db.close();
      cp = boot();
      cp.requirementStore.promotions.authority = authorize;
      const after = () => computeReleaseReadiness(cp.requirementStore.getRequirement(f.reqId)!);
      expect(after().readyForQa).toBe(true);
      writeFileSync(join(ci.path(round), "ios.ipa"), Buffer.alloc(ci.files.ios.length, 42));
      expect(after()).toMatchObject({ readyForQa: false, codeVerified: true });
      expect(cp.requirementStore.buildWorkspaceOverview().previewBuilds).toEqual([]);
    } finally { await stop(); }
  });

  it("fails closed if trust or recorded content changes, while preserving code evidence", () => {
    const { ci, options, open, review, ready, current } = setup();
    options.ciPublicKey = publicKey;
    expect(() => open()).toThrow(/独立/);
    options.ciPublicKey = ci.publicKey;
    const round = open();
    ci.write(round);
    review(round.attemptId);
    const original = digest(current().candidate!.platformReview);
    ci.profile.targets[0]!.channel = "other";
    expect(ready().readyForQa).toBe(false);
    expect(() => open(round.attemptId)).toThrow(/变化/);
    ci.profile.targets[0]!.channel = "internal";
    expect(digest(current().candidate!.platformReview)).toBe(original);
    options.ciPublicKey = publicKey;
    expect(ready().readyForQa).toBe(false);
    options.ciPublicKey = ci.publicKey;
    writeFileSync(join(ci.path(round), "android.apk"), "tampered");
    expect(ready()).toMatchObject({ codeVerified: true, readyForQa: false });
    expect(() => review(round.attemptId)).toThrow();
  });
});
