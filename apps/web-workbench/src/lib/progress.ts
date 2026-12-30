import type { RequirementTab } from "./router";
import type { PreReleaseStage, RequirementView } from "../types";

export const GATES: Array<{
  key: string;
  label: string;
  stage: PreReleaseStage;
  tab: RequirementTab;
  focus?: string;
}> = [
  { key: "clarify", label: "需求澄清", stage: "intake_clarify", tab: "prd" },
  { key: "design", label: "验收契约", stage: "design_contract", tab: "design", focus: "contract" },
  { key: "build", label: "开发自检", stage: "kmp_dev_cr", tab: "design" },
  { key: "walkthrough", label: "视觉走查", stage: "ui_walkthrough", tab: "walkthrough" },
  { key: "qa", label: "缺陷测试", stage: "qa_test_bugfix", tab: "qa" },
  { key: "integrate", label: "提包集成", stage: "integration_ready", tab: "builds" },
];

export const gateLabels = { passed: "已通过", blocked: "受阻", active: "进行中", pending: "待核验" };

export function activeIssues(req: RequirementView) {
  return {
    visual: req.uiIssues.filter(i => i.status !== "accepted"),
    bugs: req.qaBugs.filter(b => b.status !== "closed"),
  };
}

export function overdue(req: RequirementView) {
  return !!req.plan?.due && !req.readiness.readyForIntegration && req.plan.due < new Date().toLocaleDateString("sv-SE");
}

export function blocker(req: RequirementView) {
  if (req.readiness.readyForIntegration) return;
  if (req.cockpit?.blocked) return req.cockpit.blocked;
  if (req.execution === "FAILED" || req.execution === "BLOCKED") return req.detail || "执行受阻";
  if (req.cockpit?.pendingDependencies.length) return "等待上游需求";
  if (req.currentStage === "integration_ready") return "待核对集成条件";
}

// The API reports five checks and a separate integration decision. Never infer approval from their count.
export function gateState(req: RequirementView, stage: PreReleaseStage) {
  const gate = req.readiness.gates.find(g => g.stage === stage);
  const current = req.currentStage === stage;
  const passed = stage === "integration_ready" ? req.readiness.readyForIntegration : gate?.passed;
  if (passed) return { status: "passed" as const, detail: gate?.detail || "已满足集成条件" };
  const reason = current && blocker(req);
  if (reason) return { status: "blocked" as const, detail: reason };
  if (stage === "qa_test_bugfix" && req.qaBugs.some(b => b.status === "escalated_l2" || (b.severity === "P0" && b.status !== "closed")))
    return { status: "blocked" as const, detail: "高优缺陷待处理" };
  if (stage === "ui_walkthrough" && req.uiIssues.some(i => i.status === "escalated_l2"))
    return { status: "blocked" as const, detail: "待研发接管" };
  if (current) return { status: "active" as const, detail: gate?.detail || "进行中" };
  return { status: "pending" as const, detail: gate?.detail || "等待前置检查" };
}

export function progress(req: RequirementView) {
  const steps = GATES.map(step => ({ ...step, ...gateState(req, step.stage) }));
  const { visual, bugs } = activeIssues(req);
  const blocked = steps.find(s => s.status === "blocked");
  const passed = steps.filter(s => s.status === "passed").length;
  return {
    steps, blocked, passed, visual: visual.length, bugs: bugs.length,
    risk: !!blocked || overdue(req),
    stage: steps.find(s => s.stage === req.currentStage)?.label,
    label: req.readiness.readyForIntegration ? "可集成" : passed + "/" + steps.length + " 阶段完成",
  };
}

export function elapsed(value?: string) {
  const minutes = value ? Math.floor((Date.now() - Date.parse(value)) / 60000) : NaN;
  if (!Number.isFinite(minutes)) return "—";
  if (minutes < 1) return "刚刚";
  if (minutes < 60) return minutes + " 分钟前";
  return minutes < 1440 ? Math.floor(minutes / 60) + " 小时前" : Math.floor(minutes / 1440) + " 天前";
}
