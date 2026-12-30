import type { compareRuns } from "./verification-review.js";
import type { DeviceRound, EvidenceCard, PlatformRound, PlatformTarget, VerificationPlan } from "@client-agent-os/core-types";
import { evaluatePlatform, freezeManifest, kindLabel, pendingPlatform, type Execution, type PlatformEvidence,
  type DeviceReview, type PlatformReview, type VerificationResult } from "@client-agent-os/verifier-engine";
import type { RequirementRecord, ReleaseReadinessSummary, PreviewBuildArtifact } from "./requirement-lifecycle.js";

export type VerificationState = "NOT_RUN" | "SIMULATED" | "RUNNING" | "BLOCKED" | "FAILED" | "PASSED";

export interface PlatformCheck extends Partial<PlatformEvidence> {
  platform: PlatformTarget;
  status: VerificationState;
  detail: string;
  visualPassed?: boolean;
  packageVerified?: boolean;
  build?: PreviewBuildArtifact;
}

export interface DeliveryCandidate {
  id: string;
  revision: number;
  runId: string;
  requestedBy?: string;
  parentId?: string;
  baseRevision?: string;
  sourceHash: string;
  manifestHash?: string;
  treeHash?: string;
  legacy?: boolean;
  attemptId?: string;
  origin?: VerificationResult["origin"] | "signed-rn";
  native?: { receiptHash: string; draft: string; jobId: string; reviewer: string };
  /** The independent platform attempt never replaces the approved code attempt. */
  platformReview?: { round: PlatformRound; receiptHash?: string; runner?: string; problem?: string;
    device?: { round: DeviceRound; receiptHash?: string; problem?: string; evidence?: DeviceReview["platforms"] } };
  runner?: string;
  codeCheckFailed?: boolean;
  comparison?: ReturnType<typeof compareRuns>;
  /** Review aid for this diagnostic attempt only. Never used as the frozen plan or to pass a gate. */
  regression?: {
    attemptId: string;
    complete: boolean;
    cases: Array<{
      caseId: string;
      matched: boolean;
      methods: Array<{ expected: string; execution?: Execution; reason?: string }>;
    }>;
  };
  reviewedAttempt?: string;
  simulated: boolean;
  createdAt: string;
  needsReview: boolean;
  reviewedAt?: string;
  checks: PlatformCheck[];
}

export class DeliveryError extends Error {
  constructor(message: string, readonly status = 409) { super(message); }
}

export function resultState(card: EvidenceCard): VerificationState {
  if (card.decision === "ESCALATED_L2" || !card.antiHackVerdict.passed ||
      card.visualCritique?.passed === false ||
      (card.workflowKind === "bug_to_verified_pr" && card.reproTransition !== "RED_TO_GREEN")) return "FAILED";
  if (card.simulated || card.driverUsed === "mock") return "SIMULATED";
  if (card.workflowKind === "spec_to_kmp_feature" && !card.acceptanceContract) return "BLOCKED";
  if (card.workflowKind !== "bug_to_verified_pr" && !card.visualCritique?.passed) return "BLOCKED";
  if (card.simulated !== false || !card.tier0Verification?.executed || !card.candidatePatch?.trim() || !card.baseRevision ||
      !card.treeHash || !card.unifiedDiff?.trim() || !card.changedFiles.length) return "BLOCKED";
  if (!card.tier0Verification.passed) return "FAILED";
  if (card.workflowKind === "bug_to_verified_pr" && !card.regressionTests?.length) return "BLOCKED";
  return "PASSED";
}

