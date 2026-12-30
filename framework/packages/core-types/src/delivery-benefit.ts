import { z } from "zod";

const hash = z.string().regex(/^[0-9a-f]{64}$/);
const count = z.number().int().min(0).max(1e10);
const usage = z.object({ input: count, cached: count, output: count }).strict();
const run = z
  .object({
    receipt: hash,
    prompt: hash,
    started: z.string().datetime(),
    finished: z.string().datetime(),
    calls: z.union([z.literal(0), z.literal(1)]),
    agentMs: count.nullable(),
    usage: usage.nullable(),
    interventions: count,
    calibration: z.boolean(),
    scopeRejected: z.boolean(),
    originalRuntimeErrors: count,
    // The workbench only grants review after the public, blind and physical gates.
    result: z.enum(["review", "blocked", "inconclusive", "execution"]),
    source: z.enum(["pass", "fail", "unknown"]),
    tests: z.enum(["pass", "fail", "unknown"]),
    historical: z.enum(["pass", "assertion", "unknown"]),
    testsRebuilt: count,
    bundles: z.union([z.literal(0), z.literal(2)]),
  })
  .strict();

const pair = z
  .object({
    module: z.string().regex(/^reference\/[a-z][a-z0-9-]{1,60}$/),
    title: z
      .string()
      .min(1)
      .max(140)
      .regex(/^[\p{L}\p{N} ，。、“”＋（）·-]+$/u),
    contract: hash,
    baseline: hash,
    anchor: hash,
    previous: hash,
    first: z.enum(["on", "off"]),
    citations: z
      .array(z.object({ id: z.string().regex(/^requirement\/[a-z0-9-]+$/), fingerprint: hash }).strict())
      .max(3),
    off: run,
    on: run,
  })
  .strict();

export const BenefitBatchSchema = z
  .object({
    version: z.literal("reference.benefit.v1"),
    frozen: hash,
    seal: hash,
    engine: hash,
    head: z.string().regex(/^[0-9a-f]{40}$/),
    tree: hash,
    knowledge: hash,
    revision: count,
    cli: z.string().regex(/^codex-cli [0-9.]+$/),
    frozenAt: z.string().datetime(),
    started: z.string().datetime(),
    finished: z.string().datetime(),
    size: z.number().int().min(2).max(100),
    pairs: z.array(pair).min(2).max(100),
  })
  .strict();
export const BenefitArchiveSchema = z.object({ batch: BenefitBatchSchema, digest: hash }).strict();
export type BenefitRun = z.infer<typeof run>;
export type BenefitPair = z.infer<typeof pair>;
export type BenefitBatch = z.infer<typeof BenefitBatchSchema>;
export type BenefitArchive = z.infer<typeof BenefitArchiveSchema>;

type BenefitCost = {
  count: number;
  metered: number;
  input: number;
  cached: number;
  output: number;
  total: number | null;
  uncached: number | null;
  agentMs: number | null;
  elapsedMs: number;
  meanMs: number | null;
  medianMs: number | null;
};
type BenefitArm = BenefitCost & {
  first: number;
  rate: number | null;
  review: number;
  adjusted: number;
  executions: number;
  calls: number;
  interventions: number;
  graded: number;
  repeated: number;
  recurrence: number | null;
  recurrenceBounds: readonly [number | null, number | null];
  evidenceGaps: number;
  testReview: number;
  sourcePassed: number;
  testsPassed: number;
  rebuilt: number;
  bundles: number;
};
type Comparison = {
  off: BenefitArm;
  on: BenefitArm;
  offFirst: number;
  both: number;
  gained: number;
  lost: number;
  neither: number;
  commonDelivery: { off: BenefitCost; on: BenefitCost };
  delta: {
    rate: number | null;
    total: number | null;
    meanMs: number | null;
    recurrence: number | null;
    comparable: number;
    interventions: number;
  };
};
export type BenefitIssue = "recurrence" | "source" | "tests" | "evidence" | "manual" | "gate" | "scope" | "runtime";
export type BenefitReport = BenefitArchive & {
  all: Comparison;
  hits: Comparison;
  misses: Comparison;
  wallMs: number;
  reviews: { module: string; issues: BenefitIssue[] }[];
};
