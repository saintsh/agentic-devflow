import { referenceTarget } from "@client-agent-os/core-types";
import { unzipSync } from "fflate";
import {
  DeviceObservationSchema,
  DeviceReceiptSchema,
  DeviceRoundSchema,
  DeviceTrustSchema,
  type DeviceObservation,
  type DeviceReceipt,
  type DeviceRound,
  type DeviceTask,
  type DeviceTrust,
  type PlatformRound,
  type ReleaseDeviceRound,
  type ReleaseDeviceReceipt,
  type PlatformReceipt,
} from "@client-agent-os/core-types";
import { digest, sha256, unique } from "./manifest.js";
import { nativeKeyId } from "./native-receipt.js";
import type { PlatformReview } from "./platform-round.js";
import { evidenceDirectory, readEvidenceFile, verifyEvidenceSignature } from "./verification.js";
import { parseJUnit } from "./test-evidence.js";

// Installing the IPA extracts its app. Pin both the signed executable and its resource
// envelope. Only cache by the verified archive hash after platform evidence validation.
type InstalledApp = { installedSha256: string; executableSha256: string };
const resources = new Map<string, InstalledApp>();
function iosIdentity(root: string, subjectId: string, attemptId: string, ipaHash: string) {
  const cached = resources.get(ipaHash);
  if (cached) return cached;
  const dir = evidenceDirectory(root, subjectId, attemptId);
  const ipa = readEvidenceFile(dir, "ios.ipa", ipaHash, 512 * 1024 * 1024);
  const seal = "Payload/" + referenceTarget.iosProduct + ".app/_CodeSignature/CodeResources",
    binary = "Payload/" + referenceTarget.iosProduct + ".app/" + referenceTarget.iosProduct;
  const found = new Set<string>();
  const files = unzipSync(ipa, {
    filter: (entry) => {
      if (entry.name !== seal && entry.name !== binary) return false;
      const limit = entry.name === seal ? 16 : 128;
      if (found.has(entry.name) || !entry.originalSize || entry.originalSize > limit * 1024 * 1024)
        throw Error("IPA 主应用文件异常");
      found.add(entry.name);
      return true;
    },
  });
  if (!files[seal] || !files[binary]) throw Error("缺少 Reference 主程序或资源签名");
  const value = {
    installedSha256: sha256(Buffer.from(files[seal])),
    executableSha256: sha256(Buffer.from(files[binary])),
  };
  if (resources.size >= 64) resources.clear();
  resources.set(ipaHash, value);
  return value;
}

type Child = Pick<DeviceRound, "deviceAttemptId" | "issuedAt" | "previousDeviceAttemptId">;
export function freezeDeviceRound(
  root: string,
  parent: PlatformRound,
  review: PlatformReview,
  codeKey: string,
  child: Child,
  trust?: DeviceTrust
) {
  const { attemptId, reqId, revision, candidateId, manifestHash } = parent;
  const buildRoundHash = digest(parent),
    buildReceiptHash = review.receiptHash;
  if (
    parent.manifestVersion !== "m2.rn.v1" ||
    review.receipt.roundHash !== buildRoundHash ||
    review.attemptId !== attemptId ||
    review.receipt.runner !== "reference-local-build-v1" ||
    parent.tasks
      .map((t) => t.platform)
      .sort()
      .join() !== "android,ios" ||
    review.receipt.reports.some((r) => r.smoke) ||
    [attemptId, child.previousDeviceAttemptId].includes(child.deviceAttemptId) ||
    Date.parse(child.issuedAt) < Date.parse(review.receipt.executedAt) ||
    Date.parse(child.issuedAt) > Date.now()
  )
    throw Error("请先完成同一候选的 Reference 双端独立构建验收");
  const registered = trust && DeviceTrustSchema.parse(trust);
  const execution: DeviceRound["execution"] = registered
    ? { mode: "physical", keyId: nativeKeyId(registered.publicKey), targets: registered.targets }
    : { mode: "preflight" };
  if (execution.mode === "physical" && [nativeKeyId(codeKey), parent.keyId].includes(execution.keyId))
    throw Error("设备签名必须与代码和构建密钥独立");
  if (
    !review.receipt.reports.every((b) =>
      review.platforms.some(
        (p) => p.platform === b.platform && p.packageVerified && p.artifactSha256 === b.artifactSha256
      )
    )
  )
    throw Error("缺少已核验的双端安装包");
  const tasks = freezeDeviceTasks(
    root,
    candidateId,
    attemptId,
    parent.tasks,
    review.receipt.reports,
    child.deviceAttemptId,
    buildRoundHash,
    buildReceiptHash,
    execution
  );
  return DeviceRoundSchema.parse({
    schemaVersion: "m2.device.round.v1",
    reqId,
    revision,
    candidateId,
    manifestHash,
    attemptId,
    buildRoundHash,
    buildReceiptHash,
    deviceAttemptId: child.deviceAttemptId,
    previousDeviceAttemptId: child.previousDeviceAttemptId,
    issuedAt: child.issuedAt,
    execution,
    tasks,
  });
}

