import { generateKeyPairSync, sign } from "node:crypto";
import { afterEach, describe, it, expect } from "vitest";
import {
  type ReleaseItem,
  type ReleaseTicket,
  ReleaseRequestSchema,
  type ReleaseReceipt,
  type ReleaseProof,
  type NativeManifest,
} from "@client-agent-os/core-types";
import {
  planScope,
  assertMembers,
  mergedPatch,
  checkReleaseSignature,
  RequirementLifecycleStore,
} from "@client-agent-os/durable-engine";
import { nativeKeyId, digest, sha256, canonical } from "@client-agent-os/verifier-engine";
import { fixture } from "./native-candidate-fixture.js";
import { unionRows } from "../apps/control-plane/src/release-evidence.js";
const keys = generateKeyPairSync("ed25519");
const pub = keys.publicKey.export({ format: "pem", type: "spki" }).toString();
const h = digest("abc"),
  other = digest("other");
const stores: RequirementLifecycleStore[] = [];
const open = () => {
  const s = new RequirementLifecycleStore(":memory:", { approvedModules: ["reference/a", "reference/b"] });
  stores.push(s);
  return s;
};
afterEach(() => {
  while (stores.length) stores.pop()!.close();
});
const item = (reqId: string, dependsOn: string[] = []): ReleaseItem => ({
  reqId,
  revision: 1,
  module: "reference/" + reqId,
  title: reqId,
  owner: "pilot",
  epic: "story",
  priority: "P1",
  due: "",
  dependsOn,
  files: [reqId + ".ts", reqId + ".test.ts"],
  readyForIntegration: false,
  manifestHash: digest(reqId),
});
const input = {
  action: "freeze" as const,
  version: "rc1",
  requestId: "freeze-one",
  snapshot: h,
  previous: null,
  include: ["a", "b"],
  reason: "添加两个模块",
  rollback: "恢复上一轮",
};
const make = () => ({
  planned: [item("a"), item("b")],
  included: ["a", "b"],
  deferred: [],
  config: h,
  head: "a".repeat(40),
  tree: h,
  baseline: h,
  keyId: nativeKeyId(pub),
  patch: h,
  probes: [h],
});
const signed = (
  ticket: ReleaseTicket,
  patch: Partial<Extract<ReleaseProof, { status: "verified" }>> = {}
): ReleaseReceipt => {
  const proof: ReleaseProof = {
    schemaVersion: "m3.regression.v1",
    ticket: digest(ticket),
    finishedAt: new Date().toISOString(),
    status: "verified",
    treeHash: other,
    evidence: h,
    fingerprint: h,
    ios: { sha256: other, size: 123, fingerprint: h },
    android: { sha256: h, size: 12, fingerprint: h },
    suites: 3,
    tests: 5,
    methods: h,
    resources: h,
    resourceCount: 20,
    members: ticket.planned.map((m) => ({
      manifestHash: m.manifestHash!,
      tests: 3,
      published: 2,
      independent: 2,
      callers: 2,
    })),
    probes: [{ id: h, methods: ["combination"] }],
    ...patch,
  };
  return { proof, signature: sign(null, Buffer.from(canonical(proof)), keys.privateKey).toString("base64") };
};
const claimSignature = (t: ReleaseTicket) =>
  sign(null, Buffer.from(canonical({ action: "claim", ticket: digest(t) })), keys.privateKey).toString("base64");
