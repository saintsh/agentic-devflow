/**
 * Runtime autonomy policy.
 *
 * Effective autonomy is always the most conservative of:
 *   organization grant, module cap, task risk cap, evidence capability,
 *   and recent failure history.
 * Build completion never raises autonomy by itself; only explicit grants do.
 * Irreversible actions (release authorization) always keep a human gate.
 */
export type AutonomyLevel = "L1" | "L2" | "L3" | "L4" | "L5";
export type AutonomyStage =
  | "clarification"
  | "code_review"
  | "design_signoff"
  | "qa_signoff"
  | "integration"
  | "release_prep"
  | "release_authorization";
export type GateMode = "auto" | "sample" | "human";
export type RiskClass = "low" | "standard" | "high" | "sensitive";
export type EvidenceCapability = "complete" | "partial" | "missing";

export interface AutonomyInput {
  organizationMax: AutonomyLevel;
  moduleMax: AutonomyLevel;
  taskRisk: RiskClass;
  evidence: EvidenceCapability;
  consecutiveFailures?: number;
  wrongRelease?: boolean;
}

export interface GateDecision {
  stage: AutonomyStage;
  mode: GateMode;
  reason: string;
}

export interface AutonomyPlan {
  level: AutonomyLevel;
  gates: Record<AutonomyStage, GateDecision>;
  tightenedBy: string[];
}

const RANK: Record<AutonomyLevel, number> = { L1: 1, L2: 2, L3: 3, L4: 4, L5: 5 };
const LEVEL: Record<number, AutonomyLevel> = { 1: "L1", 2: "L2", 3: "L3", 4: "L4", 5: "L5" };
const STAGES: AutonomyStage[] = [
  "clarification",
  "code_review",
  "design_signoff",
  "qa_signoff",
  "integration",
  "release_prep",
  "release_authorization",
];

const RISK_CAP: Record<RiskClass, AutonomyLevel> = {
  low: "L5",
  standard: "L4",
  high: "L2",
  sensitive: "L1",
};
const EVIDENCE_CAP: Record<EvidenceCapability, AutonomyLevel> = {
  complete: "L5",
  partial: "L2",
  missing: "L1",
};

function clamp(level: number): AutonomyLevel {
  return LEVEL[Math.max(1, Math.min(5, level))]!;
}

export function resolveAutonomy(input: AutonomyInput): AutonomyPlan {
  const tightenedBy: string[] = [];
  let level = Math.min(RANK[input.organizationMax], RANK[input.moduleMax]);
  tightenedBy.push("organization-and-module-grant");

  const riskCap = RANK[RISK_CAP[input.taskRisk]];
  if (riskCap < level) { level = riskCap; tightenedBy.push(`risk:${input.taskRisk}`); }

  const evidenceCap = RANK[EVIDENCE_CAP[input.evidence]];
  if (evidenceCap < level) { level = evidenceCap; tightenedBy.push(`evidence:${input.evidence}`); }

  const failures = Math.max(0, input.consecutiveFailures ?? 0);
  if (input.wrongRelease) { level = 1; tightenedBy.push("wrong-release"); }
  else if (failures >= 4) { level = 1; tightenedBy.push(`failures:${failures}`); }
  else if (failures >= 2 && level > 1) { level -= 1; tightenedBy.push(`failures:${failures}`); }

  const effective = clamp(level);
  const gates = {} as Record<AutonomyStage, GateDecision>;
  for (const stage of STAGES) gates[stage] = decide(stage, effective);
  return { level: effective, gates, tightenedBy };
}

function decide(stage: AutonomyStage, level: AutonomyLevel): GateDecision {
  const r = RANK[level];
  if (stage === "release_authorization")
    return { stage, mode: "human", reason: "不可逆动作始终需要人工授权" };
  const mode: GateMode = stage === "clarification"
    ? (r >= 3 ? "auto" : "human")
    : stage === "code_review"
      ? (r >= 4 ? "auto" : r === 3 ? "sample" : "human")
      : stage === "design_signoff"
        ? (r >= 5 ? "auto" : r === 4 ? "sample" : "human")
        : stage === "qa_signoff"
          ? (r >= 4 ? "auto" : r === 3 ? "sample" : "human")
          : stage === "integration"
            ? (r >= 4 ? "auto" : r === 3 ? "sample" : "human")
            : (r >= 4 ? "auto" : r === 3 ? "sample" : "human"); // release_prep
  return { stage, mode, reason: reasonFor(stage, mode, level) };
}

function reasonFor(stage: AutonomyStage, mode: GateMode, level: AutonomyLevel): string {
  if (mode === "auto") return `${level} 授权内自动放行`;
  if (mode === "sample") return `${level} 自动放行并进入抽样复核`;
  return stage === "clarification" ? "需要人工确认需求取舍" : "当前授权等级保留人工签收";
}

/** Deterministic sampling: same seed always yields the same decision. */
export function sampleIncluded(seed: string, rate: number): boolean {
  if (rate <= 0) return false;
  if (rate >= 1) return true;
  let hash = 0x811c9dc5;
  for (let i = 0; i < seed.length; i++) {
    hash ^= seed.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return (hash % 10_000) / 10_000 < rate;
}

/** True when a human gate item for this stage must still be shown. */
export function requiresHumanAttention(plan: AutonomyPlan | undefined, stage: AutonomyStage): boolean {
  if (!plan) return true;
  return plan.gates[stage].mode !== "auto";
}
