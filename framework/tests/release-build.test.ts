import { generateKeyPairSync, sign } from "node:crypto";
import { join } from "node:path";
import { mkdirSync, writeFileSync, unlinkSync } from "node:fs";
import { afterEach, it, describe, expect, vi } from "vitest";
import {
  OpenReleaseBuildSchema,
  ReviewReleaseBuildSchema,
  ReleaseBuildReceiptSchema,
  ReleaseBuildRoundSchema,
  type ReleaseTicket,
} from "@client-agent-os/core-types";
import { canonical, digest, sha256, nativeKeyId } from "@client-agent-os/verifier-engine";
import { buildAuthorization, RequirementLifecycleStore } from "@client-agent-os/durable-engine";
import {
  readReleaseBuild,
  buildReleaseReceipt,
  ReleaseBuildHistory,
} from "../packages/verifier-engine/src/release-build.js";
import { platformFixture, embedded } from "./platform-fixture.js";
import { fixtureApp } from "./acceptance-fixture.js";

const native = vi.hoisted(() => ({ inspectApk: vi.fn(), inspectIpa: vi.fn() }));
vi.mock("../packages/verifier-engine/src/reference-signing.js", () => native);
const h = digest("release"),
  other = digest("different");
const keys = generateKeyPairSync("ed25519");
const key = keys.publicKey.export({ format: "pem", type: "spki" }).toString();
const stores: RequirementLifecycleStore[] = [];
afterEach(() => {
  while (stores.length) stores.pop()!.close();
  vi.resetAllMocks();
});

function fixture() {
  const { root, profile, files } = platformFixture(true);
  const members = ["a", "b", "c"].map((k) => ({
    reqId: k,
    module: "reference/" + k,
    manifestHash: digest(k),
    revision: 1,
    candidateId: "candidate-" + k,
  }));
  const ticket: ReleaseTicket = {
    id: "rc-test",
    schemaVersion: "m3.integration.v1",
    version: "1.1-internal",
    actor: "local",
    channel: "internal",
    requestId: "test",
    at: new Date().toISOString(),
    previous: null,
    reason: "initial",
    rollback: "previous",
    conflicts: [],
    snapshot: h,
    tree: h,
    head: "a".repeat(40),
    config: h,
    baseline: h,
    patch: h,
    keyId: h,
    probes: [h],
    planned: members.map((m) => ({
      ...m,
      title: m.reqId,
      priority: "P1",
      owner: "dev",
      epic: "",
      due: "",
      dependsOn: [],
      files: [],
      readyForIntegration: false,
    })),
    included: members.map((m) => m.reqId),
    deferred: [],
  };
  const time = new Date().toISOString();
  const round = ReleaseBuildRoundSchema.parse({
    schemaVersion: "m3.build.round.v1",
    releaseId: ticket.id,
    version: ticket.version,
    appVersion: "2.2.3",
    buildId: "20020008",
    integrationHash: h,
    ticketHash: digest(ticket),
    head: ticket.head,
    treeHash: other,
    fingerprint: h,
    members,
    attemptId: "rb-round",
    previousAttemptId: null,
    keyId: nativeKeyId(key),
    issuedAt: time,
    tasks: profile.targets.map((t) => {
      if (t.platform === "harmonyos") throw Error();
      const bytes = embedded[t.platform];
      return { ...t, buildTaskId: "task-" + t.platform, embedded: { sha256: sha256(bytes), size: bytes.length } };
    }),
  });
  const dir = join(root, "verification", round.releaseId, "runs", round.attemptId);
  mkdirSync(dir, { recursive: true });
  const reports = round.tasks.map((t) => {
    const { platform, appId, signingIdentity, channel, buildTaskId } = t;
    const info = { appId, signingIdentity, channel, buildId: round.buildId };
    const inspect = platform === "ios" ? native.inspectIpa : native.inspectApk;
    inspect.mockReturnValue({ ...info, version: round.appVersion });
    writeFileSync(join(dir, platform === "ios" ? "ios.ipa" : "android.apk"), files[platform]);
    return {
      ...info,
      platform,
      buildTaskId,
      artifactSha256: sha256(files[platform]),
      target: "device" as const,
      toolchain: "test",
      builtAt: time,
    };
  });
  const receipt = buildReleaseReceipt(round, reports, round.appVersion, dir);
  const seal = (body: unknown) => {
    const bytes = Buffer.from(JSON.stringify(body));
    writeFileSync(join(dir, "platform.json"), bytes);
    writeFileSync(join(dir, "platform.sig"), sign(null, bytes, keys.privateKey));
  };
  seal(receipt);
  const review = () => readReleaseBuild(root, round, key);
  return { root, dir, round, ticket, receipt, seal, review };
}

