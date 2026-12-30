// Structural archives, ephemeral keys and process observations exist only inside these tests.
import { generateKeyPairSync, sign } from "node:crypto";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, it, expect, vi } from "vitest";
import { ReleaseBuildRoundSchema, type ReleaseDeviceRound, type DeviceTask } from "@client-agent-os/core-types";
import { RequirementLifecycleStore } from "@client-agent-os/durable-engine";
import {
  buildReleaseReceipt,
  readReleaseBuild,
  digest,
  nativeKeyId,
  sha256,
  releaseDeviceSelection,
  executeReleaseDevices,
  readReleaseDeviceReceipt,
} from "@client-agent-os/verifier-engine";
import { ReleaseDevices } from "../apps/control-plane/src/release-devices.js";
import type { Registry } from "../apps/control-plane/src/native-registry.js";
import { fixtureMachO } from "./acceptance-fixture.js";
import { embedded, platformFixture } from "./platform-fixture.js";
import { keys, trust, grant, observed } from "./device-fixture.js";
const tools = vi.hoisted(() => ({
  inspectApk: vi.fn(),
  inspectIpa: vi.fn(),
  extractSignedIpa: vi.fn(),
  observeReference: vi.fn(),
}));
vi.mock("../packages/verifier-engine/src/reference-signing.js", () => tools);
vi.mock("../packages/verifier-engine/src/reference-device.js", () => tools);
const stores: RequirementLifecycleStore[] = [];
afterEach(() => {
  while (stores.length) stores.pop()!.close();
  vi.resetAllMocks();
});
const key = generateKeyPairSync("ed25519"),
  publicKey = key.publicKey.export({ type: "spki", format: "pem" }).toString();
