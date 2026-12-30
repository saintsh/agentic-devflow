import { z } from "zod";

const digest = z.string().regex(/^[a-f0-9]{64}$/);
const count = z.number().int().nonnegative().max(100_000_000);
const file = z
  .string()
  .max(240)
  .regex(/^(?:[a-zA-Z0-9_-]+\/)+[a-zA-Z0-9_-]+\.(kt|tsx)$/);
export const IncidentKindSchema = z.enum(["host", "clock", "cache"]);
export type IncidentKind = z.infer<typeof IncidentKindSchema>;

// The model chooses inputs, never assertions, commands, files to execute or a verdict.
export const IncidentScenarioSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("host"), attached: z.boolean(), frame: z.enum(["run", "cancel"]) }).strict(),
  z.object({ kind: z.literal("clock"), api: z.union([z.literal(24), z.literal(25), z.literal(26)]) }).strict(),
  z
    .object({
      kind: z.literal("cache"),
      entry: z.enum(["prefetch", "prepare"]),
      locked: z.boolean(),
      priority: z.enum(["background", "userInitiated"]),
    })
    .strict(),
]);
export type IncidentScenario = z.infer<typeof IncidentScenarioSchema>;
export const DiagnosisSchema = z
  .object({
    source: file,
    line: count.positive(),
    cause: z.string().trim().min(12).max(1500),
    scenario: IncidentScenarioSchema,
  })
  .strict();
export type Diagnosis = z.infer<typeof DiagnosisSchema>;
export const IncidentTurnSchema = z
  .object({
    promptHash: digest,
    commands: count.positive(),
    elapsedMs: count,
    input: count.nullable(),
    output: count.nullable(),
    cached: count.nullable(),
  })
  .strict();
const witness = z
  .object({
    code: count.positive(),
    reservation: z.string().regex(/^[a-f0-9]{40}$/),
    parent: z.string().regex(/^[a-f0-9]{40}$/),
    sourceHash: digest,
  })
  .strict();
export const IncidentPlanSchema = z
  .object({
    kind: IncidentKindSchema,
    platform: z.literal("android"),
    version: z.string().regex(/^\d+\.\d+\.\d+$/),
    evidenceHash: digest,
    source: file,
    sourceHash: digest,
    frames: z.array(count.positive()).min(1).max(90),
    builds: z.array(witness).min(1).max(10),
    publicHash: digest,
    independentHash: digest,
  })
  .strict()
  .superRefine((p, ctx) => {
    if (
      p.builds.some((b) => b.sourceHash !== p.sourceHash) ||
      new Set(p.builds.map((b) => b.code)).size !== p.builds.length ||
      new Set(p.builds.map((b) => b.reservation)).size !== p.builds.length ||
      p.publicHash === p.independentHash
    )
      ctx.addIssue({
        code: "custom",
        message: "Source differs across candidate builds or verification protocols overlap",
      });
  });
export type IncidentPlan = z.infer<typeof IncidentPlanSchema>;
export const CheckSchema = z
  .object({
    sourceHash: digest,
    protocolHash: digest,
    scenarioHash: digest,
    outcome: z.enum(["passed", "host", "clock", "cache", "assertion", "runtime"]),
    controls: count,
    checks: count,
  })
  .strict();
export type IncidentCheck = z.infer<typeof CheckSchema>;
export const IncidentStageSchema = z.enum([
  "diagnosis",
  "reproduce",
  "counterexample",
  "repair",
  "retest",
  "regression",
  "review",
]);
export const IncidentRecordSchema = z
  .object({
    plan: IncidentPlanSchema,
    diagnosis: z
      .object({
        source: file,
        line: count.positive(),
        scenario: IncidentScenarioSchema,
        causeHash: digest,
        turn: IncidentTurnSchema,
      })
      .strict()
      .optional(),
    baseline: CheckSchema.optional(),
    counterexample: CheckSchema.optional(),
    candidate: z.object({ sourceHash: digest, patchHash: digest, turn: IncidentTurnSchema }).strict().optional(),
    retest: CheckSchema.optional(),
    regression: CheckSchema.optional(),
    failure: z
      .enum(["engine", "attribution", "runtime", "not-reproduced", "controls", "candidate", "regression"])
      .optional(),
  })
  .strict();
export type IncidentRecord = z.infer<typeof IncidentRecordSchema>;
export type IncidentStage = z.infer<typeof IncidentStageSchema>;
export const IncidentRunSchema = z
  .object({
    schema: z.literal("incident-repair-v1"),
    mode: z.literal("offline-replay"),
    freezeHash: digest,
    records: z.array(IncidentRecordSchema).min(1).max(32),
    digest,
  })
  .strict();
export type IncidentRun = z.infer<typeof IncidentRunSchema>;
export type IncidentProgress = { stage: IncidentStage; reason?: IncidentRecord["failure"] };
export type IncidentView = {
  freezeHash: string;
  digest: string;
  cases: Array<IncidentProgress & { record: IncidentRecord }>;
  pending: number;
  deviceVerified: false;
  readyForRelease: false;
  applied: false;
};
