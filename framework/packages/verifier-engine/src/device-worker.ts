import { referenceTarget } from "@client-agent-os/core-types";
import { createPublicKey, sign, type KeyObject } from "node:crypto";
import {
  constants,
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  realpathSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { regularFile } from "./project-snapshot.js";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import {
  DeviceGrantSchema,
  DeviceObservationSchema,
  DeviceReceiptSchema,
  DeviceRoundSchema,
  ReleaseDeviceReceiptSchema,
  type ReleaseDeviceRound,
  PlatformRoundSchema,
  ReviewDeviceRoundSchema,
  type DeviceGrant,
  type DeviceRound,
  type DeviceTask,
  type DeviceTrust,
  type VerificationProfile,
} from "@client-agent-os/core-types";
import { freezeDeviceRound, readDeviceReceipt, runtimeMatches } from "./device-round.js";
import { runtimeSubject, readReleaseDeviceReceipt } from "./release-device.js";
import { digest, sha256 } from "./manifest.js";
import { nativeKeyId, verifyNativeManifest } from "./native-receipt.js";
import { freezePlatformRound, readPlatformReceipt } from "./platform-round.js";
import { observeReference } from "./reference-device.js";
import { extractSignedIpa, inspectApk } from "./reference-signing.js";
import { evidenceDirectory, readEvidenceFile } from "./verification.js";

type Config = {
  artifactsDir: string;
  codeKey: string;
  ciPublicKey: string;
  profile: VerificationProfile;
  deviceTrust?: DeviceTrust;
};
type Job = { base: URL; reqId: string; selection: unknown; config: Config };
type State = {
  round: unknown;
  roundHash: string;
  receiptHash?: string;
  problem?: string;
  codeAttemptId?: string;
  device?: { round: unknown; problem?: string; receiptHash?: string };
  readiness?: { codeVerified?: boolean };
};

async function prepare({ base, reqId, selection, config }: Job) {
  if (
    !["127.0.0.1", "localhost", "[::1]"].includes(base.hostname) ||
    base.protocol !== "http:" ||
    base.username ||
    base.password ||
    !/^[\w-]{1,160}$/.test(reqId)
  )
    throw Error("仅允许本机工作台");
  const chosen = ReviewDeviceRoundSchema.parse(selection);
  const { artifactsDir: root, codeKey, ciPublicKey, profile, deviceTrust } = config;
  if (realpathSync(root) !== root) throw Error("需要真实绝对归档目录");
  const api = async (op: string, submit = false) => {
    const r = await fetch(new URL("/api/requirements/" + reqId + "/" + op, base), {
      method: submit ? "POST" : "GET",
      redirect: "error",
      signal: AbortSignal.timeout(30000),
      headers: { "content-type": "application/json" },
      body: submit ? JSON.stringify(chosen) : undefined,
    });
    if (!r.ok) throw Error("工作台拒绝 " + op + " (" + r.status + ")");
    return r.json();
  };
  const m = verifyNativeManifest(await api("candidate"), codeKey);
  if (
    m.reqId !== reqId ||
    chosen.manifestHash !== m.manifestHash ||
    chosen.revision !== m.revision ||
    chosen.candidateId !== m.candidateId
  )
    throw Error("当前代码候选不匹配");
  const state = (await api("device-round")) as State;
  const parent = freezePlatformRound(m, {
    ...PlatformRoundSchema.parse(state.round),
    codeKey,
    publicKey: ciPublicKey,
    profile,
  });
  const build = readPlatformReceipt(root, parent, ciPublicKey);
  if (chosen.attemptId !== parent.attemptId || chosen.buildReceiptHash !== build.receiptHash)
    throw Error("当前构建轮次或签名回执不匹配");
  const selected = DeviceRoundSchema.parse(state.device?.round);
  const round = freezeDeviceRound(
    root,
    parent,
    build,
    codeKey,
    selected,
    selected.execution.mode === "physical" ? deviceTrust : undefined
  );
  const check = (s: State) => {
    if (
      !s.device ||
      s.device.problem ||
      s.device.receiptHash ||
      s.problem ||
      !s.readiness?.codeVerified ||
      s.codeAttemptId !== m.receipt.proof.ticket.attemptId ||
      s.roundHash !== round.buildRoundHash ||
      digest(s.round) !== round.buildRoundHash ||
      s.receiptHash !== round.buildReceiptHash ||
      round.deviceAttemptId !== chosen.deviceAttemptId ||
      digest(s.device.round) !== digest(round)
    )
      throw Error("设备轮次已变化、已签收或证据失效");
  };
  check(state);
  return {
    root,
    round,
    dir: evidenceDirectory(root, m.candidateId, parent.attemptId),
    refresh: async () => check((await api("device-round")) as State),
    review: async () => (await api("device-review", true)) as State,
  };
}
type Round = DeviceRound | ReleaseDeviceRound;
type Inspection = { round: Round; dir: string };

function inspect({ round, dir }: Inspection, scratch: string, iosDevice?: string) {
  const packages = round.tasks.map((t) => {
    const file = t.platform === "android" ? "android.apk" : "ios.ipa";
    const path = join(scratch, file);
    copyFileSync(join(dir, file), path, constants.COPYFILE_EXCL | constants.COPYFILE_FICLONE);
    const size = readEvidenceFile(scratch, file, t.artifactSha256, 512 * 1024 * 1024).length;
    const facts = t.platform === "android" ? inspectApk(path) : extractSignedIpa(path, scratch, iosDevice);
    if (
      facts.buildId !== t.buildId ||
      facts.appId !== t.appId ||
      facts.channel !== t.channel ||
      facts.signingIdentity !== t.signingIdentity
    )
      throw Error("原生包与设备任务的身份不符");
    if (t.platform === "ios") {
      const host = join(scratch, "Payload/" + referenceTarget.iosProduct + ".app");
      if (
        sha256(regularFile(host, "_CodeSignature/CodeResources", 16 * 1024 * 1024)) !== t.installedSha256 ||
        sha256(regularFile(host, "Reference", 128 * 1024 * 1024)) !== t.executableSha256
      )
        throw Error("解包后 iOS 主程序或资源签名变化");
    }
    return { ...t, version: facts.version, size, packageVerified: true };
  });
  if (packages[0]!.version !== packages[1]!.version || packages[0]!.buildId !== packages[1]!.buildId)
    throw Error("双端版本不一致");
  return packages;
}

// The dry path has no command driver, signing key, grant or submit action.
export function preflightDevicePackages(ctx: Inspection) {
  const dir = mkdtempSync(join(realpathSync(tmpdir()), "aos-device-preflight-"));
  try {
    const packages = inspect(ctx, dir);
    return {
      mode: "preflight" as const,
      deviceAttemptId: ctx.round.deviceAttemptId,
      roundHash: digest(ctx.round),
      buildReceiptHash: ctx.round.buildReceiptHash,
      packages,
      deviceActions: 0 as const,
      runEvidence: "missing" as const,
      readyForQa: false as const,
    };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

export async function preflightReferenceDevices(job: Job) {
  const ctx = await prepare(job);
  const report = preflightDevicePackages(ctx);
  await ctx.refresh();
  return report;
}

export function checkGrant(round: Round, raw: unknown, key: KeyObject): DeviceGrant {
  const grant = DeviceGrantSchema.parse(raw);
  const remaining = Date.parse(grant.expiresAt) - Date.now();
  if (
    round.execution.mode !== "physical" ||
    key.type !== "private" ||
    key.asymmetricKeyType !== "ed25519" ||
    nativeKeyId(createPublicKey(key).export({ format: "pem", type: "spki" }).toString()) !== round.execution.keyId ||
    grant.roundHash !== digest(round) ||
    grant.deviceAttemptId !== round.deviceAttemptId ||
    remaining <= 0 ||
    remaining > 30 * 60_000 ||
    sha256(grant.android) !== round.execution.targets.android ||
    sha256(grant.ios) !== round.execution.targets.ios
  )
    throw Error("未获本轮指定双机的限时执行授权");
  return grant;
}

async function capture(
  stage: string,
  scratch: string,
  round: Round,
  task: DeviceTask,
  grant: DeviceGrant,
  fence: () => Promise<void>
) {
  const o = DeviceObservationSchema.parse(await observeReference(round, task, grant, scratch, fence));
  const save = (ext: string, data: string) => {
    writeFileSync(join(stage, task.platform + "." + ext), data, { flag: "wx", mode: 0o600 });
    return sha256(data);
  };
  const report = {
    platform: task.platform,
    taskId: task.taskId,
    artifactSha256: task.artifactSha256,
    observation: save("json", JSON.stringify(o)),
  };
  if (o.outcome === "blocked") return report;
  const result = runtimeMatches(task, o) ? "" : '<failure type="AssertionError" message="runtime identity mismatch"/>';
  const xml =
    '<testsuite name="' +
    task.taskId +
    '" id="' +
    report.observation +
    '"><testcase classname="ReferenceSmoke" name="installAndLaunch">' +
    result +
    "</testcase></testsuite>";
  return { ...report, junit: save("xml", xml) };
}

export async function executeReferenceDevices(job: Job, rawGrant: unknown, key: KeyObject) {
  const ctx = await prepare(job);
  const hash = await executePair(ctx, rawGrant, key, job.config.deviceTrust?.publicKey);
  const result = await ctx.review();
  if (result.device?.receiptHash !== hash) throw Error("设备签收摘要不符");
  return result;
}

export async function executeReleaseDevices(
  ctx: { root: string; round: ReleaseDeviceRound; refresh: () => Promise<void> },
  rawGrant: unknown,
  key: KeyObject,
  publicKey: string
) {
  const { root, round } = ctx;
  return executePair(
    { ...ctx, dir: evidenceDirectory(root, round.releaseId, round.attemptId) },
    rawGrant,
    key,
    publicKey
  );
}

async function executePair(
  ctx: Inspection & { root: string; refresh: () => Promise<void> },
  rawGrant: unknown,
  key: KeyObject,
  publicKey?: string
) {
  const { round, root } = ctx;
  const subjectId = round.schemaVersion === "m3.device.round.v1" ? round.releaseId : round.candidateId;
  const grant = checkGrant(round, rawGrant, key);
  if (!publicKey || round.execution.mode !== "physical" || nativeKeyId(publicKey) !== round.execution.keyId)
    throw Error("设备信任公钥与本轮不匹配");
  const fence = async () => {
    await ctx.refresh();
    checkGrant(round, grant, key);
  };
  const locks: string[] = [];
  const scratch = mkdtempSync(join(realpathSync(tmpdir()), "aos-device-run-"));
  try {
    const runs = dirname(ctx.dir),
      final = join(runs, round.deviceAttemptId);
    if (existsSync(final)) throw Error("设备回执已归档，请直接复核");
    for (const lock of [
      join(runs, "." + round.deviceAttemptId + ".lock"),
      ...[grant.android, grant.ios].map((id) => join(root, ".device-" + sha256(id) + ".lock")).sort(),
    ]) {
      mkdirSync(lock, { mode: 0o700 });
      locks.push(lock);
    }
    if (existsSync(final)) throw Error("设备回执已归档");
    await fence();
    inspect(ctx, scratch, grant.ios);
    const stage = join(locks[0]!, "verification", subjectId, "runs", round.deviceAttemptId);
    mkdirSync(stage, { recursive: true, mode: 0o700 });
    const reports = [];
    for (const task of round.tasks) reports.push(await capture(stage, scratch, round, task, grant, fence));
    await fence();
    const common = {
      runner: "reference-physical-v1",
      roundHash: digest(round),
      executedAt: new Date().toISOString(),
      reports,
    };
    const receipt =
      round.schemaVersion === "m3.device.round.v1"
        ? ReleaseDeviceReceiptSchema.parse({
            ...common,
            ...runtimeSubject(round),
            schemaVersion: "m3.device.receipt.v1",
          })
        : DeviceReceiptSchema.parse({
            ...common,
            schemaVersion: "m2.device.receipt.v1",
            reqId: round.reqId,
            revision: round.revision,
            candidateId: round.candidateId,
            manifestHash: round.manifestHash,
            attemptId: round.attemptId,
            buildRoundHash: round.buildRoundHash,
            buildReceiptHash: round.buildReceiptHash,
            deviceAttemptId: round.deviceAttemptId,
          });
    const bytes = Buffer.from(JSON.stringify(receipt));
    writeFileSync(join(stage, "device.json"), bytes, { flag: "wx", mode: 0o600 });
    writeFileSync(join(stage, "device.sig"), sign(null, bytes, key), { flag: "wx", mode: 0o600 });
    if (round.schemaVersion === "m3.device.round.v1") readReleaseDeviceReceipt(locks[0]!, round, publicKey);
    else readDeviceReceipt(locks[0]!, round, publicKey);
    await fence();
    if (existsSync(final)) throw Error("设备回执不可覆盖");
    renameSync(stage, final);
    return sha256(bytes);
  } finally {
    for (const lock of locks.reverse()) rmSync(lock, { recursive: true, force: true });
    rmSync(scratch, { recursive: true, force: true });
  }
}
