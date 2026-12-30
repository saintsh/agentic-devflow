import { PlatformTargetSchema, ReplaySchema, type EvidenceCard, type PlatformTarget } from "@client-agent-os/core-types";
import {
  DeliveryError, computeReleaseReadiness, templates, type Automation, type RequirementLifecycleStore,
  type RequirementRecord, type WorkflowRuntimeContext,
} from "@client-agent-os/durable-engine";

type Runtime = () => WorkflowRuntimeContext;

export async function dispatchRequirement(
  store: RequirementLifecycleStore, path: string, body: Record<string, unknown>, runtime: Runtime, artifactsDir: string,
  defaultPlatforms?: PlatformTarget[],
) {
  const [id, ...rest] = path.split("/").filter(Boolean).map(decodeURIComponent);
  const action = rest.join("/");
  const text = (name: string) => typeof body[name] === "string" ? body[name].trim() : "";
  const result = (requirement: RequirementRecord, extra: { card?: EvidenceCard; issue?: unknown; bug?: unknown } = {}) =>
    ({ ...extra, requirement: { ...requirement, readiness: computeReleaseReadiness(requirement) } });
  if (!id) {
    return result(store.createRequirement({
      title: text("title"), prdMarkdown: text("prdMarkdown"), figmaUrl: text("figmaUrl"),
      figmaFrameName: text("figmaFrameName"), targetModule: text("targetModule"),
      platforms: Array.isArray(body.platforms) ? body.platforms.map(p => PlatformTargetSchema.parse(p)) : defaultPlatforms,
    }));
  }

  const base = store.getRequirement(id);
  if (!base) throw new DeliveryError("需求不存在", 404);
  if (body.revision !== undefined && body.revision !== base.revision) throw new DeliveryError("需求已变更，请刷新");
  const candidateId = text("candidateId");
  if (candidateId && base.candidate?.id !== candidateId) throw new DeliveryError("当前候选已变化，请刷新");
  const auto = (): Automation => {
    if (base.targetModule.startsWith("reference/")) {
      if (action !== "automation" || body.driverMode !== "native-codex") throw new DeliveryError("原生草稿需要明确委托");
    } else runtime();
    const template = body.template ?? "extension";
    if (!templates.some(t => t === template)) throw new DeliveryError("无效的工作流模板", 400);
    return { template: template as Automation["template"], policy: "m1.1", state: "running",
      driverMode: text("driverMode") || "mock-triad", requestedBy: store.tasks.actor };
  };
  if (action === "automation") return result(store.automation(id, Number(body.revision), text("command"),
    body.command === "start" ? auto() : undefined, body.plan));
  if (action === "plan") return result(store.planIteration(id, body));
  if (action === "revision") return result(store.revise(id, Number(body.revision), {
    prdMarkdown: text("prdMarkdown"), figmaUrl: body.figmaUrl === undefined ? base.figmaUrl : text("figmaUrl"),
    figmaFrameName: body.figmaFrameName === undefined ? base.figmaFrameName : text("figmaFrameName"),
  }));
  const develop = async () => {
    if (base.targetModule.startsWith("reference/")) throw new DeliveryError("原生草稿必须经任务队列执行");
    const { requirement, card } = await store.executeKmpDevAndReview(id, runtime());
    return result(requirement, { card });
  };
  if (action === "clarify" || /^clarifications\/[^/]+$/.test(action)) {
    if (body.answers && (typeof body.answers !== "object" || Array.isArray(body.answers) ||
        Object.values(body.answers).some(v => typeof v !== "string"))) throw new DeliveryError("无效的澄清结果", 400);
    const automation = body.autoAdvance === true && !base.automation ? auto() : undefined;
    const updated = action === "clarify"
      ? store.confirmClarifications(id, body.answers as Record<string, string> | undefined, automation, body.plan)
      : store.updateClarification(id, rest[1]!, text("answer"), body.confirm !== false, automation);
    if (body.autoDevelop === true && !updated.automation && updated.techDesign && (!base.techDesign || updated.revision !== base.revision)) {
      return develop();
    }
    return result(updated);
  }
  if (action === "dev") return develop();
  if (action === "verification-plan") {
    if (body.draftAttempt !== undefined && (!base.candidate?.regression || body.draftAttempt !== base.candidate.regression.attemptId))
      throw new DeliveryError("方法映射草案已过期，请重新核对当前诊断轮次");
    return result(store.freezeVerificationPlan(id, candidateId, body.plan, body.draftHash, body.draftAttempt));
  }
  const attemptId = text("attemptId");
  if (action === "qa/run-tests") {
    if (!candidateId) throw new DeliveryError("请指定候选版本", 400);
    return result(await store.runQaTestSuite(id, artifactsDir, attemptId));
  }
  if (action === "approve") return result(store.approveCandidate(id, candidateId, attemptId));
  const replay = body.replay && store.tasks.current ? ReplaySchema.parse(body.replay) : undefined;
  if ((action === "ui-issues" || action === "qa/bugs" || /\/(?:reject|rd-resolve)$/.test(action)) &&
      base.candidate && !base.candidate.simulated &&
      (candidateId !== base.candidate.id || (base.candidate.attemptId ?? "") !== attemptId))
    throw new DeliveryError("请提供当前候选及验收轮次");
  if (action === "ui-issues") {
    if (![body.pinX ?? 50, body.pinY ?? 50].every(v => typeof v === "number" && v >= 0 && v <= 100))
      throw new DeliveryError("标注坐标超出范围", 400);
    const payload = await store.submitAndAutoFixUiIssue(id, {
      platform: PlatformTargetSchema.parse(body.platform), replay, slotId: text("slotId") || undefined, note: text("note"),
      theme: body.theme === "dark" ? "dark" : "light", fontScale: Number(body.fontScale ?? 1),
      pinX: Number(body.pinX ?? 50), pinY: Number(body.pinY ?? 50),
    }, runtime());
    return result(payload.requirement, payload);
  }
  if (action === "qa/bugs") {
    if (!text("title")) throw new DeliveryError("请填写问题标题", 400);
    const payload = await store.submitAndAutoFixQaBug(id, {
      platform: PlatformTargetSchema.parse(body.platform), replay, title: text("title"), description: text("description"),
      severity: body.severity === "P0" || body.severity === "P2" ? body.severity : "P1",
    }, runtime());
    return result(payload.requirement, payload);
  }
  const match = /^(ui-issues|qa\/bugs)\/([^/]+)\/(accept|close|reject|rd-resolve)$/.exec(action);
  if (match) {
    const ui = match[1] === "ui-issues";
    const ref = match[2]!;
    const op = match[3]!;
    if (ui !== ref.startsWith("UI-")) throw new DeliveryError("问题类型不匹配", 400);
    if (ui && op === "accept") return result(store.acceptUiIssue(id, ref, candidateId, attemptId));
    if (!ui && op === "close") return result(store.verifyAndCloseQaBug(id, ref, candidateId, attemptId));
    if (op === "reject" || op === "rd-resolve") {
      const rd = op === "rd-resolve";
      const note = text(rd ? "rdSummary" : "feedback");
      if (!note) throw new DeliveryError("请填写处理意见，系统将重新执行验证", 400);
      const payload = ui
        ? await store.rejectAndRefixUiIssue(id, ref, note, runtime(), rd)
        : await store.rejectAndRefixQaBug(id, ref, note, runtime(), rd);
      return result(payload.requirement, payload);
    }
  }
  throw new DeliveryError("未找到这个操作", 404);
}