// Both release and requirement tasks are derived from previously verified package pairs.
export function freezeDeviceTasks(
  root: string,
  subjectId: string,
  attemptId: string,
  tasks: PlatformRound["tasks"],
  reports: PlatformReceipt["reports"],
  deviceAttemptId: string,
  buildRoundHash: string,
  buildReceiptHash: string,
  execution: DeviceRound["execution"]
) {
  return tasks.map((t) => {
    const b = reports.find((r) => r.platform === t.platform);
    if (
      !b ||
      !t.embedded ||
      t.smokeMethod !== "ReferenceSmoke#installAndLaunch" ||
      b.target !== "device" ||
      b.buildTaskId !== t.buildTaskId ||
      b.appId !== referenceTarget.appId ||
      b.appId !== t.appId ||
      b.channel !== t.channel ||
      b.signingIdentity !== t.signingIdentity
    )
      throw Error("缺少已核验的双端安装包");
    const installed =
      t.platform === "android"
        ? { installedSha256: b.artifactSha256 }
        : iosIdentity(root, subjectId, attemptId, b.artifactSha256);
    const input = {
      platform: t.platform,
      buildTaskId: t.buildTaskId,
      appId: t.appId,
      buildId: b.buildId,
      signingIdentity: t.signingIdentity,
      channel: t.channel,
      artifactSha256: b.artifactSha256,
      ...installed,
      embeddedSha256: t.embedded.sha256,
      smokeMethod: t.smokeMethod,
    };
    return {
      ...input,
      taskId: "smoke-" + digest([deviceAttemptId, buildRoundHash, buildReceiptHash, execution, input]),
    };
  });
}
export function runtimeMatches(task: DeviceTask, o: DeviceObservation) {
  return (
    o.outcome === "observed" &&
    o.foreground &&
    o.launchPid === o.finalPid &&
    o.source === (task.platform === "android" ? "android-hermes-file" : "ios-rcthost-file") &&
    o.appId === task.appId &&
    o.buildId === task.buildId &&
    o.installedSha256 === task.installedSha256 &&
    o.executableSha256 === task.executableSha256 &&
    (task.platform === "android" || !!task.executableSha256) &&
    o.loadedBundleSha256 === task.embeddedSha256
  );
}

export interface DeviceReview {
  attemptId: string;
  receipt: DeviceReceipt;
  receiptHash: string;
  platforms: {
    platform: DeviceTask["platform"];
    observation: DeviceObservation;
    junit?: string;
    smokePassed: boolean;
    failed: boolean;
    blockers: string[];
  }[];
}

