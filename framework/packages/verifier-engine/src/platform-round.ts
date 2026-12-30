import { referenceTarget } from "@client-agent-os/core-types";
import { lstatSync } from "node:fs";
import { join } from "node:path";
import {
  PlatformReceiptSchema, PlatformRoundSchema, VerificationProfileSchema,
  type DeliveryManifest, type PlatformRound, type PlatformReceipt, type VerificationProfile,
} from "@client-agent-os/core-types";
import { digest, sha256, unique, verifyManifest } from "./manifest.js";
import { nativeKeyId, verifyNativeManifest } from "./native-receipt.js";
import { extension } from "./artifact.js";
import {
  evidenceDirectory, inspectPlatformBuild, readEvidenceFile, readMethods,
  verifyEvidenceSignature, type PlatformEvidence,
} from "./verification.js";

type RoundInput = Pick<PlatformRound, "attemptId" | "previousAttemptId" | "issuedAt"> & {
  publicKey: string; codeKey?: string; profile?: VerificationProfile;
};

// Both manifest families issue the same build tasks. A signed historical manifest is never rewritten.
export function freezePlatformRound(raw: DeliveryManifest, input: RoundInput): PlatformRound {
  const { attemptId, previousAttemptId, issuedAt } = input;
  const keyId = nativeKeyId(input.publicKey);
  const m = raw.schemaVersion === "m2.rn.v1" ? verifyNativeManifest(raw, input.codeKey!) : verifyManifest(raw);
  const rn = m.schemaVersion === "m2.rn.v1" ? m : undefined;
  const ticket = rn?.receipt.proof.ticket;
  if (rn && ticket && (keyId === ticket.keyId || attemptId === ticket.attemptId || Date.parse(issuedAt) < Date.parse(rn.approval.at)))
    throw Error("代码与端侧验证必须使用独立的密钥和轮次，且先完成代码批准");
  if (attemptId === previousAttemptId) throw Error("验收轮次不可重用");
  const profile = rn && VerificationProfileSchema.parse(input.profile);
  if (ticket && profile?.module !== ticket.subject.module) throw Error("缺少本模块的端侧验收配置");
  const platforms = m.schemaVersion === "m0.1" ? m.platforms : m.receipt.proof.ticket.subject.platforms;
  const targets = m.schemaVersion === "m0.1" ? m.plan.targets : profile!.targets;
  unique(targets.map(t => t.platform), "构建目标");
  if (targets.length !== platforms.length) throw Error("目标端数量与候选不一致");
  const tasks = platforms.map(platform => {
    const target = targets.find(t => t.platform === platform);
    if (!target || target.smokeMethod === target.integrationMethod) throw Error(platform + " 缺少独立的安装启动契约");
    const buildTaskId = "build-" + digest([m.manifestHash, attemptId, target]);
    const embedded = rn && platform !== "harmonyos" ? rn.receipt.proof[platform] : undefined;
    return { ...target, buildTaskId, ...(embedded && { embedded: { sha256: embedded.sha256, size: embedded.size } }) };
  });
  return PlatformRoundSchema.parse({
    schemaVersion: "m2.platform.round.v1", purpose: "qa", manifestVersion: m.schemaVersion,
    reqId: m.reqId, revision: m.revision, candidateId: m.candidateId, manifestHash: m.manifestHash,
    sourceHash: m.sourceHash, treeHash: m.treeHash,
    baseRevision: m.schemaVersion === "m0.1" ? m.baseRevision : m.receipt.proof.ticket.subject.head,
    ...(rn && { codeReceiptHash: rn.receiptHash }), keyId, issuedAt, attemptId, previousAttemptId, tasks,
  });
}

type Task = PlatformRound["tasks"][number];
type Report = PlatformReceipt["reports"][number];
export type PlatformObservation = PlatformEvidence & { packageVerified: boolean };
export interface PlatformReview {
  attemptId: string;
  origin: "signed-ci";
  receipt: PlatformReceipt;
  receiptHash: string;
  platforms: PlatformObservation[];
}

export function pendingPlatform(task: Task, reason: string): PlatformObservation {
  return { platform: task.platform, tests: [], visuals: [], blockers: [reason, "缺少真机安装与启动冒烟"],
    packageVerified: false, smokePassed: false, integrationPassed: false, visualPassed: false, qaReady: false, failed: false };
}

