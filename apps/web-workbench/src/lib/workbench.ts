import type { CollaborationRole, Member, NavSection, RequirementView, RoleInboxItem, RequirementUiIssueView, RequirementQaBugView } from "../types";
import type { AppRoute, RequirementTab, Role } from "./router";

export interface Session {
  member?: Member;
  space?: string;
  team: boolean;
  releases?: boolean;
  projectReplays: number;
  engineeringKnowledge?: boolean;
  governanceModule?: string;
  modelRouting?: boolean;
  teamCycle?: boolean;
  deliveryBenefit?: boolean;
  feedbackIntake?: boolean;
  incidentRepairs?: boolean;
  qualityReplay?: boolean;
}

export const roleNames = { all: "全部角色", pm: "产品经理", designer: "设计师", rd: "客户端研发", qa: "QA 测试" };
export const platformName = (p: string) => ({ android: "Android", ios: "iOS", harmonyos: "HarmonyOS" }[p] ?? p);
export function effectiveRole(member?: Member, filter?: Role): CollaborationRole {
  if (!member) return filter ?? "all";
  const role = member.role;
  return role === "pm" || role === "designer" || role === "rd" || role === "qa" ? role : "all";
}

export function sessionMatches(session: Session, response: { member?: Member; space?: string }) {
  return typeof session.team === "boolean" && session.team === !!session.member &&
    session.member?.id === response.member?.id && session.member?.role === response.member?.role &&
    session.space === response.space && (!session.team || !!(session.member?.role && session.member.id));
}

const legacy: Record<string, NavSection> = {
  "#project-replays": "replays", "#model-routing": "routing", "#governance": "governance",
  "#team-cycle": "cycle", "#delivery-benefit": "benefit", "#engineering-knowledge": "knowledge",
  "#feedback-intake": "feedback", "#incident-repairs": "incidents", "#quality-replay": "quality",
};

export function sectionFor(route: AppRoute, hash: string): NavSection | undefined {
  const key = hash.split("/")[0]!;
  if (Object.hasOwn(legacy, key)) return legacy[key];
  switch (route.name) {
    case "inbox": return "inbox";
    case "requirement": return route.tab === "walkthrough" || route.tab === "qa" ? route.tab : "board";
    case "requirements": return route.view === "list" ? "board" : route.view;
    case "release": return route.tab === "overview" ? "admission" : route.tab === "guard" ? "release" : route.tab;
    case "insights": return route.tab === "efficiency" ? "roi" : route.tab;
    case "settings": return route.tab === "engine" ? "settings" : route.tab;
  }
}

export function availableSections(s: Session): NavSection[] {
  const sections: NavSection[] = ["inbox", "board", "tasks", "walkthrough", "qa", "builds"];
  if (s.projectReplays > 0) sections.push("replays");
  if (s.team || s.member) return sections;
  sections.push("admission", "release", "roi", "settings", "diagnostics");
  if (s.qualityReplay) sections.push("quality");
  if (s.incidentRepairs) sections.push("incidents");
  if (s.feedbackIntake) sections.push("feedback");
  if (s.engineeringKnowledge) sections.push("knowledge");
  if (s.deliveryBenefit) sections.push("benefit");
  if (s.teamCycle) sections.push("cycle");
  if (s.modelRouting) sections.push("routing");
  if (s.governanceModule) sections.push("governance");
  return sections;
}

export function destination(item: Pick<RoleInboxItem, "kind" | "itemRefId">): { tab: RequirementTab; focus?: string } {
  const focus = item.itemRefId;
  switch (item.kind) {
    case "clarification_needed": return { tab: "prd", focus };
    case "ui_verify_ready": case "rd_ui_escalation": return { tab: "walkthrough", focus };
    case "bug_verify_ready": case "rd_l2_escalation": return { tab: "qa", focus };
    case "visual_review": return { tab: "walkthrough" };
    case "qa_review": return { tab: "qa" };
    case "rd_pr_review": case "dev_needed": return { tab: "design" };
  }
}

export function visibleInbox(items: RoleInboxItem[], byId: Map<string, RequirementView>, query: string) {
  const search = query.toLowerCase().trim();
  const rank = (item: RoleInboxItem) => priority(item, byId.get(item.reqId));
  return items.filter(i => [i.reqId, i.reqTitle, i.title, i.subtitle, i.itemRefId, i.badge, roleNames[i.targetRole],
    i.kind === "clarification_needed" ? byId.get(i.reqId)?.clarifications.find(c => c.id === i.itemRefId)?.question : ""]
    .join(" ").toLowerCase().includes(search))
    .sort((a, b) => rank(a) - rank(b) || a.createdAt.localeCompare(b.createdAt));
}