const steps = { target: "设备身份", install: "安装和包身份", launch: "冷启动", runtime: "前台进程与 RN 运行身份" };
export function readDeviceReceipt(root: string, raw: DeviceRound, key: string): DeviceReview {
  const round = DeviceRoundSchema.parse(raw);
  const { execution, deviceAttemptId } = round;
  if (execution.mode !== "physical" || execution.keyId !== nativeKeyId(key))
    throw Error("仅预检轮次或设备签名公钥不匹配");
  const dir = evidenceDirectory(root, round.candidateId, deviceAttemptId);
  const bytes = readEvidenceFile(dir, "device.json", undefined, 65536);
  if (verifyEvidenceSignature(dir, "device.sig", bytes, key) !== execution.keyId) throw Error("设备签名无效");
  const receipt = DeviceReceiptSchema.parse(JSON.parse(bytes.toString()));
  for (const name of [
    "deviceAttemptId",
    "attemptId",
    "reqId",
    "revision",
    "candidateId",
    "manifestHash",
    "buildRoundHash",
    "buildReceiptHash",
  ] as const)
    if (receipt[name] !== round[name]) throw Error("设备证据错绑 " + name);
  const platforms = verifyDeviceObservations(dir, round, receipt);
  return { attemptId: deviceAttemptId, receipt, receiptHash: sha256(bytes), platforms };
}

export function verifyDeviceObservations(
  dir: string,
  round: DeviceRound | ReleaseDeviceRound,
  receipt: DeviceReceipt | ReleaseDeviceReceipt
) {
  const { execution, deviceAttemptId } = round;
  if (execution.mode !== "physical") throw Error("预检轮次不接受运行观测");
  const hash = digest(round);
  const issued = Date.parse(round.issuedAt),
    finished = Date.parse(receipt.executedAt);
  if (receipt.roundHash !== hash || finished < issued || finished > Date.now())
    throw Error("设备回执与本轮计划或时间不符");
  unique(
    receipt.reports.map((r) => r.platform),
    "设备平台"
  );
  unique(
    receipt.reports.map((r) => r.observation),
    "运行观测"
  );
  unique(
    receipt.reports.flatMap((r) => (r.junit ? [r.junit] : [])),
    "冒烟报告"
  );
  const platforms = round.tasks.map((task) => {
    const { platform } = task;
    const r = receipt.reports.find((p) => p.platform === platform);
    if (!r || r.taskId !== task.taskId || r.artifactSha256 !== task.artifactSha256) throw Error("安装包或设备任务错绑");
    const o = DeviceObservationSchema.parse(
      JSON.parse(readEvidenceFile(dir, platform + ".json", r.observation, 65536).toString())
    );
    if (
      o.roundHash !== hash ||
      o.taskId !== task.taskId ||
      o.deviceAttemptId !== deviceAttemptId ||
      o.platform !== platform ||
      o.deviceHash !== execution.targets[platform]
    )
      throw Error("运行观测与设备或轮次不匹配");
    const times = [
      issued,
      Date.parse(o.startedAt),
      ...(o.outcome === "observed"
        ? [Date.parse(o.installedAt), Date.parse(o.launchedAt), Date.parse(o.observedAt)]
        : []),
      Date.parse(o.endedAt),
      finished,
    ];
    if (times.some((t, i) => i > 0 && t < times[i - 1]!)) throw Error("安装、启动与观测时序错误");
    if (o.outcome === "blocked") {
      if (r.junit) throw Error("缺少运行观测时不能声明测试结果");
      return { platform, observation: o, smokePassed: false, failed: false, blockers: [steps[o.step] + "证据不足"] };
    }
    if (!r.junit) throw Error("缺少冒烟原始报告");
    const xml = readEvidenceFile(dir, platform + ".xml", r.junit, 65536);
    if (!xml.toString().startsWith('<testsuite name="' + task.taskId + '" id="' + r.observation + '">'))
      throw Error("冒烟报告未绑定本次运行观测");
    const methods = parseJUnit(xml);
    if (methods.length !== 1 || methods[0]!.method !== task.smokeMethod) throw Error("指定冒烟方法缺失或不唯一");
    const match = runtimeMatches(task, o);
    const smokePassed = match && methods[0]!.status === "passed";
    const failed = !match || ["failed", "error"].includes(methods[0]!.status);
    return {
      platform,
      observation: o,
      junit: r.junit,
      smokePassed,
      failed,
      blockers: smokePassed ? [] : [!match ? "已安装应用、前台进程或加载的 RN 字节不匹配" : "设备冒烟没有通过"],
    };
  });
  return platforms;
}
