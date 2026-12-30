import type { VerificationPlan } from "@client-agent-os/core-types";
import { digest } from "@client-agent-os/verifier-engine";
import type { RequirementRecord } from "./requirement-lifecycle.js";
import { DeliveryError } from "./delivery.js";

export const templates = ["extension", "visual", "feature", "config", "hotfix", "refactor"] as const;
export interface IterationPlan {
  version: string;
  owner: string;
  epic: string;
  due: string;
  priority: "P0" | "P1" | "P2";
  dependsOn: string[];
}
export interface Automation {
  state: "running" | "paused" | "cancelled";
  template: typeof templates[number];
  policy: "m1.1";
  driverMode: string;
  requestedBy: string;
  /** A mapping may only be reused for these exact cases, visual slots and decisions. */
  preset?: { inputHash: string; plan: VerificationPlan };
}

export const preparation = ["impact", "design", "tests"] as const;
export type Preparation = typeof preparation[number];
export function isSharedChange(r: RequirementRecord) {
  const scope = r.techDesign?.changeScope;
  return scope === "tests" || scope === "shared";
}
export type Node = Preparation | "dev" | "verify" | "ci-verify" | "fix";
export const nodeNames: Record<Node, string> = {
  impact: "技术影响", design: "页面状态", tests: "业务用例", dev: "开发与自检",
  verify: "独立构建与验收", "ci-verify": "本地诊断", fix: "问题修复",
};

export function planning(input: Record<string, unknown>): IterationPlan {
  const field = (key: string) => {
    const value = input[key] ?? "";
    if (typeof value !== "string" || value.length > 100) throw new DeliveryError("计划字段无效", 400);
    return value.trim();
  };
  const priority = field("priority") || "P1";
  const due = field("due");
  const dependsOn = input.dependsOn ?? [];
  if ((priority !== "P0" && priority !== "P1" && priority !== "P2") ||
      (due && (!/^\d{4}-\d\d-\d\d$/.test(due) || !Number.isFinite(Date.parse(due)) ||
        new Date(due).toISOString().slice(0, 10) !== due)) ||
      !Array.isArray(dependsOn) || dependsOn.length > 20 ||
      dependsOn.some(id => typeof id !== "string" || !/^[\w-]{1,80}$/.test(id))) {
    throw new DeliveryError("优先级、计划日期或依赖无效", 400);
  }
  return { version: field("version"), owner: field("owner"), epic: field("epic"), due, priority, dependsOn: [...new Set(dependsOn)] };
}

export function contractKey(r: RequirementRecord) {
  return digest([r.reqId, r.revision, r.title, r.prdMarkdown, r.figmaUrl, r.figmaFrameName, r.targetModule, r.platforms,
    r.clarifications.map(c => [c.id, c.status, c.answer]), r.testCases.map(c => [c.caseId, c.title]),
    r.techDesign?.goldenMatrix.map(s => [s.platform, s.slotId, s.fontScale, s.theme, s.stateVariant]),
    r.techDesign?.mviStateFields, r.techDesign?.mviIntents, r.techDesign?.analyticsEvents]);
}

const sensitive = /登录|登陆|支付|鉴权|权限|数据(?:库)?迁移|login|payment|authenticat|permission|migration|(?:^|[\/._-])auth(?:[\/._-]|$)/i;
export function sensitiveChange(text: string) {
  return sensitive.test(text);
}

export function escalation(r: RequirementRecord, approvedModules: readonly string[]) {
  const a = r.automation;
  const scope = [r.title, r.prdMarkdown, r.targetModule, ...r.clarifications.map(c => c.answer),
    ...r.uiIssues.map(i => i.note), ...r.qaBugs.map(b => b.description), ...r.codeReview?.changedFiles ?? []];
  if (scope.some(v => v && sensitiveChange(v))) return "涉及登录、支付、权限或数据迁移，需要研发评估";
  if (a && a.template !== "extension" && a.template !== "visual") return "当前模板需要研发接管编码";
  if (a && !a.driverMode.startsWith("mock") && !approvedModules.includes(r.targetModule))
    return "目标模块尚未获准自动开发";
  if (r.candidate?.legacy) return "历史候选已隔离，请重新生成";
}

export function withinModule(path: string, module: string) {
  return /^[\w-]+(?:\/[\w.-]+)*$/.test(module) && !module.split("/").some(p => p === "." || p === "..") &&
    path.startsWith(module + "/") && !path.split("/").some(p => p === ".." || p === "." || !p) &&
    !path.includes("\\") && !sensitive.test(path);
}

export function withinScope(path: string, r: RequirementRecord) {
  if (!withinModule(path, r.targetModule)) return false;
  if (!isSharedChange(r)) return true;
  if (/\/src\/(?:common|jvm)Test\/kotlin\/.+\.kt$/.test(path)) return true;
  return r.techDesign?.changeScope === "shared" &&
    /\/src\/commonMain\/kotlin\/.+\.kt$/.test(path) &&
    !/(?:Screen|Component|View|Theme|DesignTokens)\.kt$|\/ui\//i.test(path);
}

// Deterministic preparation is useful even without an AI provider. None of these drafts is gate evidence.
export function prepare(r: RequirementRecord, node: Preparation) {
  const design = r.techDesign;
  if (!design) throw new DeliveryError("尚未冻结澄清结果");
  if (r.targetModule.startsWith("reference/")) {
    if (node === "impact") return {
      summary: r.targetModule + " · React Native · " + r.platforms.join(" / "),
      module: r.targetModule, dependencies: r.plan?.dependsOn ?? [],
    };
    if (node === "design") return {
      summary: r.clarifications[0]?.id === "RN-FLOW-01" ? "跨页面流程 · 请求与异步状态验证 · 端侧未验证" : "仅展示规则 · 布局保持不变 · 端侧视觉未验证", platforms: r.platforms,
    };
    return { summary: r.testCases.length + " 条已确认业务规则 · 正式验收待映射",
      cases: r.testCases.map(({ caseId, title, layer }) => ({ caseId, title, layer })) };
  }
  switch (node) {
    case "impact": return {
      summary: r.targetModule + " · " + design.subtasks.map(t => t.target).join(" / "),
      module: r.targetModule, fields: design.mviStateFields, intents: design.mviIntents,
      analytics: design.analyticsEvents, dependencies: r.plan?.dependsOn ?? [],
    };
    case "design": return {
      summary: design.goldenMatrix.length + " 个目标端页面状态",
      frame: r.figmaFrameName, slots: design.goldenMatrix.map(({ slotId, platform, stateVariant, theme, fontScale }) =>
        ({ slotId, platform, stateVariant, theme, fontScale })),
    };
    case "tests": return {
      summary: r.testCases.length + " 条业务用例草案",
      cases: r.testCases.map(({ caseId, title, layer }) => ({ caseId, title, layer })),
    };
  }
}