export function nextInboxItem(visible: RoleInboxItem[], completed: RoleInboxItem, index: number) {
  const rest = visible.filter(item => item.id !== completed.id || item.itemRefId !== completed.itemRefId);
  return rest.find(item => item.reqId === completed.reqId && item.targetRole === completed.targetRole)
    ?? rest.find(item => item.targetRole === completed.targetRole)
    ?? rest.find(item => item.reqId === completed.reqId)
    ?? rest[Math.min(index, rest.length - 1)];
}

export function priority(item: RoleInboxItem, req?: RequirementView) {
  if (req?.qaBugs.some(b => b.bugId === item.itemRefId && b.severity === "P0")) return 0;
  if (item.kind === "rd_ui_escalation" || item.kind === "rd_l2_escalation" || req?.cockpit?.blocked) return 1;
  if (item.priority === "high") return 2;
  return item.kind === "clarification_needed" ? 4 : 3;
}

export function evidenceLabel(req: RequirementView) {
  const rc = req.candidate;
  if (!rc) return "待生成候选";
  if (rc.legacy) return "历史记录";
  if (rc.simulated) return "演示候选";
  if (rc.origin === "signed-ci") return "端侧签名";
  if (rc.origin === "signed-jvm") return "JVM 签名";
  if (rc.origin === "signed-rn") return "RN 签名";
  return rc.origin === "diagnostic" ? "仅诊断" : "来源未核验";
}

type Canvas = { platform: string; theme: string; fontScale: number; slotId?: string };
export function matchesCanvas(issue: RequirementUiIssueView, canvas: Canvas, signed: boolean) {
  return issue.platform === canvas.platform && issue.theme === canvas.theme && issue.fontScale === canvas.fontScale &&
    (!signed || !!issue.slotId && issue.slotId === canvas.slotId);
}

export function canAcceptVisual(req: RequirementView, issue: RequirementUiIssueView) {
  const rc = req.candidate;
  if (!rc || rc.legacy || issue.status !== "ready_for_designer") return false;
  if (rc.simulated) return true;
  return rc.origin === "signed-ci" && !!rc.attemptId && req.readiness.codeVerified &&
    rc.checks.some(c => c.platform === issue.platform && c.qaReady && c.visualPassed &&
      c.visuals?.some(slot => matchesCanvas(issue, { ...slot, platform: c.platform }, true) &&
        slot.status === "passed" && slot.actualSha256 && slot.referenceSha256));
}

export function canCloseBug(req: RequirementView, bug: RequirementQaBugView) {
  const rc = req.candidate;
  if (!rc || rc.legacy || bug.status !== "ready_for_qa") return false;
  if (rc.simulated) return true;
  return rc.origin === "signed-ci" && !!rc.attemptId && req.readiness.codeVerified &&
    rc.checks.some(c => c.platform === bug.platform && c.status === "PASSED") &&
    (!bug.reproduction || !!bug.retest?.passed && bug.retest.attemptId === rc.attemptId);
}

// Only the session-scoped inbox can supply actionable items. Open issues add
// risk context, but must not create a task for another team member.
export function workSummary(req: RequirementView, items: RoleInboxItem[]) {
  const queue = items.filter(i => i.reqId === req.reqId)
    .sort((a, b) => priority(a, req) - priority(b, req) || a.createdAt.localeCompare(b.createdAt));
  const severity = req.qaBugs.filter(b => b.status !== "closed").map(b => b.severity).sort()[0];
  const blocker = req.cockpit?.blocked || (["BLOCKED", "FAILED"].includes(req.execution) ? req.detail : "");
  const first = queue[0];
  const next = first ? first.badge.replace(/^演示 · /, "") :
    req.readiness.readyForIntegration ? "查看集成准入" :
    req.currentStage === "intake_clarify" ? "查看需求澄清" :
    req.currentStage === "ui_walkthrough" ? "查看走查结果" :
    req.currentStage === "qa_test_bugfix" ? "查看测试结果" : "查看开发进度";
  return { queue, severity, blocker, next, first };
}

export function progressLabel(req: RequirementView) {
  const { gates, readyForIntegration } = req.readiness;
  if (readyForIntegration) return "可集成";
  return gates.length ? gates.filter(g => g.passed).length + "/" + gates.length + " 项检查通过" : "待核验";
}
