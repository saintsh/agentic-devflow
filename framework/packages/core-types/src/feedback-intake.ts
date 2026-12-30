import { z } from "zod";

// Only reviewed paraphrases are admissible. This is a second check, not an anonymizer.
const prose = (max: number) =>
  z
    .string()
    .trim()
    .max(max)
    .refine(
      (s) =>
        !/[\p{Cc}\p{Cf}@<>]|(?:https?:|www\.|(?:\+?\d[-. ()]*){7,}|\b[a-f0-9]{24,}\b|(?:\/Users\/|\/home\/))/iu.test(
          s.normalize("NFKC")
        ),
      "需要重新脱敏"
    );
const text = (max: number) => prose(max).refine((s) => s.length >= 2);
const hash = z.string().regex(/^[\da-f]{64}$/);
const id = z.string().regex(/^F\d{2,4}$/);
const ref = z.string().regex(/^[a-z][a-z0-9-]{1,48}$/);
const platform = z.enum(["android", "ios", "unknown"]);
const version = z
  .string()
  .regex(/^\d{1,3}\.\d{1,3}\.\d{1,3}$/)
  .nullable();
const ids = z.array(id).min(1).max(100);

const row = z
  .object({
    id,
    token: hash,
    source: z.enum(["store", "case", "probe"]),
    day: z.string().date().nullable(),
    version,
    platform,
    market: z
      .string()
      .regex(/^[A-Z]{2}$/)
      .nullable(),
    stars: z.number().int().min(1).max(5).nullable(),
    summary: text(400),
  })
  .strict();
const reference = z
  .object({
    ref,
    kind: z.enum(["requirement", "incident", "fix"]),
    title: text(100),
    scope: text(240),
    platform,
    version,
    evidenceHash: hash,
  })
  .strict();
export const FeedbackBatchSchema = z
  .object({
    product: z
      .string()
      .max(90)
      .regex(/^[a-z][a-z0-9]*(?:\.[a-z][a-z0-9]*)+$/),
    reviewed: z.literal(true),
    rows: z.array(row).min(1).max(500),
    catalog: z.array(reference).max(60),
  })
  .strict();

const topic = z
  .object({
    kind: z.enum(["requirement", "defect", "clarify", "praise"]),
    title: text(64),
    members: ids,
    observation: text(260),
    target: prose(200),
    checks: z.array(text(180)).max(5),
    question: prose(200),
    links: z.array(z.object({ ref, ids, reason: text(180) }).strict()).max(12),
  })
  .strict();
export const FeedbackAnalysisSchema = z.object({ topics: z.array(topic).min(1).max(100) }).strict();
const count = z.number().int().nonnegative().max(100_000_000);
export const FeedbackTurnSchema = z
  .object({
    promptHash: hash,
    elapsedMs: count,
    input: count.nullable(),
    output: count.nullable(),
    cached: count.nullable(),
    cli: z.string().regex(/^codex-cli \d+\.\d+\.\d+[\w.-]*$/),
    commands: z.literal(0),
  })
  .strict();
export const FeedbackReceiptSchema = z
  .object({
    schema: z.literal("feedback-v1"),
    batch: FeedbackBatchSchema,
    analysis: FeedbackAnalysisSchema,
    turn: FeedbackTurnSchema,
    digest: hash,
  })
  .strict();
export type FeedbackBatch = z.infer<typeof FeedbackBatchSchema>;
export type FeedbackAnalysis = z.infer<typeof FeedbackAnalysisSchema>;
export type FeedbackTurn = z.infer<typeof FeedbackTurnSchema>;
export type FeedbackReceipt = z.infer<typeof FeedbackReceiptSchema>;
export const FeedbackPromptDataSchema = z
  .object({
    product: FeedbackBatchSchema.shape.product,
    entries: z
      .array(row.pick({ id: true, summary: true, version: true, platform: true }))
      .min(1)
      .max(100),
    references: z.array(reference.omit({ evidenceHash: true })).max(60),
  })
  .strict();
export type FeedbackPromptData = z.infer<typeof FeedbackPromptDataSchema>;
export type FeedbackTopic = Omit<FeedbackAnalysis["topics"][number], "links"> & {
  key: string;
  draft: null | { id: string; owner: "product" | "qa"; state: "review" };
  links: {
    ref: string;
    id: string;
    reason: string;
    status: "related" | "same-record" | "candidate" | "incompatible";
  }[];
};
export interface FeedbackView {
  product: string;
  source: FeedbackBatch["rows"][number]["source"];
  digest: string;
  turn: FeedbackTurn;
  catalog: FeedbackBatch["catalog"];
  entries: (Pick<FeedbackBatch["rows"][number], "id" | "version" | "platform" | "day"> & { copies: number })[];
  topics: FeedbackTopic[];
  counts: {
    received: number;
    unique: number;
    duplicates: number;
    multi: number;
    requirements: number;
    defects: number;
    unresolved: number;
    praise: number;
  };
}
