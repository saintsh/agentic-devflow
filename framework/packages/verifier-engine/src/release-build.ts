import { join } from "node:path";
import { lstatSync } from "node:fs";
import {
  ReleaseBuildReceiptSchema,
  ReleaseBuildRoundSchema,
  type ReleaseBuildRound,
  type ReleaseBuildReceipt,
  type PlatformReceipt,
} from "@client-agent-os/core-types";
import { digest, sha256 } from "./manifest.js";
import { evidenceDirectory, readEvidenceFile, verifyEvidenceSignature, inspectPlatformBuild } from "./verification.js";
import { inspectApk, inspectIpa } from "./reference-signing.js";
import { nativeKeyId } from "./native-receipt.js";

export function releaseSubject(round: ReleaseBuildRound | ReleaseBuildReceipt) {
  const {
    releaseId,
    version,
    integrationHash,
    ticketHash,
    head,
    treeHash,
    fingerprint,
    members,
    appVersion,
    buildId,
    attemptId,
  } = round;
  return {
    releaseId,
    version,
    integrationHash,
    ticketHash,
    head,
    treeHash,
    fingerprint,
    members,
    appVersion,
    buildId,
    attemptId,
  };
}

const filename = (p: "android" | "ios") => (p === "android" ? "android.apk" : "ios.ipa");

export function buildReleaseReceipt(
  round: ReleaseBuildRound,
  reports: PlatformReceipt["reports"],
  version: string,
  stage: string
) {
  if (version !== round.appVersion) throw Error("工作树产品版本不匹配");
  return ReleaseBuildReceiptSchema.parse({
    ...releaseSubject(round),
    schemaVersion: "m3.build.receipt.v1",
    runner: "reference-local-build-v1",
    roundHash: digest(round),
    executedAt: new Date().toISOString(),
    reports: reports.map((r, i) => {
      const task = round.tasks[i]!;
      return { ...r, embedded: task.embedded, size: lstatSync(join(stage, filename(task.platform))).size };
    }),
  });
}

export function checkReleaseReports(round: ReleaseBuildRound, receipt: ReleaseBuildReceipt) {
  const end = Date.parse(receipt.executedAt),
    start = Date.parse(round.issuedAt);
  if (
    receipt.roundHash !== digest(round) ||
    digest(releaseSubject(round)) !== digest(releaseSubject(receipt)) ||
    end > Date.now() ||
    start > end ||
    !round.members.length ||
    new Set(round.members.map((m) => m.reqId)).size !== round.members.length ||
    round.tasks.map((t) => t.platform).join() !== "android,ios" ||
    new Set(round.tasks.map((t) => t.buildTaskId)).size !== 2 ||
    new Set(receipt.reports.map((r) => r.artifactSha256)).size !== 2
  )
    throw Error("构建回执与封版成员、源码树或轮次不一致");
  for (const [i, task] of round.tasks.entries()) {
    const report = receipt.reports[i]!;
    const time = Date.parse(report.builtAt);
    if (
      report.platform !== task.platform ||
      report.buildTaskId !== task.buildTaskId ||
      report.buildId !== round.buildId ||
      report.appId !== task.appId ||
      report.signingIdentity !== task.signingIdentity ||
      report.channel !== task.channel ||
      digest(report.embedded) !== digest(task.embedded) ||
      time < start ||
      time > end
    )
      throw Error("平台构建目标、内置包或时间不符");
  }
}

// On explicit verification, check the actual binaries, not just the CI report. Never accept device evidence here.
export function readReleaseBuild(root: string, raw: ReleaseBuildRound, key: string) {
  const round = ReleaseBuildRoundSchema.parse(raw);
  const dir = evidenceDirectory(root, round.releaseId, round.attemptId);
  const bytes = readEvidenceFile(dir, "platform.json", undefined, 1024 * 1024);
  if (nativeKeyId(key) !== round.keyId || verifyEvidenceSignature(dir, "platform.sig", bytes, key) !== round.keyId)
    throw Error("版本 CI 签名不匹配");
  const receipt = ReleaseBuildReceiptSchema.parse(JSON.parse(bytes.toString()));
  checkReleaseReports(round, receipt);
  for (const [i, task] of round.tasks.entries()) {
    const p = task.platform,
      report = receipt.reports[i]!;
    const check = inspectPlatformBuild(dir, p, task, report, task.embedded);
    if (check.blockers.length || check.size !== report.size)
      throw Error(p + " 安装包或内置代码不匹配 " + check.blockers.join(" · "));
    const info = (p === "android" ? inspectApk : inspectIpa)(join(dir, filename(p)));
    if (
      info.version !== round.appVersion ||
      info.buildId !== round.buildId ||
      info.signingIdentity !== task.signingIdentity ||
      info.channel !== task.channel ||
      info.appId !== task.appId
    )
      throw Error(p + " 原生签名或产品版本与签名清单不匹配");
  }
  return { receipt, receiptHash: sha256(bytes) };
}

export type ReleaseBuildReview = ReturnType<typeof readReleaseBuild>;
// Dashboard reads may reuse a successful full review until any file changes.
export class ReleaseBuildHistory {
  private stamps = new Map<string, string>();
  verify(root: string, round: ReleaseBuildRound, key: string, record: ReleaseBuildReview) {
    const dir = evidenceDirectory(root, round.releaseId, round.attemptId);
    const stamp = () =>
      digest(
        ["platform.json", "platform.sig", "android.apk", "ios.ipa"].map((f) => {
          const s = lstatSync(join(dir, f), { bigint: true });
          if (!s.isFile()) throw Error("版本归档文件异常");
          return [s.dev, s.ino, s.size, s.mtimeNs, s.ctimeNs].map(String);
        })
      );
    const id = digest([dir, round, key, record]),
      before = stamp();
    if (this.stamps.get(id) === before) return;
    if (digest(readReleaseBuild(root, round, key)) !== digest(record) || stamp() !== before)
      throw Error("版本安装包已变化");
    if (this.stamps.size >= 32) this.stamps.clear();
    this.stamps.set(id, before);
  }
}
