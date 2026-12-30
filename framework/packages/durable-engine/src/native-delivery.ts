import { digest } from "@client-agent-os/verifier-engine";
import { contractKey, escalation } from "./automation.js";
import { DeliveryError, readiness } from "./delivery.js";
import { resolveAutonomy } from "./autonomy.js";
import type { RequirementLifecycleStore, RequirementRecord, RequirementTestCase } from "./requirement-lifecycle.js";

export type DeliveryGrant = {
  planHash: string;
  requestedBy: string;
  startedAt: string;
  stopped?: boolean;
};

// Keep conditions and exceptions on their original lines. The approval covers
// the full text as well as these proposed QA cases. Cases start uncovered.
export function nativeCases(text: string, revision: number): RequirementTestCase[] {
  const cases: string[] = [];
  let inList = false;
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line) {
      inList = false;
      continue;
    }
    if (
      /^#{1,6}\s*(背景|现状|目标|需求|核心要求|业务规则|验收标准|验收要求|验收条件|限制|约束|Acceptance Criteria)\s*[:：]?$/i.test(
        line
      )
    ) {
      inList = false;
      continue;
    }
    const bullet = /^(?:[-*+•]\s+|\d+[、）)]\s*|\d+\.\s+)(?:\[[ xX]\]\s*)?(.+)/.exec(line);
    if (!bullet && inList && /^\s+/.test(raw)) {
      cases[cases.length - 1] += "\n" + line;
      continue;
    }
    inList = !!bullet;
    cases.push(bullet?.[1] ?? line.replace(/^#{1,6}\s+/, ""));
  }
  return [...new Set(cases)].map((title, i) => ({
    caseId: "V" + revision + "-T" + (i + 1),
    title,
    layer: "rn_jest",
    platform: "shared",
    status: "uncovered",
  }));
}

export function prepareNativeContract(rec: RequirementRecord) {
  const flow = rec.clarifications[0]?.id === "RN-FLOW-01";
  rec.techDesign = {
    changeScope: "standard",
    summary: rec.title + (flow ? " · React Native 跨页面流程" : " · React Native 展示规则"),
    mviStateFields: [],
    mviIntents: [],
    sharedFiles: [],
    analyticsEvents: [],
    platformBridges: {},
    goldenMatrix: [],
    subtasks: rec.platforms.map((target) => ({
      id: "task-" + target,
      target,
      title: target + " 端侧验收待授权",
      status: "pending",
    })),
  };
  rec.testCases = nativeCases(rec.clarifications.map((c) => c.answer!).join("\n"), rec.revision);
}

type Update = (id: string, mutate: (r: RequirementRecord) => void) => RequirementRecord;
type Stage =
  | "input"
  | "waiting"
  | "development"
  | "rebuild"
  | "approval"
  | "build"
  | "device"
  | "signoff"
  | "integration"
  | "blocked";
type Step = { stage: Stage; owner: string; detail: string; shadow?: string };
class IntakeError extends DeliveryError {}
const blocked = (detail: string, owner = "研发"): Step => ({ stage: "blocked", owner, detail });
const problem = (e: unknown) => (e instanceof DeliveryError ? e.message : "登记配置或验收证据不可用，请研发核对");

// A delegation can create tickets, never impersonate a reviewer or run a build
// or device. Each step reads durable state, so a lost response needs no new run.
export class NativeDelivery {
  private failures = new Map<string, { parent: string; detail: string }>();
  constructor(private store: RequirementLifecycleStore, private update: Update, private modules: readonly string[]) {}

