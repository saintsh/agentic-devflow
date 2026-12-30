import { readiness } from "./delivery.js";
import type { CollaborationRole, RequirementRecord, RoleInboxItem } from "./requirement-lifecycle.js";

export function workspaceOverview(requirements: RequirementRecord[], role: CollaborationRole,
  blocker?: (r: RequirementRecord) => string | undefined,
  draftAction?: (r: RequirementRecord) => { id: string; badge: string; detail: string } | undefined) {
  const inbox: RoleInboxItem[] = [];
  const roleCounts = { pm: 0, designer: 0, qa: 0, rd: 0 };
  const metrics = { total: 0, ready: 0, withoutRd: 0, interventions: 0 };
  for (const r of requirements) {
    const rc = r.candidate;
    if (rc?.legacy) continue;
    if (r.liveStarted && !rc?.simulated) {
      metrics.total++;
      metrics.interventions += r.interventions.length;
      if (readiness(r).readyForIntegration) {
        metrics.ready++;
        if (!r.interventions.length && !r.uiIssues.some(i => i.humanAssisted) && !r.qaBugs.some(b => b.humanAssisted)) {
          metrics.withoutRd++;
        }
      }
    }
    const add = (targetRole: RoleInboxItem["targetRole"], kind: RoleInboxItem["kind"], ref: string,
      badge: string, title: string, subtitle: string) => {
      roleCounts[targetRole]++;
      if (role !== "all" && role !== targetRole) return;
      inbox.push({
        id: [r.reqId, kind, ref].join("-"), reqId: r.reqId, reqTitle: r.title,
        targetRole, kind, itemRefId: ref, title, subtitle,
        badge: rc?.simulated ? "演示 · " + badge : badge,
        priority: targetRole === "rd" ? "high" : "normal", createdAt: r.updatedAt,
      });
    };
    for (const target of ["pm", "designer"] as const) {
      const pending = r.clarifications.filter(c => c.status === "pending" && (c.category === "figma_token") === (target === "designer"));
      if (pending.length) add(target, "clarification_needed", pending[0]!.id, "需求澄清",
        `${pending.length} 个待确认事项`, pending[0]!.question);
    }
    if (!r.techDesign || r.activeJob) continue;
    if (r.targetModule.startsWith("reference/") && draftAction) {
      if (r.nativeDelivery && !readiness(r).readyForQa) {
        const action = draftAction(r);
        if (action) add("rd", "dev_needed", action.id, action.badge, r.title, action.detail);
        continue;
      }
      if (rc?.native && !r.nativeRepair) {
        if (!readiness(r).readyForQa) add("rd","dev_needed",rc.native.jobId,"端侧验收",r.title,r.detail);
        else {
          if (rc.checks.some(c=>!c.visualPassed))
            add("designer","visual_review",rc.id,"人工走查",r.title,"确认当前安装包的设计及走查问题");
          if (rc.checks.some(c=>c.status!=="PASSED"))
            add("qa","qa_review",rc.id,"可提测",r.title,"确认当前安装包的需求用例及缺陷复测");
        }
        continue;
      }
      const action = draftAction(r);
      if (action) add("rd", "dev_needed", action.id, action.badge, r.title, action.detail);
      continue;
    }
    if (r.automation && !rc?.simulated && rc?.origin !== "signed-ci") {
      const reason = blocker?.(r);
      if (reason) add("rd", "dev_needed", r.reqId, "任务阻塞", r.title, reason);
      continue;
    }
    if (!rc) {
      add("rd", "dev_needed", r.reqId, "开发任务", r.title, r.detail);
      continue;
    }
    if (rc.needsReview && !rc.reviewedAt) {
      add("rd", "rd_pr_review", rc.id, "代码审查", "审查 " + rc.id, r.title);
    }
    if (!r.uiIssues.length && !rc.checks.every(c => c.visualPassed)) {
      add("designer", "visual_review", rc.id, "首次走查", r.title, "查看设计与视觉验证状态 · " + rc.id);
    }
    if (!r.qaBugs.length && !rc.checks.every(c => c.status === "PASSED")) {
      add("qa", "qa_review", rc.id, "平台验收", r.title, "核验候选版本的构建与测试报告 · " + rc.id);
    }
    for (const issue of r.uiIssues) {
      if (issue.status === "ready_for_designer") add("designer", "ui_verify_ready", issue.issueId, "视觉复核", issue.note, issue.humanSummary);
      if (issue.status === "escalated_l2") add("rd", "rd_ui_escalation", issue.issueId, "走查接管", issue.note, issue.humanSummary);
    }
    for (const bug of r.qaBugs) {
      if (bug.status === "ready_for_qa") add("qa", "bug_verify_ready", bug.bugId, "缺陷复测", bug.title, bug.humanSummary);
      if (bug.status === "escalated_l2") add("rd", "rd_l2_escalation", bug.bugId, "缺陷接管", bug.title, bug.humanSummary);
    }
  }
  const identify = (r: RequirementRecord) => ({ reqId: r.reqId, reqTitle: r.title });
  return {
    roleCounts, inbox, metrics,
    allUiIssues: requirements.flatMap(r => r.uiIssues.map(i => ({ ...i, ...identify(r) }))),
    allQaBugs: requirements.flatMap(r => r.qaBugs.map(b => ({ ...b, ...identify(r) }))),
    previewBuilds: requirements.flatMap(r => {
      const ready = readiness(r);
      const rc = r.candidate;
      return rc && (rc.platformReview ? ready.readyForQa : ready.codeVerified && rc.origin === "signed-ci") ?
        rc.checks.flatMap(c => c.qaReady && c.build ? [c.build] : []) : [];
    }),
  };
}
