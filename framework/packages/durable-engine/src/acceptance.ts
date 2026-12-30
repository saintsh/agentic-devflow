import { AcceptanceContractSchema, type AcceptanceContract, type PlatformTarget, type SpecInput } from "@client-agent-os/core-types";
import { DeliveryError } from "./delivery.js";
import type { RequirementClarification, RequirementRecord, RequirementTechDesign, RequirementTestCase } from "./requirement-lifecycle.js";

/** Offline intake is deliberately deterministic. The live planner must return a validated contract. */
function intent(text: string) {
  if (/倒计时|秒杀|countdown|flash.?sale/i.test(text)) return "countdown";
  if (/空购物车|购物车空列表|购物车.*为空|empty.?cart/i.test(text)) return "emptyCart";
  if (/抵扣|优惠券|coupon/i.test(text)) return "discount";
  return "general";
}

type Scope = NonNullable<SpecInput["changeScope"]>;

// Narrow only with an explicit boundary. Ambiguous features keep the full preparation path.
export function changeScope(text: string, target = "", hasDesign = false): Scope {
  const tests = /单测|回归测试|测试用例|unit tests?|regression tests?|tests?[- ]only|\w+Test\.kt/i.test(text);
  const positive = text.replace(/(?:禁止|严禁|不要|不(?:得|允许)?|无需)(?:修改|改动|涉及|调整|变更)[^，,。；;\n]*/g, "");
  const logic = /边界守卫|(?:修改|修复|调整|实现).{0,12}(?:业务逻辑|逻辑|计算|保护)/.test(positive);
  const noUi = /(?:禁止|严禁|不要|不(?:得|允许)?|无需)(?:修改|改动|涉及|调整|变更).{0,32}(?:页面|界面|UI|Screen\.kt)|(?:无|没有)(?:页面|界面|UI)(?:改动|变更)/i.test(text);
  if ((hasDesign && !noUi) || /(?:修改|新增|实现|调整|优化).{0,10}(?:页面|样式|视觉|布局|组件|按钮)/.test(positive)) return "standard";
  if (tests && !logic && (/(?:^|\/)(?:common|jvm)Test(?:\/|$)/.test(target) ||
      /(?:只|仅)(?:允许)?(?:新增|修改|补充?|增加|改动|做)[^。\n]{0,64}(?:Test\.kt|测试|单测)|tests?[- ]only/i.test(positive))) return "tests";
  if (noUi && /(?:commonMain|Reducer|Contract\.kt|共享层|业务逻辑)/i.test(text)) return "shared";
  return "standard";
}

const instruction = /(?:只允许|仅允许|严格遵守|禁止修改|不(?:要|得)?修改|严禁|改动范围|执行范围|修改文件|操作说明|执行步骤|(?:删减|删除|弱化)已有测试|\.kt\b|\.\/gradlew|git (?:add|commit|push)|运行测试|提交代码|测试方法名|(?:新增|[只仅]补充?).{0,8}(?:单测|测试)|(?:文件|代码)范围)/i;

function lines(text: string) {
  return [...new Set(text.split(/\n/).map(s => s.replace(/^\s*(?:[-*]|\d+[、.])\s*/, "").trim())
    .filter(s => s && !s.startsWith("#") && !/[:：]$/.test(s)))];
}

function suggestedRules(text: string) {
  const section = /(?:^|\n)\s*#*\s*(?:验收标准|验收断言|验收要求|业务规则|Acceptance Criteria)\s*[:：]?\s*\n([^#]+)/i.exec(text);
  if (section) return lines(section[1]!).filter(line => !instruction.test(line));
  // Preserve the condition when a PRD lists several observable outcomes in a single sentence.
  const rules: string[] = [];
  for (const clause of text.split(/[。；;\n]/)) {
    const body = clause.replace(/^.*?(?:单测|回归测试|测试用例)\s*(?:验证|[:：])\s*/, "").trim();
    if (!body || instruction.test(body)) continue;
    const condition = /^(.*?(?:时(?:触发\s*\w+)?|后))[，,]?\s*(.+)$/.exec(body);
    if (!condition) { rules.push(body); continue; }
    for (const outcome of condition[2]!.split(/(?:并且|且|并(?=清除|保持))/)) {
      if (outcome.trim()) rules.push(condition[1] + "，" + outcome.trim());
    }
  }
  return [...new Set(rules)];
}