  private plan(r: RequirementRecord) {
    if (
      !r.targetModule.startsWith("reference/") ||
      !this.modules.includes(r.targetModule) ||
      r.platforms.slice().sort().join() !== "android,ios" ||
      r.figmaUrl ||
      r.figmaFrameName
    )
      throw new DeliveryError("需要已登记的 Reference 双端模块。涉及设计稿或其他平台时需单独评审");
    const reason = escalation(r, this.modules);
    if (reason) throw new DeliveryError(reason);
    const decisions = r.clarifications;
    if (
      decisions.length !== 1 ||
      !["RN-01", "RN-FLOW-01"].includes(decisions[0]!.id) ||
      decisions[0]!.answer !== r.prdMarkdown.trim() ||
      /待确认|待定|待补充|尚未明确|[?？]|\b(?:TODO|TBD|FIXME)\b/i.test(r.title + "\n" + r.prdMarkdown)
    )
      throw new IntakeError("存在待决问题或自定义答案，请先澄清并登记最终业务规则");
    if (!r.testCases.length || r.testCases.length > 200)
      throw new IntakeError("可验收的业务规则数量应在 1 至 200 条之间");
    if (!this.store.tasks.nativeSpec) throw new DeliveryError("缺少独立验收登记");
    const policy = this.store.tasks.nativeSpec(r);
    const auth = this.store.promotions.authority?.(r.targetModule);
    if (!auth || !this.store.promotions.input) throw new DeliveryError("仅支持草稿，需登记独立复建与研发审批身份");
    return digest(["native-delivery-v1", contractKey(r), policy, auth.hash, r.plan?.dependsOn ?? []]);
  }

  private preview(r: RequirementRecord) {
    const copy = {
      ...r,
      clarifications: r.clarifications.map((c) => ({
        ...c,
        status: "confirmed" as const,
        answer: c.answer ?? c.aiRecommendation,
      })),
    };
    if (!copy.techDesign) prepareNativeContract(copy);
    return copy;
  }

  current(r: RequirementRecord) {
    try {
      return !!r.nativeDelivery && !r.nativeDelivery.stopped && r.nativeDelivery.planHash === this.plan(r);
    } catch {
      return false;
    }
  }

  start(id: string, revision: number, planHash: string) {
    return this.update(id, (r) => {
      if (
        r.revision !== revision ||
        this.store.tasks.actor !== "local" ||
        r.automation ||
        r.nativeDelivery ||
        r.candidate ||
        r.activeJob ||
        this.store.tasks.list(id).some((j) => j.revision === revision && j.body.nativeSpec)
      )
        throw new DeliveryError("当前版本已有委托、任务或候选，不能重复派发");
      const proposed = this.preview(r);
      if (this.plan(proposed) !== planHash) throw new DeliveryError("需求、验收计划或授权已变化，请刷新");
      const startedAt = new Date().toISOString(),
        requestedBy = this.store.tasks.actor;
      r.clarifications = proposed.clarifications.map((c) => ({ ...c, updatedAt: c.updatedAt ?? startedAt }));
      r.techDesign = proposed.techDesign;
      r.testCases = proposed.testCases;
      r.nativeDelivery = { planHash, requestedBy, startedAt };
      r.automation = {
        template: "extension",
        driverMode: "native-codex",
        policy: "m1.1",
        requestedBy,
        state: "running",
      };
      r.detail = "已核对登记的需求原文并冻结 " + r.testCases.length + " 条验收规则";
      this.store.tasks.record(r, "native_delegated", r.detail + " · " + planHash);
    });
  }

  stop(id: string, revision: number, planHash: string) {
    return this.update(id, (r) => {
      if (
        !r.nativeDelivery ||
        this.store.tasks.actor !== r.nativeDelivery.requestedBy ||
        r.revision !== revision ||
        planHash !== r.nativeDelivery.planHash
      )
        throw new DeliveryError("委托版本已变化，请刷新");
      r.nativeDelivery.stopped = true;
      if (r.automation) r.automation.state = "cancelled";
      this.store.tasks.record(r, "native_stopped", "停止自动登记后续任务，已签发的独立轮次单独管理");
    });
  }

  private parent(r: RequirementRecord) {
    const state = r.candidate?.platformReview;
    return digest([
      r.nativeDelivery?.planHash,
      r.candidate?.id,
      state?.round.attemptId,
      state?.receiptHash,
      state?.device?.round.deviceAttemptId,
      r.nativeRepair?.jobId,
    ]);
  }

