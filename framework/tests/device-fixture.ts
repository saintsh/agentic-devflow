// All credentials, package markers and observations here live in ephemeral test fixtures.
import { generateKeyPairSync, sign } from "node:crypto";
import { mkdirSync, realpathSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { digest, sha256 } from "@client-agent-os/verifier-engine";
import { computeReleaseReadiness } from "@client-agent-os/durable-engine";
import type {
  DeviceGrant,
  DeviceObservation,
  DeviceReceipt,
  DeviceRound,
  ReleaseDeviceRound,
  DeviceTask,
} from "@client-agent-os/core-types";
import { fixture, publicKey as codeKey } from "./native-candidate-fixture.js";
import { embedded, platformFixture } from "./platform-fixture.js";

export const serial = { android: "TESTSERIAL", ios: "00008110-1234567890ABCDEF" };
export const keys = generateKeyPairSync("ed25519");
export const trust = {
  publicKey: keys.publicKey.export({ format: "pem", type: "spki" }).toString(),
  targets: { android: sha256(serial.android), ios: sha256(serial.ios) },
};
export function grant(round: DeviceRound | ReleaseDeviceRound): DeviceGrant {
  return {
    ...serial,
    action: "install-fresh-launch-observe",
    deviceAttemptId: round.deviceAttemptId,
    roundHash: digest(round),
    expiresAt: new Date(Date.now() + 60_000).toISOString(),
  };
}

export function setup(deviceTrust: typeof trust | null = trust) {
  const ci = platformFixture(true);
  const artifactsDir = realpathSync(ci.root);
  const config = {
    artifactsDir,
    profile: ci.profile,
    ciPublicKey: ci.publicKey,
    codeKey,
    deviceTrust: deviceTrust ?? undefined,
  };
  const f = fixture({ ...config, profiles: [ci.profile] }, embedded);
  f.claim();
  f.receive();
  const { candidateId, manifestHash } = f.approve();
  const { store, reqId } = f;
  const subject = { candidateId, manifestHash, revision: 1 };
  const parent = store.openPlatformRound(reqId, { ...subject, previousAttemptId: null });
  const { attemptId } = parent;
  ci.write(parent, (r) => {
    r.runner = "reference-local-build-v1";
    for (const report of r.reports) {
      delete report.smoke;
      report.buildId = "20020008";
    }
  });
  const build = store.reviewPlatformRound(reqId, { ...subject, attemptId });
  const scope = { ...subject, attemptId, buildReceiptHash: build.receiptHash! };
  const open = (previousDeviceAttemptId: string | null = null) =>
    store.openDeviceRound(reqId, { ...scope, previousDeviceAttemptId });
  const review = (deviceAttemptId: string) => store.reviewDeviceRound(reqId, { ...scope, deviceAttemptId });
  const current = () => store.getRequirement(reqId)!;
  return {
    ci,
    config,
    parent,
    scope,
    store,
    reqId,
    open,
    review,
    current,
    ready: () => computeReleaseReadiness(current()),
  };
}
export function observed(round: DeviceRound | ReleaseDeviceRound, t: DeviceTask) {
  const at = new Date().toISOString();
  return {
    outcome: "observed",
    deviceAttemptId: round.deviceAttemptId,
    roundHash: digest(round),
    platform: t.platform,
    taskId: t.taskId,
    deviceHash: trust.targets[t.platform],
    target: "device",
    startedAt: at,
    endedAt: at,
    osVersion: "test",
    installedAt: at,
    launchedAt: at,
    observedAt: at,
    appId: t.appId,
    buildId: t.buildId,
    launchPid: 88,
    finalPid: 88,
    installedSha256: t.installedSha256,
    executableSha256: t.executableSha256,
    loadedBundleSha256: t.embeddedSha256,
    foreground: true,
    source: t.platform === "android" ? "android-hermes-file" : "ios-rcthost-file",
  } satisfies DeviceObservation;
}
export function publish(
  root: string,
  round: DeviceRound,
  opts: {
    android?: Record<string, unknown>;
    xml?: (value: string) => string;
    change?: (r: DeviceReceipt) => void;
    blocked?: boolean;
  } = {}
) {
  const { reqId, revision, candidateId, manifestHash, attemptId, deviceAttemptId, buildRoundHash, buildReceiptHash } =
    round;
  const dir = join(root, "verification", candidateId, "runs", deviceAttemptId);
  mkdirSync(dir, { recursive: true });
  function save(file: string, data: string) {
    writeFileSync(join(dir, file), data);
    return sha256(data);
  }
  const reports = round.tasks.map((t) => {
    const { platform, taskId, artifactSha256 } = t;
    const o = observed(round, t);
    if (platform === "android" && opts.blocked) {
      const { deviceHash, startedAt, endedAt, roundHash, target } = o;
      const obs = {
        deviceHash,
        startedAt,
        endedAt,
        roundHash,
        target,
        taskId,
        platform,
        deviceAttemptId,
        outcome: "blocked",
        step: "launch",
      };
      return { platform, taskId, artifactSha256, observation: save(platform + ".json", JSON.stringify(obs)) };
    }
    const observation = save(
      platform + ".json",
      JSON.stringify(platform === "android" ? { ...o, ...opts.android } : o)
    );
    const xml =
      '<testsuite name="' +
      taskId +
      '" id="' +
      observation +
      '"><testcase classname="ReferenceSmoke" name="installAndLaunch"></testcase></testsuite>';
    return {
      platform,
      taskId,
      artifactSha256,
      observation,
      junit: save(platform + ".xml", platform === "android" && opts.xml ? opts.xml(xml) : xml),
    };
  });
  const receipt: DeviceReceipt = {
    schemaVersion: "m2.device.receipt.v1",
    runner: "reference-physical-v1",
    reqId,
    revision,
    candidateId,
    manifestHash,
    attemptId,
    deviceAttemptId,
    buildRoundHash,
    buildReceiptHash,
    executedAt: new Date().toISOString(),
    roundHash: digest(round),
    reports,
  };
  opts.change?.(receipt);
  const bytes = Buffer.from(JSON.stringify(receipt));
  writeFileSync(join(dir, "device.json"), bytes);
  writeFileSync(join(dir, "device.sig"), sign(null, bytes, keys.privateKey));
  return dir;
}
