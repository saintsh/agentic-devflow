import { z } from "zod";
import { DiscoverySchema, ChildCountBindingSchema } from "./requirement-discovery.js";
import { ReplayReportSchema, ReplayRunId, replayFields } from "./project-replay.js";

const { label, hash, relative } = replayFields;
const count = z.number().int().nonnegative();
export const GenerationSchema = z.object({
  durationMs: count, inputTokens: count.optional(), outputTokens: count.optional(),
}).strict();
export const AuditDecisionSchema = z.object({
  verdict: z.enum(["pass", "changes_requested"]), summary: label, risks: z.array(label).max(6),
}).strict();

export const EntryRouteSchema = z.object({
  source: relative, line: count.positive(), component: label, handler: label,
  event: z.string().regex(/^(on[A-Z]\w*|action[A-Z]\w*|unmount|render[A-Z]\w*)$/), eventLine: count.positive(),
  control: label, sha256: hash,
}).strict();
export type EntryRoute = z.infer<typeof EntryRouteSchema>;
const host = z.object({ component: label, source: relative, line: count.positive(), sha256: hash }).strict();
export const EntryTraceSchema = z.object({
  routes: z.array(EntryRouteSchema).min(1).max(16), hosts: z.array(host).max(32),
}).strict();
export type EntryTrace = z.infer<typeof EntryTraceSchema>;

// Only literal strings, booleans and lists may cross from the model into the reviewed test adapter.
const scalar = z.string().max(200);
export const EntrySampleSchema = z.object({
  id: z.string().regex(/^[a-z][a-z0-9-]{0,47}$/), title: label,
  before: z.enum(["failed", "passed"]),
  data: z.record(z.string().regex(/^[a-z][a-zA-Z0-9_]{0,39}$/).refine(k => k !== "constructor"),
    z.union([scalar, z.boolean(), z.array(scalar).max(32)])),
}).strict();
const sampleList = z.array(EntrySampleSchema).min(2).max(16);
export const EntrySamplesSchema = z.object({ samples: sampleList }).strict()
  .refine(({ samples }) => new Set(samples.map(s => s.id)).size === samples.length &&
    samples.some(s => s.before === "failed") && samples.some(s => s.before === "passed") &&
    samples.every(s => Object.keys(s.data).length > 0), "入口数据必须包含复现与对照，ID 不可重复");
export type EntrySample = z.infer<typeof EntrySampleSchema>;

const preserved = z.object({ path: relative, sha256: hash }).strict();
const priorReceipt = z.object({
  run: ReplayRunId, receiptSha256: hash, fingerprint: hash,
  sources: z.array(preserved).min(1).max(2), test: preserved,
  android: hash, ios: hash,
}).strict();
export const PreviousChangeSchema = priorReceipt.extend({
  ancestors: z.array(priorReceipt).min(1).max(7).optional(),
}).strict();
export type PreviousChange = z.infer<typeof PreviousChangeSchema>;

export function priorChanges(previous?: PreviousChange) {
  if (!previous) return [];
  const { ancestors = [], ...latest } = previous;
  return [...ancestors, latest];
}

// Explicitly scoped memoized props, optionally passed through a single exported helper.
export const EntryBindingSchema = z.object({
  component: relative, prop: z.string().regex(/^[a-z]\w*$/),
  via: z.object({ source: relative, symbol: z.string().regex(/^[A-Za-z_]\w*$/) }).strict().optional(),
}).strict();
export type EntryBinding = z.infer<typeof EntryBindingSchema>;
export const LearningPolicySchema = z.object({
  contract: z.string().min(1).max(1800), reviewBaseline: z.boolean(),
}).strict();
const suiteStamp = z.object({ testSha256: hash, bytes: count.positive().max(24 * 1024) }).strict();
const seed = LearningPolicySchema.merge(suiteStamp).extend({
  samples: sampleList,
}).strict();
export const EntryCounterexampleSchema = EntrySampleSchema.omit({ before: true }).strict();
export const PromotionSchema = suiteStamp.extend({
  targetSha256: hash, decisionSha256: hash, sample: EntrySampleSchema, usage: GenerationSchema,
  replay: ReplayReportSchema,
}).strict();
export type Promotion = z.infer<typeof PromotionSchema>;
export const EntryReviewSchema = z.object({ usage: GenerationSchema, decision: AuditDecisionSchema }).strict();
export const BaselineReviewSchema = z.object({
  red: ReplayReportSchema, review: EntryReviewSchema, promotion: PromotionSchema.optional(),
}).strict();

// Only symbol names cross from the adapter designer. Imports, mock bodies, assertions
// and challenge implementations are owned by the local compiler.
const member = z.string().regex(/^[A-Za-z_]\w{0,79}$/).refine(s =>
  !["__proto__", "constructor", "prototype"].includes(s));
export const PageAdapterSchema = z.object({
  hook: member, action: member, collection: member, list: member, loadOwner: member,
  owner: member, factory: member, identity: member, payload: member,
}).strict();
export type PageAdapter = z.infer<typeof PageAdapterSchema>;
const challenge = z.object({ sourceSha256: hash, report: ReplayReportSchema }).strict();
export const AdapterEvidenceSchema = z.object({
  kind: z.literal("paged-hook-v1"), generation: GenerationSchema, design: PageAdapterSchema, reference: preserved,
  review: EntryReviewSchema, reviewedSha256: hash, baseSha256: hash,
  original: ReplayReportSchema, dropPage: challenge, appendAll: challenge,
}).strict();
export type AdapterEvidence = z.infer<typeof AdapterEvidenceSchema>;

const discovered = z.object({
  kind: z.literal("child-count-v1"), discovery: DiscoverySchema, design: ChildCountBindingSchema,
  refreshSnapshot: z.literal("distinct").optional(),
  search: GenerationSchema, select: GenerationSchema, bind: GenerationSchema,
  review: EntryReviewSchema, reviewedSha256: hash, baseSha256: hash, original: ReplayReportSchema,
  neverIncrement: challenge, previewLength: challenge,
}).strict();

export const EntryEvidenceSchema = z.object({
  trace: EntryTraceSchema, harnessSha256: hash, samplesSha256: hash, generation: GenerationSchema,
  previous: PreviousChangeSchema.optional(), binding: EntryBindingSchema.optional(), learning: seed.optional(),
  adapter: AdapterEvidenceSchema.optional(), discovered: discovered.optional(),
}).strict();
export const ChangeAttemptSchema = z.object({
  negativeControl: z.literal(true).optional(),
  candidateSha256: hash, generation: GenerationSchema, tests: ReplayReportSchema,
  regression: ReplayReportSchema.optional(),
  review: EntryReviewSchema.optional(), promotion: PromotionSchema.optional(),
}).strict();
export type ChangeAttempt = z.infer<typeof ChangeAttemptSchema>;