export function newCandidate(rec: RequirementRecord, card: EvidenceCard): DeliveryCandidate {
  const parent = rec.candidate;
  const simulated = resultState(card) === "SIMULATED";
  const id = `${rec.reqId}-v${rec.revision}-rc${++rec.sequence}`;
  rec.testCases = rec.testCases.map(t => ({ ...t, status: "pending", lastRunMs: undefined }));
  for (const task of rec.techDesign!.subtasks) {
    task.status = task.target === "commonMain" && !simulated ? "done" : "pending";
  }
  // No sign-off survives a change of source without a new verification on this exact candidate.
  for (const t of [...rec.uiIssues, ...rec.qaBugs]) t.acceptedOn = t.acceptedAttempt = t.signedBy = undefined;
  for (const bug of rec.qaBugs) bug.retest = undefined;
  for (const issue of rec.uiIssues) if (issue.status === "accepted") issue.status = "ready_for_designer";
  for (const bug of rec.qaBugs) if (bug.status === "closed") bug.status = "ready_for_qa";
  return {
    id, revision: rec.revision, runId: card.runId, parentId: parent?.id,
    baseRevision: card.baseRevision, treeHash: card.treeHash, sourceHash: "", simulated, createdAt: card.createdAt,
    needsReview: card.decision === "READY_FOR_RND_REVIEW" || !!parent?.needsReview ||
      /^--- a\/.*(?:[Tt]est|[Ss]pec)/m.test(card.candidatePatch ?? ""),
    checks: rec.platforms.map(platform => ({
      platform, status: simulated ? "SIMULATED" : "NOT_RUN",
      detail: simulated ? "演示流程，未生成安装包" : "等待独立构建和验收报告",
    })),
  };
}

const formats = { android: "APK", ios: "IPA", harmonyos: "HAP" } as const;

function preview(r: RequirementRecord, p: PlatformEvidence, attemptId: string, createdAt: string): PreviewBuildArtifact {
  return { buildId: p.buildId!, version: r.candidate!.id, platform: p.platform, format: formats[p.platform],
    reqId: r.reqId, reqTitle: r.title, sizeMb: Number((p.size! / 1048576).toFixed(2)),
    sha256: p.artifactSha256!, createdAt, channel: p.channel!, attemptId };
}

// Installation readiness is independent of functional QA and visual acceptance.
export function applyPlatformRound(r: RequirementRecord, round: PlatformRound, review?: PlatformReview, problem?: string) {
  const rc = r.candidate!;
  rc.platformReview = { round, receiptHash: review?.receiptHash, runner: review?.receipt.runner, problem };
  rc.checks = round.tasks.map(task => {
    const p = review?.platforms.find(item => item.platform === task.platform) ??
      pendingPlatform(task, problem ?? "等待本端独立构建回执与安装包");
    const build = review && p.qaReady ? preview(r, p, round.attemptId, review.receipt.executedAt) : undefined;
    return { ...p, build, status: p.failed ? "FAILED" : "BLOCKED",
      detail: p.blockers[0] ?? "安装与启动冒烟通过，待业务和视觉验收" };
  });
  r.detail = problem ?? (readiness(r).readyForQa ? "各端安装与启动证据齐全，可提测" :
    review ? "已验签，端侧证据不完整，暂不可提测" : "已登记端侧验收轮次，待独立构建与设备冒烟");
}

// A child attempt can grant access to its parent's packages. Never rewrite the build receipt.
export function applyDeviceRound(r: RequirementRecord, round: DeviceRound, review?: DeviceReview, problem?: string) {
  const rc = r.candidate!;
  const preflight = round.execution.mode === "preflight";
  rc.platformReview!.device = { round, receiptHash: review?.receiptHash, evidence: review?.platforms, problem };
  rc.checks = rc.checks.map(c => {
    const observed = review?.platforms.find(p => p.platform === c.platform);
    const smokePassed = observed?.smokePassed === true;
    const qaReady = c.packageVerified === true && smokePassed;
    const blockers = observed?.blockers ?? [problem ?? (preflight ?
      "仅预检，缺少真机安装、启动与 RN 加载证据" : "等待指定真机运行回执")];
    const build = qaReady && review ? preview(r, c as PlatformEvidence, round.deviceAttemptId, review.receipt.executedAt) : undefined;
    return { ...c, blockers, smokePassed, qaReady, build, failed: observed?.failed ?? false,
      status: observed?.failed ? "FAILED" : "BLOCKED", detail: blockers[0] ?? "安装启动通过，待业务和视觉验收" };
  });
  r.detail = problem ?? (preflight ? "双端包已核验，设备轮次仅预检，暂不可提测" :
    readiness(r).readyForQa ? "双端真机安装、启动与 RN 加载通过，可提测" :
      review ? "设备证据未全部通过，暂不可提测" : "设备任务已登记，等待受信执行器");
}

