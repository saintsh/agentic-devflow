import { afterEach, describe, expect, it, vi } from "vitest";
import {
  PublicationCommandSchema,
  type PublicationArtifact,
  type PublicationManifest,
  type PublicationCommand,
} from "@client-agent-os/core-types";
import { RequirementLifecycleStore } from "@client-agent-os/durable-engine";
import { guardLocalPublication } from "@client-agent-os/release-guardian";
import { digest, sha256 } from "@client-agent-os/verifier-engine";

const bytes = { android: Buffer.from("apk"), ios: Buffer.from("ipa") };
const h = digest("proof"),
  other = digest("different");
function input() {
  const members = [{ reqId: "a", module: "reference/a", revision: 1, candidateId: "ca", manifestHash: h }];
  const subject = {
    releaseId: "rc-a",
    head: "a".repeat(40),
    integrationHash: h,
    treeHash: h,
    ticketHash: h,
    fingerprint: h,
    version: "1-internal",
    attemptId: "rb-a",
    buildId: "100",
    appVersion: "1.0.0",
    members,
  };
  const targets = (["android", "ios"] as const).map((platform) => ({
    platform,
    appId: "org.example.reference",
    signingIdentity: "sha256:" + digest(platform),
    smokeMethod: "S#smoke",
    integrationMethod: "I#test",
    channel: platform === "android" ? "reference-develop-debug" : "reference-iphoneos-development",
  }));
  const tasks = targets.map((t) => ({ ...t, buildTaskId: "build-" + t.platform, embedded: { sha256: h, size: 1 } }));
  const at = new Date().toISOString();
  const probes = tasks.map(({ platform, buildTaskId, appId, signingIdentity, channel, smokeMethod }) => ({
    platform,
    appId,
    channel,
    smokeMethod,
    buildTaskId,
    signingIdentity,
    taskId: "probe-" + platform,
    buildId: subject.buildId,
    artifactSha256: sha256(bytes[platform]),
    embeddedSha256: h,
    installedSha256: h,
  }));
  const reports = probes.map(({ platform, appId, buildId, channel, buildTaskId, signingIdentity, artifactSha256 }) => ({
    platform,
    appId,
    buildId,
    channel,
    buildTaskId,
    signingIdentity,
    artifactSha256,
    target: "device" as const,
    toolchain: "test",
    builtAt: at,
    size: bytes[platform].length,
    embedded: { sha256: h, size: 1 },
  }));
  const source: Parameters<typeof guardLocalPublication>[0] = {
    ticket: { id: subject.releaseId, included: ["a"], version: subject.version, channel: "internal" },
    build: { schemaVersion: "m3.build.round.v1", ...subject, tasks, issuedAt: at, previousAttemptId: null, keyId: h },
    receipt: {
      schemaVersion: "m3.build.receipt.v1",
      ...subject,
      runner: "reference-local-build-v1",
      reports,
      roundHash: h,
      executedAt: at,
    },
    device: {
      schemaVersion: "m3.device.round.v1",
      execution: { mode: "preflight" },
      releaseId: subject.releaseId,
      deviceAttemptId: "rd-a",
      activation: h,
      attemptId: subject.attemptId,
      memberHash: h,
      buildRoundHash: h,
      buildReceiptHash: h,
      integrationHash: h,
      previousDeviceAttemptId: null,
      issuedAt: at,
      tasks: probes,
    },
    preflight: {
      roundHash: h,
      deviceAttemptId: "rd-a",
      buildReceiptHash: h,
      packages: probes.map((p) => ({
        ...p,
        version: subject.appVersion,
        size: bytes[p.platform].length,
        packageVerified: true,
      })),
    },
    integrationHash: h,
    memberHash: h,
    deviceRoundHash: h,
    buildReceiptHash: h,
    deliveryHash: h,
    deviceVerified: false,
    blockers: ["QA pending"],
  };
  const profile = { module: "reference/release", apiVersion: "reference-local-build-v1", targets, baselines: [] };
  return { source, profile, freeze: () => guardLocalPublication(source, profile) };
}

describe("M5 isolated publication policy", () => {
  it("retains all production blockers and rejects client-authored decisions and evidence", () => {
    const m = input().freeze();
    expect(m).toMatchObject({ readyForRelease: false, released: false, deviceVerified: false });
    expect(m.productionBlockers).toContain("QA pending");
    const { destination, version, appVersion, buildId } = m;
    const body = {
      destination,
      version,
      appVersion,
      buildId,
      manifestHash: digest(m),
      action: "approve",
      reason: "check",
      taskId: "pub-" + "a".repeat(36),
      confirmLocalOnly: true,
    };
    expect(PublicationCommandSchema.parse(body)).toEqual(body);
    for (const extra of [
      { actor: "manager" },
      { destination: "store" },
      { receipts: [] },
      { readyForRelease: true },
      { confirmLocalOnly: false },
      { reason: "  " },
      { action: "execute" },
    ])
      expect(PublicationCommandSchema.safeParse({ ...body, ...extra }).success).toBe(false);
  });
  it.each([
    { version: "1.0.1" },
    { buildId: "200" },
    { appId: "wrong" },
    { channel: "store" },
    { signingIdentity: "sha256:" + other },
    { artifactSha256: other },
    { embeddedSha256: other },
    { installedSha256: other },
    { size: 99 },
    { packageVerified: false },
  ])("blocks mismatched inspected properties %j", (delta) => {
    const f = input();
    Object.assign(f.source.preflight.packages[1]!, delta);
    expect(f.freeze).toThrow(/ios/);
  });
  it("checks registered targets, signed receipt, ordered members and active device evidence separately", () => {
    const a = input();
    a.profile.targets[0]!.signingIdentity = "sha256:" + other;
    expect(a.freeze).toThrow();
    const b = input();
    b.source.receipt.reports[0]!.artifactSha256 = other;
    expect(b.freeze).toThrow();
    const c = input();
    c.source.ticket.included.push("b");
    expect(c.freeze).toThrow();
    const d = input();
    d.source.deviceVerified = true;
    expect(d.freeze).toThrow();
    const e = input();
    e.source.preflight.deviceAttemptId = "rd-other";
    expect(e.freeze).toThrow();
  });
});