describe("M3 release installation packages", () => {
  it("accepts only a server-owned round with an explicit predecessor", () => {
    const input = { integrationHash: h, previousAttemptId: null };
    expect(OpenReleaseBuildSchema.parse(input)).toEqual(input);
    for (const patch of [
      { appVersion: "1.0.1" },
      { reports: [] },
      { members: ["x"] },
      { command: "build" },
      { previousAttemptId: undefined },
      { key },
    ])
      expect(OpenReleaseBuildSchema.safeParse({ ...input, ...patch }).success).toBe(false);
    expect(
      ReviewReleaseBuildSchema.safeParse({ integrationHash: h, attemptId: "rb-id", readyForQa: true }).success
    ).toBe(false);
  });
  it("rejects signed exclusions, additions, reordered members, changed revisions and wrong package pairs", () => {
    const { receipt: r, seal, review } = fixture();
    expect(review().receipt).toEqual(r);
    const a = r.members[0]!,
      b = r.reports[0]!;
    for (const patch of [
      { members: r.members.slice(1) },
      { members: [...r.members, a] },
      { members: [...r.members].reverse() },
      { members: [{ ...a, revision: 2 }, ...r.members.slice(1)] },
      { members: [{ ...a, manifestHash: other }, ...r.members.slice(1)] },
      { integrationHash: other },
      { ticketHash: other },
      { releaseId: "rc-prior" },
      { treeHash: h },
      { fingerprint: other },
      { attemptId: "rb-prior" },
      { appVersion: "1.0.0" },
      { reports: [b] },
      { reports: [b, b] },
      { reports: [...r.reports].reverse() },
    ]) {
      seal({ ...r, ...patch });
      expect(review).toThrow();
    }
  });
  it("never accepts cross-platform evidence, smoke, or claims of readiness", () => {
    const { receipt: r, seal, review } = fixture();
    for (const bad of [
      { smoke: {} },
      { readyForRelease: true },
      { platform: "ios" },
      { buildTaskId: "old" },
      { buildId: "12" },
      { embedded: r.reports[1]!.embedded },
      { target: "simulator" },
      { size: 1 },
      { signingIdentity: "other" },
      { channel: "store" },
      { appId: "other" },
      { builtAt: new Date(0).toISOString() },
    ]) {
      seal({ ...r, reports: [{ ...r.reports[0], ...bad }, r.reports[1]] });
      expect(review).toThrow();
    }
    expect(ReleaseBuildReceiptSchema.safeParse({ ...r, readyForQa: true }).success).toBe(false);
  });
  it("compares the bytes embedded in a structurally valid replacement even with a new signed file hash", () => {
    const { dir, root, receipt, review, seal } = fixture();
    const apk = fixtureApp(root, "android", {
      "assets/index.android.bundle": Buffer.alloc(embedded.android.length, 1),
    });
    writeFileSync(join(dir, "android.apk"), apk);
    receipt.reports[0]!.size = apk.length;
    receipt.reports[0]!.artifactSha256 = sha256(apk);
    seal(receipt);
    expect(review).toThrow(/内置包/);
  });
  it("verifies native facts and invalidates a cached result when a binary or signature changes", () => {
    const { root, dir, round, review } = fixture(),
      cache = new ReleaseBuildHistory();
    const record = review();
    const check = () => cache.verify(root, round, key, record);
    check();
    check();
    expect(native.inspectIpa).toHaveBeenCalledTimes(2);
    native.inspectIpa.mockReturnValueOnce({ version: "9.9.9" });
    expect(review).toThrow(/签名或产品版本/);
    writeFileSync(join(dir, "platform.sig"), Buffer.alloc(64));
    expect(check).toThrow();
    unlinkSync(join(dir, "android.apk"));
    expect(check).toThrow();
  });
  it("retries a lost acknowledgement only for the same verified pair until a rebuild supersedes it", () => {
    const { ticket, round, receipt } = fixture();
    const store = new RequirementLifecycleStore(":memory:");
    stores.push(store);
    const ledger = store.releases.builds;
    const open = (previousAttemptId: string | null) =>
      ledger.open(ticket, previousAttemptId, (attemptId, issuedAt) => ({
        ...round,
        attemptId,
        issuedAt,
        previousAttemptId,
      })).round;
    const r = open(null),
      current = () => {};
    const review = (receiptHash: string, builtAt = new Date().toISOString()) =>
      ledger.change(ticket, r, key, "review", current, undefined, {
        receiptHash,
        receipt: {
          ...receipt,
          attemptId: r.attemptId,
          roundHash: digest(r),
          executedAt: builtAt,
          reports: receipt.reports.map((p) => ({ ...p, builtAt })),
        },
      });
    expect(() => review(h)).toThrow();
    const auth = sign(null, Buffer.from(canonical(buildAuthorization(r, "claim"))), keys.privateKey).toString("base64");
    ledger.change(ticket, r, key, "claim", current, auth);
    expect(() => review(h, new Date(0).toISOString())).toThrow();
    const finished = new Date().toISOString();
    const accepted = review(h, finished);
    expect(accepted.status).toBe("verified");
    expect(review(h, finished)).toEqual(accepted);
    expect(() => review(other, finished)).toThrow();
    open(r.attemptId);
    expect(() => review(h, finished)).toThrow();
    expect(ledger.history(ticket.id).map((e) => e.status)).toEqual(["queued", "verified", "running", "queued"]);
  });
  it("fences competing claims and superseded attempts and keeps prior failures", () => {
    const { ticket: t, round: r } = fixture();
    const s = new RequirementLifecycleStore(":memory:");
    stores.push(s);
    const ledger = s.releases.builds,
      current = () => {};
    const open = (previousAttemptId: string | null) =>
      ledger.open(t, previousAttemptId, (attemptId, issuedAt) => ({ ...r, attemptId, issuedAt, previousAttemptId }))
        .round;
    const sig = (round: typeof r, op: "claim" | "fail") =>
      sign(null, Buffer.from(canonical(buildAuthorization(round, op))), keys.privateKey).toString("base64");
    const one = open(null),
      claim = () => ledger.change(t, one, key, "claim", current, sig(one, "claim"));
    expect(() => open(null)).toThrow();
    expect(() => ledger.change(t, one, key, "claim", current, sig(one, "fail"))).toThrow();
    expect(() =>
      ledger.change(
        t,
        one,
        key,
        "claim",
        () => {
          throw Error("stale");
        },
        sig(one, "claim")
      )
    ).toThrow();
    expect(claim().status).toBe("running");
    expect(claim).toThrow();
    ledger.change(t, one, key, "fail", current, sig(one, "fail"));
    const two = open(one.attemptId);
    expect(claim).toThrow();
    expect(() => ledger.change(t, two, key, "claim", current, sig(one, "claim"))).toThrow();
    expect(ledger.history(t.id).map((e) => e.status)).toEqual(["queued", "failed", "running", "queued"]);
  });
});
