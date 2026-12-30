import { withCallCounters } from "@client-agent-os/verifier-engine/native";
import { readFileSync, realpathSync } from "node:fs";
import {
  GrantSchema,
  NativeFlowSchema,
  complexity,
  type EnterpriseAuthority,
  type Grant,
  type GrantRule,
  type NativeFlow,
  type RoutingReport,
} from "@client-agent-os/core-types";
import { pairedDecision, scheduleModel } from "@client-agent-os/context-memory";
import { DeliveryError, type GovernanceHost, type RequirementLifecycleStore } from "@client-agent-os/durable-engine";
import { digest, sha256 } from "@client-agent-os/verifier-engine";
import type { FlowReport } from "@client-agent-os/verifier-engine/native";
import { dispatchableFlowPlan, flowPolicy, preflightSummary } from "./native-flow.js";
import { readReplayFile } from "./quality-replay.js";

export function scopeOf(profile: NativeFlow) {
  const { governance, observations, routing, ...plain } = profile;
  if (observations === "jest-read-v5" || observations === "jest-read-v6" || observations === "jest-read-v7") {
    plain.units = plain.units.map(({ callCounters, firstArguments, semantics, ...unit }) => unit);
  }
  return digest(plain);
}
// Complexity chooses a route. A model cannot choose the business risk or
// elevate the stage. Candidate trials require an explicit low-risk grant.
export function chooseRoute(report: RoutingReport, rule: GrantRule) {
  const adaptive = scheduleModel(rule.complexity, report);
  if (!rule.pilotCandidate) return adaptive;
  if (typeof rule.pilotCandidate === "object") {
    if (rule.risk !== "low" || rule.capability !== "complete" || rule.max !== "L4" || rule.sampleRate !== 0)
      throw new DeliveryError("预算配对仅限明确登记的低风险免审批试验", 403);
    const decision = pairedDecision(rule.complexity, report);
    const arm = rule.pilotCandidate.role === "scheduled" ? decision.selected : decision.comparison;
    return { version: "routing-v1", mode: "experiment", risk: rule.complexity, arm } as const;
  }
  const decision = report.decisions.find((d) => d.tier === complexity(rule.complexity));
  if (rule.risk !== "low" || rule.capability !== "complete" || !decision?.candidate)
    throw new DeliveryError("该模块不能试用候选模型", 403);
  return { version: "routing-v1", mode: "experiment", risk: rule.complexity, arm: decision.candidate } as const;
}
export function governedProfile(profile: NativeFlow, policy: Grant, report: RoutingReport) {
  const rule = policy.rules.find((r) => r.module === profile.module);
  if (!rule || rule.scope !== scopeOf(profile) || policy.archive !== report.digest)
    throw new DeliveryError("策略未登记该需求、工程基线或调度归档", 403);
  const observations = (typeof rule.pilotCandidate === "object" && rule.pilotCandidate.verification) || "jest-read-v3";
  return NativeFlowSchema.parse({
    ...profile,
    ...(observations === "jest-read-v5" || observations === "jest-read-v6" || observations === "jest-read-v7" ? { units: withCallCounters(profile, observations !== "jest-read-v5", observations === "jest-read-v7") } : {}),
    observations,
    routing: chooseRoute(report, rule),
    governance: digest(policy),
  });
}

export function installGovernance(
  store: RequirementLifecycleStore,
  profile?: NativeFlow,
  config?: string,
  report?: RoutingReport,
  archive?: string,
  identity?: EnterpriseAuthority
) {
  if (!identity && store.tasks.governance.enterpriseEnrolled())
    throw new DeliveryError("禁止移除已登记的企业身份", 403);
  if (!config && !profile?.governance && !identity) return;
  if (!config || !profile?.governance || !profile.routing || !archive || !report)
    throw new DeliveryError("缺少受管配置或调度归档", 403);
  if (identity && !store.tasks.governance.enterpriseEnrolled() && store.listRequirements(1).length)
    throw new DeliveryError("首次登记请使用独立的空工作台", 403);
  const files = [config, archive].map((p) => realpathSync(p));
  if (files.some((file) => file.startsWith(profile.repo + "/")))
    throw new DeliveryError("审批配置不能位于可读业务工程内", 403);
  const fingerprint = () => digest(files.map((p) => sha256(readFileSync(p))));
  const frozen = fingerprint();
  const raw = readReplayFile(config) as { grant: unknown; proof?: FlowReport };
  const policy = GrantSchema.parse(raw.grant);
  if (policy.identity !== identity?.pin) throw new DeliveryError("企业目录与授权凭证不一致", 403);
  if (digest(governedProfile(profile, policy, report)) !== digest(profile))
    throw new DeliveryError("调度或授权摘要不匹配", 403);
  const rule = policy.rules.find((r) => r.module === profile.module)!;
  const evidence = raw.proof;
  if (
    rule.capability === "missing"
      ? rule.proof || evidence
      : !evidence || digest(evidence) !== rule.proof || !dispatchableFlowPlan(profile, evidence)
  )
    throw new DeliveryError("登记的宿主证据缺失或无效", 403);
  const spec = flowPolicy(profile);
  const host: GovernanceHost = {
    policy,
    identity,
    rule,
    spec,
    budget: profile.routing.arm,
    validate(r) {
      try {
        return fingerprint() === frozen && store.tasks.nativeSpec?.(r) === spec;
      } catch {
        return false;
      }
    },
    verifyPlan(raw) {
      const plan = raw as { cli: string; policy: string; maxTurns: number; maxSeconds: number; preflight: unknown };
      return (
        !!evidence &&
        plan?.cli === report.batch.cli &&
        plan.policy === spec &&
        plan.maxTurns === 1 &&
        plan.maxSeconds === 420 &&
        digest(plan.preflight) === digest(preflightSummary(evidence.preflight, evidence.trust, evidence.contract))
      );
    },
  };
  store.tasks.transaction(() => store.tasks.governance.install(host));
  return {
    module: rule.module,
    registeredBaseline() {
      if (!identity || !evidence || !rule.proof || rule.risk !== "low" || rule.max !== "L4" ||
        rule.capability !== "complete" || typeof rule.pilotCandidate !== "object" ||
        rule.pilotCandidate.role !== "scheduled" || profile.observations !== "jest-read-v7") return;
      if (frozen !== fingerprint()) throw new DeliveryError("派发前授权依据已变化", 403);
      return { policy: digest(policy), hash: rule.proof, proof: evidence };
    },
    ...(typeof rule.pilotCandidate === "object"
      ? { budgetStudy: { ...pairedDecision(rule.complexity, report), role: rule.pilotCandidate.role } }
      : {}),
    handle: (id: string, input?: unknown, authorization?: string) =>
      store.tasks.transaction(() => {
        const r = store.getRequirement(id);
        if (!r || r.targetModule !== rule.module) throw new DeliveryError("模块未登记", 404);
        return input === undefined
          ? store.tasks.governance.view(r)
          : store.tasks.governance.review(r, input, authorization);
      }),
  };
}