const stores: RequirementLifecycleStore[] = [];
afterEach(() => {
  while (stores.length) stores.pop()!.close();
});
function setup() {
  const store = new RequirementLifecycleStore(":memory:");
  stores.push(store);
  const db = store.releases.publications,
    m = input().freeze();
  const { version, destination, appVersion, buildId } = m;
  const selected = { version, destination, appVersion, buildId, manifestHash: digest(m) };
  const prepare = { ...selected, action: "prepare" as const, previousTaskId: null };
  const read = vi.fn((_: PublicationManifest, p: PublicationArtifact) => bytes[p.platform]);
  const apply = (cmd: PublicationCommand, current = () => m) => db.apply(cmd, current, read);
  const taskId = apply(prepare).task!.id;
  const approve = { ...selected, taskId, action: "approve" as const, confirmLocalOnly: true as const, reason: "check" };
  const execute = { ...selected, taskId, action: "execute" as const };
  return { store, db, m, prepare, approve, execute, apply, read };
}
describe("M5 local executor", () => {
  it("keeps rejection final and binds the next approval to a new task and server actor", () => {
    const { store, apply, prepare, approve, execute, read } = setup();
    expect(() => apply(execute)).toThrow(/获批/);
    expect(() => apply(prepare)).toThrow();
    const { confirmLocalOnly, ...base } = approve;
    expect(apply({ ...base, action: "reject" }).task?.status).toBe("rejected");
    expect(() => apply(approve)).toThrow();
    const next = apply({ ...prepare, previousTaskId: approve.taskId }).task!;
    expect(() => apply(approve)).toThrow();
    expect(store.tasks.as("reviewer", () => apply({ ...approve, taskId: next.id })).task?.decision?.actor).toBe(
      "reviewer"
    );
    expect(() => apply(execute)).toThrow();
    expect(read).not.toHaveBeenCalled();
  });
  it("checks bytes, resumes only the missing platform and returns a stable receipt after replay", () => {
    const { db, m, apply, approve, execute, read, prepare } = setup();
    apply(approve);
    read.mockReturnValueOnce(bytes.android).mockReturnValueOnce(Buffer.from("bad"));
    expect(() => apply(execute)).toThrow(/原包/);
    const partial = db.view(m).task!;
    expect(partial.status).toBe("running");
    expect(partial.receipts.map((p) => p.platform)).toEqual(["android"]);
    const done = apply(execute);
    expect(done.task!.receipts[0]).toEqual(partial.receipts[0]);
    expect(done.task!.status).toBe("completed");
    expect(apply(execute)).toEqual(done);
    expect(read.mock.calls.map(([, p]) => p.platform)).toEqual(["android", "ios", "ios"]);
    const newer = { ...m, activation: other };
    expect(() => apply({ ...prepare, manifestHash: digest(newer) }, () => newer)).toThrow(/重复/);
    expect(() => apply(execute, () => newer)).toThrow(/变化/);
    expect(db.view(newer).task).toBeUndefined();
    expect(db.history(m.releaseId)).toHaveLength(1);
  });
  it.each([0, 1])("discards stale bytes when the selection changes during read %i", (index) => {
    const { m, apply, approve, execute, read, db } = setup();
    apply(approve);
    const selection = () => (read.mock.calls.length > index ? { ...m, deviceAttemptId: "rd-b" } : m);
    expect(() => apply(execute, selection)).toThrow(/变化/);
    expect(read).toHaveBeenCalledTimes(index + 1);
    expect(db.view(m).task?.receipts).toHaveLength(index);
    expect(() => apply(execute, selection)).toThrow();
    expect(() => apply({ ...execute, buildId: "200" })).toThrow();
    expect(read).toHaveBeenCalledTimes(index + 1);
  });
  it("does not hold a database transaction during reads and preserves a concurrent completion", () => {
    const { m, db, apply, approve, execute, read } = setup();
    apply(approve);
    let concurrent;
    read.mockImplementationOnce(() => {
      concurrent = apply(execute);
      return bytes.android;
    });
    const result = apply(execute);
    expect(result).toEqual(concurrent);
    expect(result.task?.receipts.map((p) => p.platform)).toEqual(["android", "ios"]);
    expect(db.history(m.releaseId)).toHaveLength(1);
  });
});