export function clarify(text: string, scopeType: Scope = changeScope(text)): RequirementClarification[] {
  if (scopeType !== "standard") {
    const rules = suggestedRules(text.slice(text.indexOf("\n") + 1));
    return [{
      id: "CL-01", category: "assertions", status: "pending",
      question: (scopeType === "tests" ? "本次只补回归测试" : "本次修改共享逻辑") + "，需要验证哪些业务结果？每行填写一条可观察的结果。",
      aiRecommendation: rules.join("\n"),
    }];
  }
  const kind = intent(text);
  const scope = text.split("\n").find(Boolean)?.slice(0, 60) ?? "需求";
  const question = kind === "countdown"
    ? ["客户端时间与服务端时间不一致，或从后台返回时，如何判定活动结束？", "按服务端时间校准，恢复前台时重新计算剩余时间，过期后禁用操作。"]
    : kind === "discount"
      ? ["抵扣金额超过应付金额时如何处理？", "实付金额最低为零，提交前以服务端核价为准。"]
      : [`「${scope}」的核心成功条件是什么？`, "以 PRD 明确列出的用户行为和结果为准，失败时保留输入并支持重试。"];
  const items: Array<[RequirementClarification["category"], string, string]> = [
    ["edge_state", question[0]!, question[1]!],
    ["edge_state", kind === "countdown" ? "活动期间失去网络时还能参与吗？" : "网络超时及重复操作如何处理？",
      kind === "countdown" ? "保留展示，恢复联网并校验活动状态后再允许参与。" : "防止重复提交，保留重试入口。"],
    ["figma_token", "大字体下空间不足时如何处理关键信息？", "保留完整的关键信息，允许换行，按设计系统处理深色模式。"],
    ["analytics", "需要记录哪些核心行为？", "记录曝光、用户操作及成功或失败的结果。"],
  ];
  return items.map(([category, question, aiRecommendation], i) => ({
    id: `CL-0${i + 1}`, category, question, aiRecommendation, status: "pending",
  }));
}

export function draftContract(input: Pick<SpecInput, "title" | "specId" | "prdMarkdown" | "targetModule" | "decisions" | "changeScope">): AcceptanceContract {
  const kind = intent(input.title + "\n" + input.prdMarkdown);
  const focused = input.changeScope === "tests" || input.changeScope === "shared";
  const confirmed = input.decisions?.find(d => d.category === "assertions");
  const bullets = lines(input.prdMarkdown).filter(s => s.length >= 4 && !instruction.test(s));
  const prefix = input.targetModule.split("/").pop()?.replace(/\W/g, "_") || "feature";
  const details = {
    emptyCart: {
      fields: ["items", "isSubmitting", "totalCents"], intents: ["SubmitOrder"],
      cases: ["空购物车提交后保持未提交状态", "空购物车总金额保持为零"],
    },
    countdown: {
      fields: ["serverTime", "endsAt", "remainingSeconds", "isExpired"],
      intents: ["SyncTime", "Tick", "Resume", "Participate"],
      cases: ["倒计时归零后操作按钮禁用", "切回前台根据服务端时间刷新倒计时", "校验时钟偏差与断网恢复"],
    },
    discount: {
      fields: ["amount", "discount", "isSubmitting", "errorMessage"],
      intents: ["ApplyDiscount", "Submit", "Retry"],
      cases: ["抵扣后的实付金额不为负数", "重复提交保持幂等", "切换抵扣方式清除已过期的提示"],
    },
    general: {
      fields: ["content", "loading", "errorMessage"],
      intents: ["Load", "Retry"],
      cases: [`${input.title}的主要操作与结果`, "空数据与异常状态", "网络恢复后可重试"],
    },
  }[kind];
  const scenarios = focused ? (confirmed ? lines(confirmed.answer) : suggestedRules(input.prdMarkdown)) :
    [...new Set([...details.cases, ...bullets, ...(input.decisions ?? [])
      .filter(d => d.category === "edge_state" && !instruction.test(d.answer)).flatMap(d => lines(d.answer))])];
  if (!scenarios.length || focused && scenarios.some(s => instruction.test(s))) {
    throw new DeliveryError("请逐行填写业务结果，将文件范围和执行指令保留在 PRD 中", 400);
  }
  return {
    contractId: "contract-" + input.specId, specId: input.specId,
    edgeCaseGaps: focused ? [] : details.cases, mviStateFields: details.fields, mviIntents: details.intents,
    // M0 still requires one baseline per target before integration, even for shared-only changes.
    goldenScreenshots: focused ? [{ slotId: "default", theme: "light", fontScale: 1, stateVariant: "default" }] : [
      { slotId: "default", theme: "light", fontScale: 1, stateVariant: "default" },
      { slotId: "dark", theme: "dark", fontScale: 1, stateVariant: "default" },
      { slotId: "large-font", theme: "light", fontScale: 1.3, stateVariant: "long_text" },
      { slotId: "error", theme: "light", fontScale: 1, stateVariant: "network_error" },
    ],
    analyticsEvents: focused ? [] : ["view", "action", "result"].map(name => prefix + "_" + name),
    reproTestScenarios: scenarios,
  };
}

type Slot = AcceptanceContract["goldenScreenshots"][number];
function expandSlots(platforms: PlatformTarget[], slots: Slot[]) {
  const matrix: RequirementTechDesign["goldenMatrix"] = [];
  for (const slot of slots) {
    const tags = slot.slotId.toLowerCase().split(/[-_./: ]/).filter(t => ["ios", "android", "harmonyos"].includes(t));
    const target = slot.platform ?? tags[0];
    if (tags.some(t => t !== target) || target && !platforms.some(p => p === target))
      throw new DeliveryError("视觉状态指定了不匹配的平台");
    for (const platform of platforms) {
      if (target && target !== platform) continue;
      if (matrix.some(s => s.platform === platform && s.slotId === slot.slotId))
        throw new DeliveryError("同一平台存在重复的视觉状态");
      matrix.push({ ...slot, platform, autoHealed: false });
    }
  }
  if (platforms.some(p => !matrix.some(s => s.platform === p))) throw new DeliveryError("缺少目标平台的视觉状态");
  return matrix;
}