const h = digest("scope");
function setup(physical = true) {
  const s = new RequirementLifecycleStore(":memory:");
  stores.push(s);
  const { root, profile, files, publicKey: code } = platformFixture(true);
  const members = ["a", "b", "c"].map((k) => ({
    reqId: k,
    revision: 1,
    candidateId: "test-" + k,
    module: "reference/" + k,
    manifestHash: digest(k),
  }));
  const planned = members.map((m) => ({
    ...m,
    owner: "pilot",
    priority: "P1" as const,
    due: "",
    epic: "",
    title: m.reqId,
    files: [],
    dependsOn: [],
    readyForIntegration: false,
  }));
  const version = "internal.1",
    head = "a".repeat(40);
  const freeze = (id: string, previous: string | null = null) => {
    const include = members.slice(0, previous ? 2 : 3).map((m) => m.reqId);
    return s.releases.freeze(
      { action: "freeze", version, requestId: id, previous, include, snapshot: h, reason: "test", rollback: "prior" },
      () => ({
        planned,
        head,
        tree: h,
        baseline: h,
        config: h,
        keyId: nativeKeyId(code),
        patch: h,
        probes: [],
        included: include,
        deferred: previous ? ["c"] : [],
      })
    );
  };
  const ticket = freeze("one");
  const runtime = s.releases.runtime;
  const time = new Date().toISOString();
  const build = ReleaseBuildRoundSchema.parse({
    schemaVersion: "m3.build.round.v1",
    version,
    head,
    releaseId: ticket.id,
    members,
    appVersion: "2.2.3",
    buildId: "20020008",
    integrationHash: h,
    ticketHash: digest(ticket),
    treeHash: h,
    fingerprint: h,
    attemptId: "rb-test",
    previousAttemptId: null,
    keyId: nativeKeyId(publicKey),
    issuedAt: time,
    tasks: profile.targets.map((t) => {
      if (t.platform === "harmonyos") throw Error();
      const bytes = embedded[t.platform];
      return { ...t, buildTaskId: "build-" + t.platform, embedded: { sha256: sha256(bytes), size: bytes.length } };
    }),
  });
  const path = join(root, "verification", ticket.id, "runs"),
    dir = join(path, build.attemptId);
  mkdirSync(dir, { recursive: true });
  const reports = build.tasks.map((t) => {
    const { platform, buildTaskId, appId, signingIdentity, channel } = t;
    const facts = { appId, signingIdentity, channel, buildId: build.buildId, version: build.appVersion };
    (platform === "android" ? tools.inspectApk : tools.inspectIpa).mockReturnValue(facts);
    if (platform === "ios")
      tools.extractSignedIpa.mockImplementation((_: string, scratch: string) => {
        const sig = join(scratch, "Payload/Reference.app/_CodeSignature");
        mkdirSync(sig, { recursive: true });
        writeFileSync(join(sig, "CodeResources"), "fixture-resources");
        writeFileSync(join(sig, "../Reference"), fixtureMachO("ios"));
        return facts;
      });
    writeFileSync(join(dir, platform === "android" ? "android.apk" : "ios.ipa"), files[platform]);
    return {
      appId,
      signingIdentity,
      channel,
      buildTaskId,
      buildId: build.buildId,
      platform,
      builtAt: time,
      target: "device" as const,
      toolchain: "test",
      artifactSha256: sha256(files[platform]),
    };
  });
  const bytes = Buffer.from(JSON.stringify(buildReleaseReceipt(build, reports, build.appVersion, dir)));
  writeFileSync(join(dir, "platform.json"), bytes);
  writeFileSync(join(dir, "platform.sig"), sign(null, bytes, key.privateKey));
  const review = readReleaseBuild(root, build, publicKey);
  const config = { artifactsDir: root, publicKey, profile };
  const reg = { config: { publicKey: code }, profiles: [] } as unknown as Registry;
  const service = (devices?: typeof trust) =>
    new ReleaseDevices(s.releases, reg, config, devices, () => ({ round: build, review, packagesVerified: true }));
  const api = service(physical ? trust : undefined);
  const select = () => ({
    activation: runtime.current(ticket),
    integrationHash: h,
    attemptId: build.attemptId,
    buildReceiptHash: review.receiptHash,
    previousDeviceAttemptId: runtime.history(ticket.id)[0]?.round.deviceAttemptId ?? null,
  });
  const open = () => api.open(ticket, select()).round!;
  const ack = (r: ReleaseDeviceRound) => api.review(ticket, releaseDeviceSelection(r));
  const capture = (round: ReleaseDeviceRound, refresh = async () => {}) =>
    executeReleaseDevices({ root, round, refresh }, grant(round), keys.privateKey, trust.publicKey);
  tools.observeReference.mockImplementation(observed);
  return { api, ticket, runtime, select, open, ack, capture, root, path, dir, files, service, freeze };
}
describe("version runtime evidence", () => {
  it("cannot turn preflight into device authority or inject targets, bytes and results", async () => {
    const f = setup(false),
      input = f.select();
    for (const bad of [
      { execution: { mode: "physical" } },
      { deviceVerified: true },
      { devices: trust.targets },
      { packages: [] },
      { activation: digest(0) },
      { attemptId: "rb-old" },
      { integrationHash: digest(1) },
      { buildReceiptHash: digest(2) },
    ])
      expect(() => f.api.open(f.ticket, { ...input, ...bad })).toThrow();
    const r = f.open();
    expect(f.api.view(f.ticket)).toMatchObject({
      status: "preflight",
      preflight: { deviceActions: 0, runEvidence: "missing" },
      readyForQa: false,
    });
    expect(() => f.api.open(f.ticket, input)).toThrow();
    expect(() => f.ack(r)).toThrow(/预检/);
    await expect(f.capture(r)).rejects.toThrow(/授权/);
    expect(tools.observeReference).not.toHaveBeenCalled();
    expect(() => f.service({ ...trust, publicKey }).open(f.ticket, f.select())).toThrow();
  });
  it("checks the configured device authority and selection before the first driver action", async () => {
    const f = setup(),
      r = f.open();
    const ctx = { root: f.root, round: r, refresh: async () => {} };
    await expect(executeReleaseDevices(ctx, grant(r), keys.privateKey, publicKey)).rejects.toThrow(/公钥/);
    await expect(
      f.capture(r, async () => {
        throw Error("stale");
      })
    ).rejects.toThrow(/stale/);
    expect(tools.observeReference).not.toHaveBeenCalled();
  });
  it("binds independent observations to both original binaries and withdraws old downloads on a new round", async () => {
    const f = setup(),
      r = f.open();
    const task = r.tasks[0]!;
    const download = () => f.api.download(f.ticket, r.deviceAttemptId, task.platform, task.artifactSha256);
    expect(download).toThrow();
    const hash = await f.capture(r);
    const result = f.ack(r);
    expect(result).toMatchObject({
      status: "verified",
      deviceVerified: true,
      readyForQa: true,
      review: { receiptHash: hash },
    });
    expect(f.ack(r)).toEqual(result);
    expect(f.runtime.history(f.ticket.id)).toHaveLength(2);
    expect(download().bytes).toEqual(f.files.android);
    expect(() => f.api.download(f.ticket, r.deviceAttemptId, "ios", task.artifactSha256)).toThrow();
    for (const patch of [
      { memberHash: digest(1) },
      { activation: digest(2) },
      { buildReceiptHash: digest(3) },
      { releaseId: "rc-other" },
    ])
      expect(() => readReleaseDeviceReceipt(f.root, { ...r, ...patch }, trust.publicKey)).toThrow();
    const next = f.open();
    expect(next.deviceAttemptId).not.toBe(r.deviceAttemptId);
    expect(() => f.ack(r)).toThrow();
    expect(download).toThrow();
  });
  it("rejects a valid signature over a different runtime bundle and revoked observations", async () => {
    const f = setup(),
      r = f.open();
    tools.observeReference.mockImplementationOnce((plan: ReleaseDeviceRound, t: DeviceTask) => ({
      ...observed(plan, t),
      loadedBundleSha256: digest("old bundle"),
    }));
    await f.capture(r);
    expect(f.ack(r)).toMatchObject({ status: "failed", readyForQa: false });
    writeFileSync(join(f.path, r.deviceAttemptId, "ios.json"), "{}");
    expect(f.api.view(f.ticket)).toMatchObject({ status: "invalid", readyForQa: false });
  });
  it("blocks publication and cleans up if the selected version moves during execution", async () => {
    const f = setup(),
      r = f.open();
    let calls = 0;
    await expect(
      f.capture(r, async () => {
        if (++calls > 1) throw Error("changed");
      })
    ).rejects.toThrow(/changed/);
    expect(existsSync(join(f.path, r.deviceAttemptId))).toBe(false);
    expect(f.api.view(f.ticket).status).toBe("preflight");
  });
  it("restores only a verified original pair and requires a new preflight even after switching back", async () => {
    const f = setup(),
      r = f.open();
    await f.capture(r);
    f.ack(r);
    const b = f.freeze("two", f.ticket.id);
    const target = {
      previous: b.id,
      activation: f.runtime.current(b),
      integrationHash: r.integrationHash,
      buildReceiptHash: r.buildReceiptHash,
      attemptId: r.attemptId,
      reason: "back",
    };
    expect(f.api.view(f.ticket).status).toBe("invalid");
    expect(() => f.api.restore(f.ticket, { ...target, buildReceiptHash: digest(0) })).toThrow();
    const apk = join(f.dir, "android.apk");
    writeFileSync(apk, Buffer.from("bad"));
    expect(() => f.api.restore(f.ticket, target)).toThrow();
    expect(f.runtime.current(b)).toBe(target.activation);
    writeFileSync(apk, f.files.android);
    f.api.restore(f.ticket, target);
    expect(f.api.view(f.ticket)).toMatchObject({ status: "superseded", readyForQa: false });
    expect(() => f.ack(r)).toThrow();
    expect(() => f.api.restore(f.ticket, target)).toThrow();
    const next = f.open();
    expect(next.activation).not.toBe(r.activation);
    expect(next.previousDeviceAttemptId).toBe(r.deviceAttemptId);
    expect(f.api.view(f.ticket).readyForQa).toBe(false);
  });
  it("does not revive old evidence on plan reversal or after re-freezing a different selection", () => {
    const f = setup(false),
      r = f.open();
    f.runtime.planChanged(f.ticket.version, "a");
    expect(f.api.view(f.ticket).status).toBe("invalid");
    const b = f.freeze("two", f.ticket.id);
    expect(() =>
      f.api.restore(f.ticket, {
        previous: b.id,
        activation: f.runtime.current(b),
        integrationHash: r.integrationHash,
        buildReceiptHash: r.buildReceiptHash,
        attemptId: r.attemptId,
        reason: "back",
      })
    ).toThrow();
  });
});