function observe(dir: string, task: Task, report: Report | undefined, issued: number, finished: number) {
  if (!report) return pendingPlatform(task, "缺少本端构建报告与安装包");
  const built = Date.parse(report.builtAt);
  if (report.buildTaskId !== task.buildTaskId) throw Error("构建任务与平台或轮次错绑");
  if (built < issued || built > finished) throw Error("构建时间早于本轮申请或晚于签发时间");
  const build = inspectPlatformBuild(dir, task.platform, task, report, task.embedded);
  const { blockers } = build;
  const packageVerified = !blockers.length;
  const smoke = report.smoke;
  let smokePassed = false, failed = false;
  if (!smoke) blockers.push("缺少真机安装与启动冒烟");
  else if (smoke.target !== "device" || smoke.appId !== report.appId || smoke.buildId !== report.buildId ||
      smoke.artifactSha256 !== report.artifactSha256 || smoke.loadedBundleSha256 !== task.embedded?.sha256 ||
      Date.parse(smoke.executedAt) < built || Date.parse(smoke.executedAt) > finished) {
    blockers.push("设备、安装包、实际加载的代码或冒烟时间错绑");
  } else {
    try {
      const methods = readMethods(dir, smoke.junit);
      failed = methods.some(m => m.status === "failed" || m.status === "error");
      smokePassed = !failed && methods.some(m => m.method === task.smokeMethod && m.status === "passed");
      if (!smokePassed) blockers.push(failed ? "冒烟报告存在失败或执行错误" : "缺少通过的指定冒烟方法");
    } catch { blockers.push("冒烟原始报告缺失、摘要不符或格式无效"); }
  }
  return {
    platform: task.platform, tests: [], visuals: [], integrationPassed: false, visualPassed: false,
    ...build, packageVerified, smokePassed, failed, qaReady: packageVerified && smokePassed,
    artifactSha256: report.artifactSha256, buildId: report.buildId, channel: report.channel,
  };
}

// The caller supplies the frozen server-side round. A report cannot define its own trust roots or tasks.
export function readPlatformReceipt(root: string, raw: PlatformRound, publicKey: string): PlatformReview {
  const round = PlatformRoundSchema.parse(raw);
  let dir: string;
  try { dir = evidenceDirectory(root, round.candidateId, round.attemptId); }
  catch { throw Error("本轮尚无独立 CI 回执，或验收目录不可用"); }
  const bytes = readEvidenceFile(dir, "platform.json", undefined, 1024 * 1024);
  if (nativeKeyId(publicKey) !== round.keyId ||
      verifyEvidenceSignature(dir, "platform.sig", bytes, publicKey) !== round.keyId) throw Error("端侧签名密钥已变更");
  const receipt = PlatformReceiptSchema.parse(JSON.parse(bytes.toString("utf8")));
  for (const field of ["reqId", "revision", "candidateId", "manifestHash", "sourceHash", "treeHash", "attemptId"] as const)
    if (receipt[field] !== round[field]) throw Error("端侧回执与当前候选或轮次不一致 · " + field);
  if (receipt.roundHash !== digest(round)) throw Error("签名回执与冻结的构建计划不一致");
  const issued = Date.parse(round.issuedAt), finished = Date.parse(receipt.executedAt);
  if (finished < issued || finished > Date.now()) throw Error("端侧回执签发时间无效");
  const reports = receipt.reports;
  // For Reference, only the independent device authority may attest runtime outcomes.
  if ((receipt.runner === "reference-local-build-v1" || round.tasks.some(t => t.appId === referenceTarget.appId)) &&
      reports.some(r => r.smoke)) throw Error("Reference 构建回执不能代签设备冒烟");
  unique(reports.map(r => r.platform), "平台报告");
  unique(reports.map(r => r.buildTaskId), "构建任务");
  unique(reports.map(r => r.artifactSha256), "跨端安装包");
  unique(reports.flatMap(r => r.smoke?.junit ?? []), "跨端冒烟报告");
  if (reports.some(r => !round.tasks.some(t => t.platform === r.platform))) throw Error("包含候选范围外的平台");
  return { attemptId: round.attemptId, origin: "signed-ci", receipt, receiptHash: sha256(bytes),
    platforms: round.tasks.map(task => observe(dir, task, reports.find(r => r.platform === task.platform), issued, finished)) };
}

// Reopening a verified candidate must be safe after restart. Dashboard polling should not repeatedly
// unpack every APK and IPA. Only reuse a successful comparison with the immutable history entry while
// every input retains the same local file identity. New reviews and downloads always read the bytes.
export class PlatformHistoryVerifier {
  private checked = new Map<string, string>();

  verify(root: string, round: PlatformRound, key: string, expected: PlatformReview) {
    const dir = evidenceDirectory(root, round.candidateId, round.attemptId);
    const names = ["platform.json", "platform.sig", ...expected.receipt.reports.flatMap(r =>
      [r.platform + "." + extension[r.platform], ...(r.smoke?.junit ?? []).map(h => h + ".xml")])];
    const tag = digest([dir, round, key, expected]);
    const stamp = () => digest(names.map(name => {
      const stat = lstatSync(join(dir, name), { bigint: true, throwIfNoEntry: false });
      if (!stat) return null;
      if (!stat.isFile()) throw Error("验收文件类型已变化");
      return [stat.dev, stat.ino, stat.size, stat.mtimeNs, stat.ctimeNs].map(String);
    }));
    const before = stamp();
    if (this.checked.get(tag) === before) return;
    if (digest(readPlatformReceipt(root, round, key)) !== digest(expected) || before !== stamp())
      throw Error("端侧原始证据与验收历史不一致");
    if (this.checked.size >= 64) this.checked.clear();
    this.checked.set(tag, before);
  }
}