  private next(r: RequirementRecord): Step {
    const ready = readiness(r),
      c = r.candidate,
      delivery = r.nativeDelivery!;
    if (ready.readyForIntegration)
      return { stage: "integration", owner: "版本负责人", detail: "需求可集成，版本回归与发布仍需单独判定" };
    if (delivery.stopped) return blocked("本版委托已停止，已签发的轮次单独管理");
    if (r.automation && r.automation.state !== "running") return blocked("自动推进已暂停，请恢复派发");
    if (!this.current(r)) return blocked("范围、验收配置或授权已变化，请核对当前版本");
    const deps = this.store.tasks.dependencies(r);
    if (deps.length) return { stage: "waiting", owner: "上游需求", detail: "等待可集成 · " + deps.join("、") };
    const failure = this.failures.get(r.reqId);
    const issue = failure?.parent === this.parent(r) ? failure.detail : undefined;
    if (!c || r.nativeRepair) {
      const tasks = this.store.tasks.list(r.reqId).filter((j) => j.revision === r.revision);
      const job = tasks.find(
        (j) => j.body.nativeSpec && (r.nativeRepair ? j.jobId === r.nativeRepair.jobId : j.action === "dev")
      );
      if (!job) {
        const stopped = tasks.find(
          (j, i) =>
            j.kind === "preparation" &&
            tasks.findIndex((t) => t.key === j.key) === i &&
            !["queued", "running", "completed"].includes(j.status)
        );
        if (stopped) return blocked(stopped.error ?? "前置任务未完成，请核对任务记录");
        const reason = this.store.tasks.blocker(r);
        if (reason) return blocked(reason);
      }
      if (!job || ["queued", "running"].includes(job.status))
        return {
          stage: "development",
          owner: "平台",
          detail: job ? "隔离开发与独立验收" : "准备影响范围、展示状态和业务用例",
        };
      const outcome = this.store.tasks.result(job.jobId) as { status?: string } | undefined;
      if (job.status !== "completed" || outcome?.status !== "review")
        return blocked(job.error ?? job.summary ?? "执行未完成");
      const p = this.store.promotions.latest(job.jobId);
      if (!p && issue) return blocked(issue);
      if (p && (p.phase === "failed" || Date.parse(p.ticket.expiresAt) <= Date.now()))
        return blocked("复建失败或过期，请核实后重新申请");
      if (p?.phase === "verified") {
        // Simulation only. No shadow decision writes a review or grants permission.
        const shadow = resolveAutonomy({
          organizationMax: "L3",
          moduleMax: "L3",
          taskRisk: "low",
          evidence: "complete",
        });
        return {
          stage: "approval",
          owner: "研发",
          detail: "签名回执已核验，请审查当前候选",
          shadow: shadow.gates.code_review.reason,
        };
      }
      return { stage: "rebuild", owner: "独立验证器", detail: p ? "等待独立复建回执" : "等待登记独立复建" };
    }
    if (!ready.codeVerified) return blocked(r.detail);
    const state = c.platformReview;
    if (!state) return blocked(issue ?? "需要登记端侧验收，请核对独立 CI 公钥和本模块的双端构建配置");
    if (state.problem) return blocked(state.problem);
    if (!state.receiptHash) return { stage: "build", owner: "构建执行器", detail: "等待双端安装包和签名回执" };
    if (c.checks.some((x) => !x.packageVerified)) return blocked("安装包未通过核验，请检查端侧回执");
    const d = state.device;
    if (d?.problem) return blocked(d.problem);
    if (!ready.readyForQa) {
      if (!d) return blocked(issue ?? "请核对真机信任配置并登记原包设备验收");
      if (d.round.execution.mode !== "physical")
        return blocked("当前只登记了无设备预检，仍需真机信任配置与单独执行授权");
      if (d.receiptHash) return blocked("双端真机冒烟未全部通过，请核对观测证据");
      return { stage: "device", owner: "设备执行器", detail: "真机任务已登记，等待单独授权执行与运行回执" };
    }
    const roles = [
      c.checks.some((x) => !x.visualPassed) && "设计",
      c.checks.some((x) => x.status !== "PASSED") && "QA",
    ].filter(Boolean);
    return {
      stage: "signoff",
      owner: roles.join("、") || "研发",
      detail: "双端真机已通过，当前签收 " + (r.nativeReviews?.length ?? 0) + "/4",
    };
  }

