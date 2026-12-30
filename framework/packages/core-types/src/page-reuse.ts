import { z } from "zod";
import { EntryReviewSchema, GenerationSchema } from "./entry-validation.js";
import { ReplayReportSchema, ReplayRunId, replayFields } from "./project-replay.js";

const { label, hash, relative, revision } = replayFields;
const target = z.object({
  title: label, scenario: label, requirement: relative.refine(s => s.endsWith(".md")),
  source: relative.refine(s => /^RN\/.+\.ts$/.test(s) && !/\/__|\.(test|spec|d)\./.test(s)),
  symbol: z.string().regex(/^[a-zA-Z_]\w*$/),
  reference: relative.refine(s => /^RN\/(?:.+\/)?__tests__\/[^/]+\.test\.tsx$/.test(s)),
  policy: z.enum(["first", "replace"]),
  // Operator disclosures are kept separate from what the runner can observe.
  interventions: z.array(z.enum(["fixture", "binding", "samples", "rerun"])).max(30),
}).strict();
export type ReuseTarget = z.infer<typeof target>;
export const ReuseMatrixSchema = z.object({
  baseline: ReplayRunId, receiptSha256: hash, adapterSha256: hash,
  targets: z.array(target).min(1).max(8),
}).strict().superRefine(({ targets }, ctx) => {
  for (const key of ["source", "reference"] as const)
    if (new Set(targets.map(t => t[key])).size !== targets.length)
      ctx.addIssue({ code: "custom", message: "复用目标或参考套件重复" });
  if (!targets.some(t => t.policy === "first")) ctx.addIssue({ code: "custom", message: "缺少同策略的跨模块目标" });
});
export type ReuseMatrix = z.infer<typeof ReuseMatrixSchema>;

const versions = z.object({ base: hash, dropPage: hash, appendAll: hash, withinPage: hash.optional() }).strict();
const range = z.number().int().positive();
const edit = z.string().min(1).max(512).regex(/^[^\r\n]+$/);
const site = z.object({
  symbol: target.shape.symbol, first: range, last: range, bodySha256: hash,
  replacements: z.object({ dropPage: edit, appendAll: edit, withinPage: edit.optional() }).strict(),
}).strict().refine(s => s.first <= s.last, "变异范围无效");
export type MutationSite = z.infer<typeof site>;
const problem = z.enum(["equivalent", "invalid", "timeout", "environment"]);
const mutation = z.union([
  ReplayReportSchema.extend({ inconclusive: z.literal(true).optional(), problem: z.never().optional() }).strict(),
  z.object({ problem, tests: z.tuple([]), durationMs: z.number().int().nonnegative(), inconclusive: z.never().optional() }).strict(),
]);
const series = z.object({
  base: ReplayReportSchema, dropPage: mutation, appendAll: mutation, withinPage: mutation.optional(),
}).strict();
export type ReuseSeries = z.infer<typeof series>;
const direct = z.discriminatedUnion("stage", [
  z.object({ stage: z.literal("policy") }).strict(),
  z.object({ stage: z.literal("discovery"), reason: label }).strict(),
  z.object({ stage: z.literal("binding"), reason: label, generation: GenerationSchema }).strict(),
  z.object({ stage: z.literal("review"), generation: GenerationSchema, review: EntryReviewSchema, testSha256: hash }).strict(),
  z.object({ stage: z.literal("executed"), generation: GenerationSchema, review: EntryReviewSchema, testSha256: hash,
    designSha256: hash, event: z.string().regex(/^action[A-Z]\w*$/), reports: series }).strict(),
]);
export type DirectReuse = z.infer<typeof direct>;
const repair = z.object({
  origin: label, method: label, testSha256: hash, targetSha256: hash, line: range, reports: series,
}).strict();
const trial = z.object({
  source: relative, site, repair: repair.optional(), referenceSha256: hash, requirementSha256: hash, versions, existing: series,
  direct, transfer: z.object({ testSha256: hash, reports: series }).strict().optional(),
}).strict();
export type ReuseTrial = z.infer<typeof trial>;
export const ReuseRecordSchema = z.object({
  version: z.literal("m2.6.reuse"), id: ReplayRunId, executedAt: z.string().datetime(), head: revision,
  matrix: ReuseMatrixSchema, matrixSha256: hash,
  control: z.object({
    source: relative, test: relative, testSha256: hash, event: z.string().regex(/^action[A-Z]\w*$/),
    site, previousBodySha256: hash, versions, reports: series,
    cases: z.array(z.object({
      id: z.string().regex(/^[a-z][a-z0-9-]{0,47}$/), dropPage: z.boolean(), appendAll: z.boolean(), withinPage: z.boolean(),
    }).strict()).min(2).max(16),
  }).strict(),
  trials: z.array(trial).min(1).max(8),
}).strict();
export type ReuseRecord = z.infer<typeof ReuseRecordSchema>;
export type ReuseScore = {
  detected: number; total: number; inconclusive: number;
  equivalent: number; invalid: number; timeout: number; environment: number;
};
export interface ReuseReview {
  reuse: ReuseRecord;
  keyFingerprint: string;
  metrics: {
    eligible: number; generated: number; validated: number; modelCalls: number; interventions: number;
    direct: ReuseScore; transfer: ReuseScore; existing: ReuseScore; boundary: ReuseScore;
    repairs: number; strengthened: ReuseScore; criticalPassed: boolean;
    mutationScore: { assessed: number; before: number; after: number; excluded: number };
  };
  result: { qaReady: false; integrationReady: false };
}