export function readiness(rec: RequirementRecord): ReleaseReadinessSummary {
  const candidate = rec.candidate;
  const current = !!candidate && candidate.revision === rec.revision;
  const live = current && !candidate.simulated && !candidate.legacy && !!candidate.manifestHash;
  const approved = !!candidate && (!candidate.needsReview || (!!candidate.reviewedAt && candidate.reviewedAttempt === candidate.attemptId));
  const checks = rec.platforms.map(p => candidate?.checks.find(c => c.platform === p));
  const rn = candidate?.origin === "signed-rn";
  const codeVerified = live && !candidate.codeCheckFailed && rec.execution === "PASSED" && !!rec.codeReview?.passed &&
    rec.codeReview.antiHackPassed && !rec.activeJob && (rn ? !!candidate.native && !!candidate.treeHash &&
      !!candidate.attemptId && !!candidate.reviewedAt && candidate.reviewedAttempt === candidate.attemptId :
      rec.codeReview.tier0GradlePassed);
  const dev = codeVerified && approved;
  const platform = candidate?.platformReview;
  const round = platform?.round;
  const device = platform?.device;
  const deviceTrusted = !device || (!!device.receiptHash && !device.problem && device.round.execution.mode === "physical" &&
    device.round.attemptId === round?.attemptId && device.round.buildReceiptHash === platform?.receiptHash);
  const trusted = round ? deviceTrusted && !!platform.receiptHash && !platform.problem && round.candidateId === candidate?.id &&
    round.manifestHash === candidate.manifestHash && round.sourceHash === candidate.sourceHash &&
    round.treeHash === candidate.treeHash && round.reqId === rec.reqId && round.revision === rec.revision &&
    round.codeReceiptHash === candidate.native?.receiptHash && round.tasks.length === checks.length :
    candidate?.origin === "signed-ci" && !candidate.native;
  const readyForQa = codeVerified && !rec.nativeRepair && trusted && !!checks.length && checks.every(c => c?.qaReady && c.build &&
    (!round || c.packageVerified && c.smokePassed && c.build.attemptId === (device?.round.deviceAttemptId ?? round.attemptId) &&
      c.build.version === candidate.id && c.build.platform === c.platform && c.build.sha256 === c.artifactSha256));
  const ui = rec.uiIssues.filter(i => i.status !== "accepted" || i.acceptedOn !== candidate?.id || i.acceptedAttempt !== candidate?.attemptId);
  const bugs = rec.qaBugs.filter(b => b.status !== "closed" || b.acceptedOn !== candidate?.id || b.acceptedAttempt !== candidate?.attemptId);
  const visual = readyForQa && checks.length > 0 && checks.every(c => c?.build && c.visualPassed);
  const tests = readyForQa && checks.length > 0 && checks.every(c => c?.status === "PASSED" && c.build) &&
    rec.testCases.length > 0 && rec.testCases.every(t => t.status === "passed");
  const pending = rec.clarifications.filter(c => c.status !== "confirmed").length;
  const uncovered = rec.testCases.filter(t => t.status === "uncovered").length;
  const gates: ReleaseReadinessSummary["gates"] = [
    { stage: "intake_clarify", label: "需求澄清", passed: !!rec.clarifications.length && !pending,
      detail: pending ? `还有 ${pending} 项待确认` : `需求版本 v${rec.revision}` },
    { stage: "design_contract", label: "验收契约", passed: !!rec.techDesign && !!rec.testCases.length && !uncovered,
      detail: `${rec.testCases.length} 项验收标准，${uncovered} 项缺少正式映射` +
        (candidate?.regression ? ` · ${candidate.origin === "signed-jvm" ? "独立" : "本地"} JVM 已匹配 ${candidate.regression.cases.filter(c => c.matched).length} 项` : "") },
    { stage: "kmp_dev_cr", label: "开发与代码审查", passed: dev,
      detail: rec.activeJob ? "正在执行" : candidate?.simulated ? "演示结果不计入交付" :
        !codeVerified ? rec.detail : !approved ? "等待研发审查本版代码" : rn ? "RN 复建、签名与研发批准通过" : "代码与 JVM 验证通过" },
    { stage: "ui_walkthrough", label: "视觉验收", passed: visual && !ui.length,
      detail: `${checks.filter(c => c?.visualPassed).length}/${checks.length} 端通过，${ui.length} 个走查点待处理` },
    { stage: "qa_test_bugfix", label: "构建与测试", passed: tests && !bugs.length,
      detail: `${checks.filter(c => c?.status === "PASSED").length}/${checks.length} 端通过，${bugs.length} 个缺陷待处理` },
  ];
  const rate = (success: number, total: number) => total ? Math.round(success * 100 / total) : null;
  return {
    codeVerified, readyForQa, readyForIntegration: !rec.nativeRepair && gates.every(g => g.passed),
    readyForRelease: false, released: false, gates,
    zeroDevTouchUiRatePct: live ? rate(rec.uiIssues.filter(i => i.status === "accepted" && !i.humanAssisted && i.acceptedOn === candidate.id && i.acceptedAttempt === candidate.attemptId).length, rec.uiIssues.length) : null,
    autoResolvedBugRatePct: live ? rate(rec.qaBugs.filter(b => b.status === "closed" && !b.humanAssisted && b.acceptedOn === candidate.id && b.acceptedAttempt === candidate.attemptId).length, rec.qaBugs.length) : null,
  };
}

