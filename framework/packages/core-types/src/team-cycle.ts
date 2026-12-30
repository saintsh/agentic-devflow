import { z } from "zod";

const pin = z.string().regex(/^[0-9a-f]{64}$/);
const key = z.string().regex(/^[a-zA-Z0-9][\w.-]{0,79}$/);
const count = z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER);
const time = z.string().datetime();
const member = z.object({ id: key, module: key, title: z.string().trim().min(1).max(180), registration: pin }).strict();
export const DeliveryGoalSchema = z.object({
  // Basis points allow exact comparisons on small batches, including 9/10 vs 95%.
  firstPassBps: z.number().int().min(1).max(10000),
  maxWallMs: count.positive(),
  maxTokensPerFirst: count.positive(),
}).strict();
export type DeliveryGoal = z.infer<typeof DeliveryGoalSchema>;

export function deliveryVerdict(goal: DeliveryGoal, planned: number, first: number, ms: number, tokens: number | null) {
  const g = DeliveryGoalSchema.parse(goal);
  count.positive().max(100000).parse(planned);
  count.max(planned).parse(first);
  count.parse(ms);
  if (tokens !== null) count.parse(tokens);
  const minimum = Math.ceil(planned * g.firstPassBps / 10000);
  const rate = first >= minimum, elapsed = ms <= g.maxWallMs;
  const cost = tokens !== null && tokens > 0 && first > 0 && BigInt(tokens) <= BigInt(g.maxTokensPerFirst) * BigInt(first);
  return { goal:g, minimum, firstPassRate:first/planned, meetsTarget:rate, passed:{rate,elapsed,cost}, joint:rate && elapsed && cost };
}

const plan = z
  .object({
    id: key,
    platform: pin,
    goal: DeliveryGoalSchema.optional(),
    frozenAt: time,
    identity: z.enum(["isolated", "employees"]),
    window: z.enum(["post-handoff-replay", "team-observation"]),
    members: z.array(member).min(1).max(500),
  })
  .strict();
const outcome = z
  .object({
    id: key,
    registration: pin,
    reqId: key,
    receipt: pin,
    started: time,
    finished: time,
    received: time.nullable(),
    jobs: count,
    calls: count,
    approvals: count,
    takeovers: count,
    manualEdits: count,
    calibrated: z.boolean(),
    retried: z.boolean(),
    recovered: z.boolean(),
    status: z.enum(["delivered", "blocked", "inconclusive", "failed"]),
    stage: z.enum(["queue", "generation", "public", "target", "independent", "rebuild", "receipt"]),
    usage: z.object({ input: count, output: count, cached: count }).strict().nullable(),
  })
  .strict();
const review = z
  .object({
    id: key,
    receipt: pin,
    evidence: pin,
    at: time,
    verdict: z.enum(["pass", "defect", "unknown"]),
    // One stable identifier for each independently confirmed root issue.
    defects: z.array(key).max(500),
  })
  .strict();
export const TeamCycleSchema = z
  .object({
    version: z.literal("team-cycle.v1"),
    plan,
    planPin: pin,
    started: time,
    cutoff: time,
    observedThrough: time,
    results: z.array(outcome).max(500),
    reviews: z.array(review).max(500),
    evidence: pin,
  })
  .strict();
export type TeamCycle = z.infer<typeof TeamCycleSchema>;

export type TeamCycleView = {
  verdict?: ReturnType<typeof deliveryVerdict>;
  id: string;
  identity: TeamCycle["plan"]["identity"];
  window: TeamCycle["plan"]["window"];
  planPin: string;
  cutoff: string;
  observedThrough: string;
  elapsedMs: number;
  planned: number;
  first: number;
  delivered: number;
  received: number;
  interventions: number;
  completedReviews: number;
  unknown: number;
  escaped: number;
  escapedDeliveries: number;
  before: number;
  defectEscapeRate: number | null;
  affectedDeliveryRate: number | null;
  tokens: number | null;
  tokensPerFirst: number | null;
  medianJobMs: number;
  p90JobMs: number;
  medianReceiptMs: number | null;
  rows: {
    id: string;
    title: string;
    module: string;
    status: z.infer<typeof outcome>["status"];
    stage: z.infer<typeof outcome>["stage"];
    first: boolean;
    interventions: number;
    jobMs: number;
    receiptMs: number | null;
    tokens: number | null;
    review: "pass" | "blocked" | "escaped" | "unknown";
    defects: number;
  }[];
};
