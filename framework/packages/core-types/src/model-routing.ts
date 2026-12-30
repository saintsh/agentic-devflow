import { z } from "zod";

export const modelBudgets = {
  "sol-low": { model: "gpt-6.2-sol", effort: "low" },
  "sol-high": { model: "gpt-6.2-sol", effort: "high" },
  "astra-low": { model: "gpt-6.3-astra", effort: "low" },
  "astra-high": { model: "gpt-6.3-astra", effort: "high" },
} as const;
export const BudgetSchema = z.enum(["sol-low", "sol-high", "astra-low", "astra-high"]);
export type Budget = z.infer<typeof BudgetSchema>;
export const tiers = ["simple", "medium", "complex"] as const;
export type Tier = (typeof tiers)[number];
export const RiskSchema = z.object({ crossRequestIdentity: z.boolean(), asynchronousLifecycle: z.boolean() }).strict();
export type RoutingRisk = z.infer<typeof RiskSchema>;
export function complexity(risk: RoutingRisk): Tier {
  return risk.asynchronousLifecycle ? "complex" : risk.crossRequestIdentity ? "medium" : "simple";
}
const assignment = z.object({ version: z.literal("routing-v1"), risk: RiskSchema, arm: BudgetSchema }).strict();
export const RoutingSchema = z.discriminatedUnion("mode", [
  assignment.extend({ mode: z.literal("experiment") }).strict(),
  assignment.extend({ mode: z.literal("adaptive"), evidence: z.string().regex(/^[a-f0-9]{64}$/) }).strict(),
]);
export type Routing = z.infer<typeof RoutingSchema>;

const hash = z.string().regex(/^[a-f0-9]{64}$/);
const at = z.string().datetime();
const count = z.number().int().min(0).max(1e10);
const attempt = z
  .object({
    receipt: hash,
    policy: hash,
    prompt: hash,
    arm: BudgetSchema,
    period: z.number().int().min(1).max(4),
    observed: z.boolean(),
    started: at,
    finished: at,
    calls: z.union([z.literal(0), z.literal(1)]),
    result: z.enum(["review", "blocked", "execution", "inconclusive"]),
    calibration: z.boolean(),
    interventions: count,
    testsRebuilt: count,
    bundles: z.union([z.literal(0), z.literal(2)]),
    agentMs: count.nullable(),
    usage: z.object({ input: count, cached: count, output: count }).strict().nullable(),
  })
  .strict();
const member = z
  .object({
    module: z.string().regex(/^reference\/[a-z][a-z0-9-]{1,60}$/),
    title: z
      .string()
      .min(1)
      .max(140)
      .regex(/^[\p{L}\p{N} ，。、“”＋（）·-]+$/u),
    risk: RiskSchema,
    baseline: hash,
    contract: hash,
    prompt: hash,
    attempts: z.array(attempt).length(4),
  })
  .strict();
export const RoutingBatchSchema = z
  .object({
    version: z.literal("reference.routing.v1"),
    frozen: hash,
    seal: hash,
    engine: hash,
    head: z.string().regex(/^[0-9a-f]{40}$/),
    tree: hash,
    cli: z.string().regex(/^codex-cli [0-9.]+$/),
    frozenAt: at,
    started: at,
    finished: at,
    members: z.array(member).min(3).max(100),
  })
  .strict();
export const RoutingArchiveSchema = z.object({ batch: RoutingBatchSchema, digest: hash }).strict();
export type RoutingBatch = z.infer<typeof RoutingBatchSchema>;
export type RoutingAttempt = z.infer<typeof attempt>;
export type RoutingTotals = {
  arm: Budget;
  model: string;
  effort: string;
  count: number;
  passed: number;
  metered: number;
  observed: number;
  total: number | null;
  uncached: number | null;
  input: number;
  cached: number;
  output: number;
  elapsedMs: number;
  medianMs: number;
  agentMs: number | null;
  interventions: number;
  calibrated: number;
  errors: number;
};
export type TierDecision = {
  tier: Tier;
  rows: RoutingTotals[];
  candidate: Budget | null;
  selected: Budget;
  reason: "incomplete" | "too-few" | "quality" | "reference" | "qualified";
};
export type RoutingReport = {
  digest: string;
  batch: RoutingBatch;
  totals: RoutingTotals[];
  decisions: TierDecision[];
  reference: Budget;
  minimum: number;
  quality: number;
  matched: RoutingTotals[];
};

export type PairedDecision = {
  tier: Tier;
  evidence: string;
  historicalPairs: number;
  selected: "astra-low" | "astra-high";
  comparison: "astra-low" | "astra-high";
  reason: "unreliable" | "quality" | "cost" | "saves";
};
