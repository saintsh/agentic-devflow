import {
  ReleaseDeviceRoundSchema,
  ReleaseDeviceReceiptSchema,
  DeviceTrustSchema,
  type ReleaseDeviceRound,
  type DeviceTrust,
  type ReleaseBuildRound,
  type ReleaseDeviceSelection,
} from "@client-agent-os/core-types";
import { digest, sha256 } from "./manifest.js";
import { nativeKeyId } from "./native-receipt.js";
import { freezeDeviceTasks, verifyDeviceObservations } from "./device-round.js";
import { checkReleaseReports, type ReleaseBuildReview } from "./release-build.js";
import { evidenceDirectory, readEvidenceFile, verifyEvidenceSignature } from "./verification.js";

type Identity = Pick<ReleaseDeviceRound, "issuedAt" | "deviceAttemptId" | "previousDeviceAttemptId" | "activation">;
export function freezeReleaseDeviceRound(
  root: string,
  build: ReleaseBuildRound,
  review: ReleaseBuildReview,
  identity: Identity,
  codeKeys: string[],
  trust?: DeviceTrust
) {
  const { activation, deviceAttemptId, issuedAt, previousDeviceAttemptId } = identity;
  const { releaseId, attemptId, integrationHash } = build;
  const { receipt, receiptHash: buildReceiptHash } = review;
  checkReleaseReports(build, receipt);
  if (
    previousDeviceAttemptId === deviceAttemptId ||
    Date.parse(issuedAt) < Date.parse(receipt.executedAt) ||
    Date.parse(issuedAt) > Date.now()
  )
    throw Error("版本验收轮次或时间不符");
  const registered = trust && DeviceTrustSchema.parse(trust);
  const execution: ReleaseDeviceRound["execution"] = registered
    ? { mode: "physical", keyId: nativeKeyId(registered.publicKey), targets: registered.targets }
    : { mode: "preflight" };
  if (execution.mode === "physical" && [build.keyId, ...codeKeys.map((k) => nativeKeyId(k))].includes(execution.keyId))
    throw Error("设备签名与构建、集成和单需求签名必须独立");
  const buildRoundHash = digest(build);
  const tasks = freezeDeviceTasks(
    root,
    releaseId,
    attemptId,
    build.tasks,
    receipt.reports,
    deviceAttemptId,
    buildRoundHash,
    buildReceiptHash,
    execution
  );
  return ReleaseDeviceRoundSchema.parse({
    schemaVersion: "m3.device.round.v1",
    releaseId,
    activation,
    integrationHash,
    memberHash: digest(build.members),
    attemptId,
    buildRoundHash,
    buildReceiptHash,
    deviceAttemptId,
    previousDeviceAttemptId,
    issuedAt,
    execution,
    tasks,
  });
}

export function releaseDeviceSelection(r: ReleaseDeviceRound): ReleaseDeviceSelection {
  const { attemptId, activation, integrationHash, buildReceiptHash, deviceAttemptId } = r;
  return { attemptId, activation, integrationHash, buildReceiptHash, deviceAttemptId };
}
export function runtimeSubject(r: ReleaseDeviceRound) {
  const { releaseId, memberHash, buildRoundHash } = r;
  return { ...releaseDeviceSelection(r), releaseId, memberHash, buildRoundHash };
}

export function readReleaseDeviceReceipt(root: string, raw: ReleaseDeviceRound, key: string) {
  const round = ReleaseDeviceRoundSchema.parse(raw);
  if (round.execution.mode !== "physical" || round.execution.keyId !== nativeKeyId(key))
    throw Error("版本预检不接受运行回执或设备公钥错误");
  const dir = evidenceDirectory(root, round.releaseId, round.deviceAttemptId);
  const bytes = readEvidenceFile(dir, "device.json", undefined, 65536);
  if (verifyEvidenceSignature(dir, "device.sig", bytes, key) !== round.execution.keyId)
    throw Error("版本设备签名不匹配");
  const receipt = ReleaseDeviceReceiptSchema.parse(JSON.parse(bytes.toString()));
  const expected = runtimeSubject(round);
  for (const field of Object.keys(expected) as (keyof typeof expected)[])
    if (receipt[field] !== expected[field]) throw Error("版本设备证据错绑 " + field);
  const platforms = verifyDeviceObservations(dir, round, receipt);
  return { receipt, receiptHash: sha256(bytes), platforms };
}
export type ReleaseDeviceReview = ReturnType<typeof readReleaseDeviceReceipt>;