export function freezeCandidate(rec: RequirementRecord, patch: string, plan: VerificationPlan = {
  apiVersion: "unspecified", mappings: [], baselines: [], targets: [],
}) {
  const rc = rec.candidate!;
  const design = rec.techDesign!;
  const manifest = freezeManifest({
    schemaVersion: "m0.1", candidateId: rc.id, reqId: rec.reqId, revision: rec.revision, parentId: rc.parentId,
    baseRevision: rc.baseRevision!, treeHash: rc.treeHash!, patch, platforms: rec.platforms, plan,
    contract: {
      title: rec.title, module: rec.targetModule, prd: rec.prdMarkdown, figmaUrl: rec.figmaUrl, frame: rec.figmaFrameName,
      fields: design.mviStateFields, intents: design.mviIntents, analytics: design.analyticsEvents.map(a => a.name),
      decisions: rec.clarifications.map(c => ({ question: c.question, answer: c.answer! })),
    },
    cases: rec.testCases.map(({ caseId, title }) => ({ caseId, title, version: rec.revision })),
    visualMatrix: design.goldenMatrix.map(({ platform, slotId, stateVariant, fontScale, theme }) => {
      const baseline = plan.baselines.find(b => b.platform === platform && b.slotId === slotId);
      return { platform, slotId, stateVariant, fontScale, theme, screen: baseline?.screen ?? (rec.figmaFrameName || rec.targetModule),
        locale: baseline?.locale ?? "unspecified", deviceProfile: baseline?.deviceProfile ?? "unspecified" };
    }),
  });
  rc.manifestHash = manifest.manifestHash;
  rc.sourceHash = manifest.sourceHash;
  rc.checks = rec.platforms.map(platform => ({
    ...evaluatePlatform(manifest, platform, [], "等待独立验收执行"), status: "NOT_RUN", detail: "等待独立验收执行",
  }));
  for (const tc of rec.testCases) {
    tc.status = rc.checks.every(c => c.tests?.some(t => t.caseId === tc.caseId && t.methods.length)) ? "pending" : "uncovered";
  }
  return manifest;
}

function regressionDraft(r: RequirementRecord, result: VerificationResult): DeliveryCandidate["regression"] {
  if ((result.origin !== "diagnostic" && result.origin !== "signed-jvm") || !r.testCases.some(t => t.suggestedMethods?.length)) return;
  const valid = (result.jvmPassed || (result.diagnostic?.executed && result.diagnostic.passed)) && !r.candidate?.codeCheckFailed;
  const cases = r.testCases.map(t => {
    const methods = (t.suggestedMethods ?? []).map(expected => {
      // KMP can append [jvm] to the name. Never match a bare function, another class, or a parameterized test.
      const hits = result.shared.filter(m => m.method === expected || m.method === expected + "[jvm]");
      const execution = hits.length === 1 ? hits[0] : undefined;
      const reason = !hits.length ? "未执行此方法" : hits.length > 1 ? "存在多个同名结果" :
        execution?.status !== "passed" ? "方法未通过或已跳过" :
        !/^[0-9a-f]{64}$/.test(execution.reportSha256) ? "缺少原始报告摘要" :
        !valid ? "本轮 JVM 诊断未通过" : undefined;
      return { expected, execution, reason };
    });
    return { caseId: t.caseId, methods, matched: methods.length > 0 && methods.every(m => !m.reason) };
  });
  return { attemptId: result.attemptId, cases, complete: cases.every(c => c.matched) };
}