  view(r: RequirementRecord) {
    const proposed = this.preview(r);
    let planHash: string | undefined, status: Step;
    try {
      if (r.nativeDelivery) status = this.next(r);
      else if (
        r.candidate ||
        r.automation ||
        this.store.tasks.list(r.reqId).some((t) => t.revision === r.revision && t.body.nativeSpec)
      )
        return;
      else {
        planHash = this.plan(proposed);
        status = { stage: "input", owner: "平台", detail: "与已登记的业务规则一致，可委托本版自动推进" };
      }
    } catch (e) {
      const detail = problem(e);
      status = blocked(detail, e instanceof IntakeError ? "产品" : "研发");
    }
    const registration =
      !r.nativeDelivery && !planHash
        ? {
            module: r.targetModule,
            requirement: digest([proposed.title, proposed.prdMarkdown, proposed.clarifications.map((c) => c.answer)]),
            platforms: r.platforms,
            revision: r.revision,
          }
        : undefined;
    return {
      ...status,
      registration,
      planHash: r.nativeDelivery?.planHash ?? planHash,
      active: !!r.nativeDelivery && !r.nativeDelivery.stopped,
      cases: proposed.testCases.map(({ caseId, title }) => ({ caseId, title })),
    };
  }

  // Called after the triggering transaction commits, and once on restart.
  // Only ever create the first ticket for each parent. Never replace a failed,
  // expired, partially executed, or independently superseded attempt.
  advance(id: string) {
    let parent: string | undefined;
    try {
      const r = this.store.getRequirement(id);
      if (
        !r?.nativeDelivery ||
        !this.current(r) ||
        (r.automation && r.automation.state !== "running") ||
        this.store.tasks.dependencies(r).length
      )
        return;
      parent = this.parent(r);
      this.failures.delete(id);
      this.store.tasks.as("native-delivery", () => {
        if (!r.candidate || r.nativeRepair) {
          const job = this.store.tasks
            .list(id)
            .find(
              (j) =>
                j.revision === r.revision &&
                j.body.nativeSpec &&
                (r.nativeRepair ? j.jobId === r.nativeRepair.jobId : j.action === "dev" && j.automatic)
            );
          if (!job || job.status !== "completed" || this.store.promotions.latest(job.jobId)) return;
          const outcome = this.store.tasks.result(job.jobId) as { status?: string; hash?: string } | undefined;
          if (outcome?.status !== "review" || !outcome.hash || !this.store.tasks.nativeDeliveryReceipt(job)) return;
          this.store.promotions.request(job.jobId, r.revision, outcome.hash);
          return;
        }
        const c = r.candidate,
          state = c.platformReview;
        if (!c.native || !c.manifestHash || !readiness(r).codeVerified || state?.problem) return;
        const selected = { revision: r.revision, candidateId: c.id, manifestHash: c.manifestHash };
        if (!state) this.store.openPlatformRound(id, { ...selected, previousAttemptId: null });
        else if (
          state.runner === "reference-local-build-v1" &&
          state.receiptHash &&
          !state.device &&
          c.checks.length === 2 &&
          c.checks.every((x) => x.packageVerified)
        ) {
          this.store.openDeviceRound(id, {
            ...selected,
            attemptId: state.round.attemptId,
            buildReceiptHash: state.receiptHash,
            previousDeviceAttemptId: null,
          });
        }
      });
    } catch (e) {
      // The parent has already committed. Never report a failed parent or repeat
      // its side effects just because next-step registration was unavailable.
      if (parent) this.failures.set(id, { parent, detail: problem(e) });
      else console.error("Cannot read delivery state", id, problem(e));
    }
  }
}