describe("M3 version assembly", () => {
  it("orders independent work, rejects duplicate selection, dependencies and case-insensitive path conflicts", () => {
    const a = item("a"),
      b = item("b", ["a"]),
      c = { ...item("c"), priority: "P0" };
    const all = [b, a, c];
    expect(planScope(all, ["a", "b", "c"]).waves).toEqual([["c", "a"], ["b"]]);
    expect(planScope(all, ["b", "c"]).conflicts[0]).toContain("缺少依赖");
    expect(planScope([item("a", ["b"]), b], ["a", "b"]).conflicts[0]).toContain("成环");
    expect(planScope([a, { ...c, files: ["A.ts"] }], ["a", "c"]).conflicts[0]).toContain("同时修改");
    expect(planScope(all, ["a"]).deferred).toEqual(["b", "c"]);
    for (const ids of [[], ["a", "a"], ["x"]]) expect(() => planScope(all, ids)).toThrow();
  });
  it("rolls back partial dispatch and preserves leases and budgets on replay", () => {
    const s = open(),
      makeReq = (k: string) =>
        s.createRequirement({
          title: "标签 " + k,
          prdMarkdown: "去掉多余空格",
          platforms: ["android", "ios"],
          targetModule: "reference/" + k,
        });
    const a = makeReq("a"),
      b = makeReq("b");
    s.tasks.nativeSpec = (r) => digest(r.targetModule);
    s.confirmClarifications(a.reqId);
    expect(() => s.tasks.submitNativeBatch([a, b])).toThrow();
    expect(s.tasks.list()).toEqual([]);
    s.confirmClarifications(b.reqId);
    const jobs = s.tasks.submitNativeBatch([a, b]);
    expect(s.tasks.submitNativeBatch([a, b]).map((t) => t.jobId)).toEqual(jobs.map((t) => t.jobId));
    expect(new Set([s.tasks.claim()!.reqId, s.tasks.claim()!.reqId])).toEqual(new Set([a.reqId, b.reqId]));
    expect(s.tasks.claim()).toBeUndefined();
  });
  it("requires a decision and never accepts client-selected files, signing keys or results", () => {
    for (const bad of [
      { reason: "" },
      { rollback: " " },
      { readyForRelease: true },
      { profile: "lib" },
      { patch: "diff" },
      { include: [] },
      { publicKey: pub },
      { channel: "store" },
    ])
      expect(ReleaseRequestSchema.safeParse({ ...input, ...bad }).success).toBe(false);
    expect(ReleaseRequestSchema.safeParse(input).success).toBe(true);
  });
  it("freezes one immutable round and supersedes it when a member is deferred", () => {
    const { releases } = open(),
      one = releases.freeze(input, make);
    expect(releases.freeze(input, make)).toEqual(one);
    expect(() => releases.freeze({ ...input, include: ["a"] }, make)).toThrow();
    expect(() => releases.freeze({ ...input, requestId: "second" }, make)).toThrow();
    const two = releases.freeze({ ...input, requestId: "second", previous: one.id, include: ["a"] }, () => ({
      ...make(),
      included: ["a"],
      deferred: ["b"],
      probes: [],
    }));
    expect(releases.history(input.version).map((r) => r.ticket.id)).toEqual([two.id, one.id]);
    expect(() => releases.receive(one.id, signed(one), () => {})).toThrow(/旧版本/);
    expect(releases.find(one.id).ticket.included).toEqual(["a", "b"]);
  });
  it("binds every selected candidate, baseline, path and cumulative patch", () => {
    const f = fixture();
    f.claim();
    f.receive();
    f.approve();
    const m = f.store.deliveryManifest(f.reqId) as NativeManifest,
      p = m.receipt.proof,
      s = p.ticket.subject;
    const member = {
      ...item(m.reqId),
      module: s.module,
      manifestHash: m.manifestHash,
      candidateId: m.candidateId,
      profile: s.profile,
      policy: s.policy,
      files: [p.files.source, p.files.test],
    };
    const t = open().releases.freeze({ ...input, include: [m.reqId] }, () => ({
      ...make(),
      planned: [member],
      included: [m.reqId],
      probes: [],
      patch: sha256(mergedPatch([m])),
      tree: s.tree,
      head: s.head,
      baseline: p.baseline,
    }));
    expect(() => assertMembers(t, [m])).not.toThrow();
    for (const patch of [
      { patch: h },
      { tree: other },
      { head: other },
      { baseline: other },
      { included: [] },
      { planned: [{ ...member, revision: 2 }] },
      { planned: [{ ...member, files: ["b.ts"] }] },
    ])
      expect(() => assertMembers({ ...t, ...patch }, [m])).toThrow();
  });
  it("rejects mismatched rounds, omitted scenarios, false fingerprints, substituted members and invalid signatures", () => {
    const s = open(),
      t = s.releases.freeze(input, make);
    s.releases.claim(t.id, claimSignature(t), pub, () => {});
    const r = signed(t);
    const check = (ticket: ReleaseTicket, sig: ReleaseReceipt) => checkReleaseSignature(ticket, sig, pub);
    for (const bad of [
      signed(t, { probes: [] }),
      signed(t, { members: [] }),
      signed(t, { fingerprint: other }),
      signed(t, { treeHash: h }),
      signed(t, { ticket: other }),
      { ...r, signature: "x".repeat(88) },
    ])
      expect(() => s.releases.receive(t.id, bad, check)).toThrow();
    expect(s.releases.find(t.id).receipt).toBeUndefined();
    const result = s.releases.receive(t.id, r, check);
    expect(s.releases.receive(t.id, r, check)).toEqual(result);
    expect(() => s.releases.receive(t.id, signed(t, { tests: 1 }), check)).toThrow();
  });
  it("requires an exclusive authenticated run, preserves failure and permits a new round", () => {
    const { releases: r } = open(),
      t = r.freeze(input, make);
    const run = () => r.claim(t.id, claimSignature(t), pub, () => {});
    const check = (ticket: ReleaseTicket, sig: ReleaseReceipt) => checkReleaseSignature(ticket, sig, pub);
    expect(() => r.receive(t.id, signed(t), check)).toThrow(/签收/);
    expect(() => r.claim(t.id, claimSignature({ ...t, id: "other" }), pub, () => {})).toThrow();
    expect(() =>
      r.claim(t.id, claimSignature(t), pub, () => {
        throw Error("changed");
      })
    ).toThrow();
    run();
    expect(() => run()).toThrow();
    const proof = {
      schemaVersion: "m3.regression.v1",
      ticket: digest(t),
      finishedAt: new Date().toISOString(),
      status: "failed",
      stage: "combination",
      reason: "组合失败",
    };
    const sig = sign(null, Buffer.from(canonical(proof)), keys.privateKey).toString("base64");
    expect(r.receive(t.id, { proof, signature: sig }, check).status).toBe("failed");
    expect(() => r.receive(t.id, signed(t), check)).toThrow();
    const next = r.freeze({ ...input, previous: t.id, requestId: "again" }, make);
    expect(() => r.claim(next.id, claimSignature(t), pub, () => {})).toThrow();
    expect(r.find(t.id).receipt?.proof).toEqual(proof);
  });
  it("deduplicates caller methods, never suites or methods that only share a name", () => {
    expect(
      unionRows([
        [
          ["x", "same"],
          ["x", "one"],
        ],
        [
          ["x", "same"],
          ["y", "same"],
        ],
      ])
    ).toEqual([
      ["x", "one"],
      ["x", "same"],
      ["y", "same"],
    ]);
  });
});
