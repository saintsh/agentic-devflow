import {
  issueLabel,
  NativeRepairSchema,
  NativeSignoffSchema,
  type NativeRepair,
  type NativeSignoff,
} from "@client-agent-os/core-types";
import { digest } from "@client-agent-os/verifier-engine";
import type { RequirementRecord } from "./requirement-lifecycle.js";
import type { Task } from "./task-queue.js";
import { DeliveryError, readiness } from "./delivery.js";

export type ManualReview = NativeSignoff & { reviewer: string; at: string };
export type NativeBatch = { jobId: string; scope: string; feedback: string; ids: string[] };

// Review facts follow the selected *run*, not just the application version.
export function nativeScope(r: RequirementRecord) {
  const c = r.candidate,
    b = c?.platformReview,
    d = b?.device;
  return digest([
    r.reqId,
    r.revision,
    c?.id,
    c?.attemptId,
    c?.manifestHash,
    b?.round.attemptId,
    b?.receiptHash,
    d?.round.deviceAttemptId,
    d?.receiptHash,
  ]);
}

export function matchesReview(r: RequirementRecord, input: NativeRepair | NativeSignoff) {
  const c = r.candidate;
  return (
    !!c?.native &&
    c.origin === "signed-rn" &&
    r.revision === input.revision &&
    c.id === input.candidateId &&
    c.attemptId === input.attemptId &&
    c.manifestHash === input.manifestHash &&
    nativeScope(r) === input.scope &&
    !c.platformReview?.problem &&
    !c.platformReview?.device?.problem &&
    readiness(r).codeVerified
  );
}

export function repairCurrent(r: RequirementRecord, j: Task) {
  if (j.action !== "native-repairs") return true;
  const repair = NativeRepairSchema.parse(j.body.repair);
  return r.nativeRepair?.jobId === j.jobId && r.nativeRepair.feedback === digest(repair) && matchesReview(r, repair);
}

export function registerRepair(r: RequirementRecord, job: Task, input: NativeRepair) {
  const createdAt = new Date().toISOString();
  const ids = input.issues.map((issue, i) => {
    const id = issueLabel(issue, i) + "-" + job.jobId.slice(4);
    const details = issue.steps + "\n预期 " + issue.expected + (issue.reference ? "\n参考 " + issue.reference : "");
    const common = {
      createdAt,
      iterations: 1,
      linkedRunId: job.jobId,
      platform: issue.platform,
      status: "open" as const,
      reportedOn: { candidateId: input.candidateId, attemptId: input.attemptId },
      humanSummary: "已登记，等待原生修复与独立复验",
      comments: [],
      driverUsed: "codex-cli" as const,
    };
    if (issue.kind === "design")
      r.uiIssues.push({
        ...common,
        issueId: id,
        note: issue.title + "\n" + details,
        theme: "light",
        fontScale: 1,
        pinX: 0,
        pinY: 0,
      });
    else
      r.qaBugs.push({
        ...common,
        bugId: id,
        title: issue.title,
        description: details,
        severity: "P2",
        reproTransition: "NONE",
      });
    return id;
  });
  r.nativeRepair = { jobId: job.jobId, scope: input.scope, ids, feedback: digest(input) };
  r.nativeReviews = [];
  applyManualReviews(r);
  r.detail = "已登记 " + ids.length + " 项反馈，等待修复与复验";
}

export function promoteRepair(r: RequirementRecord, attempt: string) {
  const batch = r.nativeRepair!;
  for (const issue of r.uiIssues) {
    issue.status = "ready_for_designer";
    issue.humanSummary = "新候选待真机验证和设计师人工走查";
  }
  for (const bug of r.qaBugs) {
    bug.status = "ready_for_qa";
    if (batch.ids.includes(bug.bugId)) bug.reproTransition = "RED_TO_GREEN";
    bug.retest = undefined;
    bug.humanSummary = "代码复测通过，待真机和 QA 复验";
  }
  r.nativeRepair = undefined;
  r.nativeReviews = [];
  r.detail = "修复候选已批准，需为 " + attempt + " 重新构建并验收";
}

export function requiredIds(r: RequirementRecord, role: NativeSignoff["role"], platform: string) {
  return role === "designer"
    ? r.uiIssues
        .filter((t) => t.platform === platform)
        .map((t) => t.issueId)
        .sort()
    : r.qaBugs
        .filter((t) => t.platform === platform)
        .map((t) => t.bugId)
        .sort();
}
export function manualReview(r: RequirementRecord, raw: unknown, reviewer: string) {
  const s = NativeSignoffSchema.parse(raw);
  if (
    !matchesReview(r, s) ||
    !readiness(r).readyForQa ||
    r.nativeRepair ||
    !r.platforms.includes(s.platform) ||
    r.candidate?.platformReview?.device?.round.execution.mode !== "physical"
  )
    throw new DeliveryError("请先完成当前候选双端真机冒烟，且不得有未完成的修复");
  const cases = s.role === "qa" ? r.testCases.map((c) => c.caseId).sort() : [];
  if (
    (s.role === "qa" && !cases.length) ||
    digest([...s.caseIds].sort()) !== digest(cases) ||
    digest([...s.issueIds].sort()) !== digest(requiredIds(r, s.role, s.platform))
  )
    throw new DeliveryError("验收用例或问题清单不完整");
  const reviews = (r.nativeReviews ??= []);
  if (reviews.some((x) => x.role === s.role && x.platform === s.platform)) throw new DeliveryError("本端已签收");
  reviews.push({ ...s, reviewer, at: new Date().toISOString() });
  applyManualReviews(r);
  r.detail = s.platform + " · " + (s.role === "qa" ? "QA 已复验" : "设计师已人工走查");
}

// Recreate presentation and gates after the signed parent and device checks have been recovered.
export function applyManualReviews(r: RequirementRecord) {
  const c = r.candidate!;
  const scope = nativeScope(r);
  const live =
    !r.nativeRepair && readiness(r).readyForQa && c.platformReview?.device?.round.execution.mode === "physical";
  r.nativeReviews = (r.nativeReviews ?? []).filter((s) => live && s.scope === scope);
  const accepted = (p: string, role: string) => r.nativeReviews!.find((s) => s.role === role && s.platform === p);
  for (const p of c.checks) {
    const visual = accepted(p.platform, "designer"),
      qa = accepted(p.platform, "qa");
    p.visualPassed = !!visual;
    if (!qa && p.status === "PASSED") {
      p.status = "BLOCKED";
      p.detail = "待 QA 人工复验";
    }
    if (qa) {
      p.status = "PASSED";
      p.detail = "QA 人工复验通过";
    }
  }
  for (const t of r.testCases) t.status = r.platforms.every((p) => accepted(p, "qa")) ? "passed" : "uncovered";
  for (const issue of [...r.uiIssues, ...r.qaBugs]) {
    const review = accepted(issue.platform, "issueId" in issue ? "designer" : "qa");
    issue.acceptedOn = review?.candidateId;
    issue.acceptedAttempt = review?.attemptId;
    issue.signedBy = review?.reviewer;
    if ("issueId" in issue) {
      if (review) issue.status = "accepted";
      else if (issue.status === "accepted") issue.status = "ready_for_designer";
    } else {
      if (review) issue.status = "closed";
      else if (issue.status === "closed") issue.status = "ready_for_qa";
    }
  }
}