export function applyVerification(r: RequirementRecord, result: VerificationResult) {
  const rc = r.candidate!;
  rc.platformReview = undefined;
  // An approval always covers exactly the displayed attempt, including the build and channel.
  rc.reviewedAt = rc.reviewedAttempt = undefined;
  for (const issue of r.uiIssues) if (issue.status === "accepted") {
    issue.status = "ready_for_designer";
    issue.acceptedOn = issue.acceptedAttempt = undefined;
  }
  for (const bug of r.qaBugs) if (bug.status === "closed") {
    bug.status = "ready_for_qa";
    bug.acceptedOn = bug.acceptedAttempt = undefined;
  }
  if (result.origin === "signed-jvm") rc.codeCheckFailed = !result.jvmPassed;
  if (result.origin === "signed-ci") rc.codeCheckFailed = result.shared.some(m => m.status === "error" || m.status === "failed");
  for (const ticket of [...r.uiIssues, ...r.qaBugs]) ticket.signedBy = undefined;
  for (const bug of r.qaBugs) {
    const methods = bug.reproduction?.methods;
    bug.retest = undefined;
    if (!methods?.length || !["signed-ci", "signed-jvm"].includes(result.origin)) continue;
    const missing = methods.filter(m => !m.green || !result.shared.some(e => e.method === m.method && e.status === "passed"));
    bug.retest = { attemptId: result.attemptId, passed: !missing.length && result.jvmPassed !== false,
      missing: missing.map(m => m.method) };
    if (!bug.retest.passed) rc.codeCheckFailed = true;
  }
  rc.comparison = undefined;
  rc.attemptId = result.attemptId;
  rc.origin = result.origin;
  rc.runner = result.runner;
  rc.regression = regressionDraft(r, result);
  r.detail = rc.codeCheckFailed ? "独立 JVM 验证未通过" : "代码已验证，平台结论见证据明细";
  rc.checks = result.platforms.map(p => {
    const { platform } = p;
    const status = p.failed ? "FAILED" : p.blockers.length || !p.qaReady ? "BLOCKED" : "PASSED";
    const purpose = p.artifactKind ? kindLabel[p.artifactKind] + " · " : "";
    return {
      ...p, status, detail: purpose + (p.blockers[0] ?? "平台验收通过"),
      build: p.qaReady && result.origin === "signed-ci" ? preview(r, p, result.attemptId, result.executedAt!) : undefined,
    };
  });
  for (const tc of r.testCases) {
    const entries = rc.checks.map(c => c.tests?.find(t => t.caseId === tc.caseId));
    tc.status = entries.some(t => t?.status === "failed") ? "failed" :
      entries.some(t => t?.status === "uncovered") ? "uncovered" :
      entries.some(t => t?.status === "blocked") ? "blocked" :
      result.origin === "signed-ci" && entries.every(t => t?.status === "passed") ? "passed" : "pending";
    // Count a shared execution once, even when it applies to several platforms.
    const methods = new Map(entries.flatMap(e => (e?.methods ?? []).map(m => [m.scope + ":" + m.method, m.execution] as const)));
    const times = [...methods.values()].map(t => t?.durationMs);
    tc.lastRunMs = times.length && times.every(t => t != null) ? times.reduce((a, b) => a + b, 0) : undefined;
  }
  for (const task of r.techDesign!.subtasks) {
    if (task.target !== "commonMain") task.status = rc.checks.find(c => c.platform === task.target)?.status === "PASSED" ? "done" : "pending";
  }
}