export function parsePlannerOutput(text: string, input: SpecInput) {
  const candidates: string[] = [];
  const trimmed = text.trim();
  const fenced = trimmed.match(/```(?:json)?\s*([\s\S]*?)```/i);
  if (fenced?.[1]) candidates.push(fenced[1].trim());
  candidates.push(trimmed.replace(/^```(?:json)?\s*/i, "").replace(/```$/, "").trim());
  const firstBrace = trimmed.indexOf("{");
  const lastBrace = trimmed.lastIndexOf("}");
  if (firstBrace !== -1 && lastBrace > firstBrace) {
    candidates.push(trimmed.slice(firstBrace, lastBrace + 1));
  }
  for (const candidate of candidates) {
    try {
      const raw = JSON.parse(candidate);
      const focused = input.changeScope === "tests" || input.changeScope === "shared";
      const parsed = AcceptanceContractSchema.safeParse(focused ? {
        ...draftContract(input), mviStateFields: raw.mviStateFields, mviIntents: raw.mviIntents,
        methodHints: raw.methodHints,
      } : raw);
      if (!parsed.success) continue;
      const c = parsed.data;
      if (focused && raw.reproTestScenarios !== undefined &&
          JSON.stringify(raw.reproTestScenarios) !== JSON.stringify(c.reproTestScenarios)) continue;
      if (!c.reproTestScenarios.length || !c.goldenScreenshots.length ||
          !c.mviStateFields.length || !c.mviIntents.length ||
          c.reproTestScenarios.some(item => !item.trim() || instruction.test(item)) ||
          new Set(c.reproTestScenarios.map(t => t.trim())).size !== c.reproTestScenarios.length ||
          c.methodHints?.some(h => h.scenario > c.reproTestScenarios.length) ||
          (focused && c.reproTestScenarios.some((_, i) => !c.methodHints?.some(h => h.scenario === i + 1)))) continue;
      expandSlots(input.platforms, c.goldenScreenshots);
      return { ...c, contractId: "contract-" + input.specId, specId: input.specId };
    } catch {
      // Try next JSON extraction candidate
    }
  }
  return;
}

export function specFor(rec: RequirementRecord): SpecInput {
  let figmaFileKey, figmaNodeId;
  try {
    const url = new URL(rec.figmaUrl);
    if (/(^|\.)figma\.com$/i.test(url.hostname)) {
      figmaFileKey = /^\/(?:file|design|proto)\/([^/]+)/.exec(url.pathname)?.[1];
      figmaNodeId = url.searchParams.get("node-id")?.replace("-", ":");
    }
  } catch { /* Optional design input. */ }
  return {
    specId: `${rec.reqId}-v${rec.revision}`, title: rec.title,
    prdMarkdown: rec.prdMarkdown,
    changeScope: rec.clarifications.some(c => c.category === "assertions")
      ? changeScope(rec.title + "\n" + rec.prdMarkdown, rec.targetModule, !!(rec.figmaUrl || rec.figmaFrameName)) : "standard",
    decisions: rec.clarifications.map(({ category, question, answer }) => ({ category, question, answer: answer! })),
    figmaFileKey, figmaNodeId, designTokensPath: "design-tokens.json",
    targetModule: rec.targetModule, platforms: rec.platforms,
  };
}

export function applyContract(rec: RequirementRecord, contract = draftContract(specFor(rec))) {
  const scope = specFor(rec).changeScope;
  const design: RequirementTechDesign = {
    changeScope: scope,
    summary: `${rec.title} · ${rec.targetModule} · ${rec.platforms.join(" / ")}`,
    mviStateFields: contract.mviStateFields, mviIntents: contract.mviIntents,
    sharedFiles: [], platformBridges: {},
    analyticsEvents: contract.analyticsEvents.map(name => ({ name, trigger: name, params: [] })),
    subtasks: ["commonMain" as const, ...rec.platforms].map(target => ({
      id: "task-" + target, target, title: target === "commonMain" ? (scope === "tests" ? "共享回归测试" : "共享状态与业务逻辑") : target + " 平台验收", status: "pending",
    })),
    goldenMatrix: expandSlots(rec.platforms, contract.goldenScreenshots),
  };
  const tests: RequirementTestCase[] = contract.reproTestScenarios.map((title, index) => ({
    caseId: `V${rec.revision}-T${index + 1}`, title, layer: "commonTest", platform: "shared", status: "pending",
    suggestedMethods: contract.methodHints && [...new Set(contract.methodHints
      .filter(h => h.scenario === index + 1).map(h => h.method.replace(/\[jvm\]$/, "")))],
  }));
  rec.techDesign = design;
  rec.testCases = tests;
}
