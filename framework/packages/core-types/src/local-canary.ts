import { z } from "zod";
import type { PublicationManifest } from "./publication.js";

const hash = z.string().regex(/^[a-f0-9]{64}$/);
const id = z.string().regex(/^[\w-]{1,120}$/);
const stage = z.union([z.literal(1), z.literal(5), z.literal(20), z.literal(100)]);
const count = z.number().int().min(0).max(100_000_000);
const sample = z
  .object({
    platform: z.enum(["android", "ios"]),
    artifactSha256: hash,
    sessions: count,
    crashSessions: count,
    stallSessions: count,
    oomSessions: count,
    launches: count,
    coldStartP90Ms: z.number().int().min(1).max(600_000).nullable(),
  })
  .strict()
  .refine(
    (s) =>
      [s.crashSessions, s.stallSessions, s.oomSessions].every((n) => n <= s.sessions) &&
      (s.launches === 0) === (s.coldStartP90Ms === null),
    "样本数量与分母不一致"
  );

const subject = z
  .object({
    taskId: z.string().regex(/^pub-[a-f0-9-]{36}$/),
    receiptHash: hash,
    planHash: hash,
    requestId: id,
  })
  .strict();
const active = subject.extend({ expectedHead: hash });
const confirmation = { confirmLocalOnly: z.literal(true), reason: z.string().trim().min(1).max(256) };
export const LocalCanaryCommandSchema = z.discriminatedUnion("action", [
  subject.extend({ action: z.literal("start"), expectedHead: z.null(), confirmLocalOnly: z.literal(true) }),
  active.extend({
    action: z.literal("observe"),
    source: z.literal("synthetic"),
    stage,
    fromMinute: count,
    toMinute: count,
    samples: z
      .array(sample)
      .max(2)
      .refine((xs) => new Set(xs.map((x) => x.platform)).size === xs.length, "平台重复"),
  }),
  active.extend({ action: z.literal("resume"), incidentId: hash, ...confirmation }),
  active.extend({ action: z.literal("complete"), ...confirmation }),
]);
export type LocalCanaryCommand = z.infer<typeof LocalCanaryCommandSchema>;
export type LocalCanarySample = z.infer<typeof sample>;
export type LocalCanaryStage = z.infer<typeof stage>;
type Platform = LocalCanarySample["platform"];
export type CanaryLimits = { crashBp: number; stallBp: number; oomBp: number; coldStartMs: number };
export type LocalCanaryPolicy = {
  stages: readonly LocalCanaryStage[];
  windowMinutes: number;
  minimumSessions: number;
  minimumLaunches: number;
  consecutive: number;
  guardrails: CanaryLimits;
  baseline: Record<Platform, CanaryLimits>;
  tolerance: { crashBp: number; stallBp: number; oomBp: number; startupPercent: number };
};
export type LocalCanaryPlan = {
  schemaVersion: "m5.local-canary.v1";
  audience: "synthetic";
  bucketsPerPlatform: 10000;
  taskId: string;
  receiptHash: string;
  manifestHash: string;
  releaseId: string;
  version: string;
  appVersion: string;
  buildId: string;
  packages: Pick<PublicationManifest["packages"][number], "platform" | "artifactSha256" | "channel">[];
  policy: LocalCanaryPolicy;
  readyForRelease: false;
  released: false;
};
export type CanaryReading = {
  platform: Platform;
  sample?: LocalCanarySample;
  breaches: string[];
  missing: string[];
};
export type LocalCanaryState = {
  coverage: { first: Record<Platform, number>; count: number };
  stage: LocalCanaryStage;
  status: "rolling" | "paused" | "awaiting" | "completed";
  windows: number;
  healthy: number;
  incidentId?: string;
  last?: { stage: LocalCanaryStage; fromMinute: number; toMinute: number; readings: CanaryReading[] };
};
export type CanaryDecision = {
  effect: "start" | "hold" | "healthy" | "advance" | "pause" | "still-paused" | "awaiting" | "resume" | "complete";
  state: LocalCanaryState;
};
export type CanaryRecord = {
  command: LocalCanaryCommand;
  actor: string;
  at: string;
  decision: CanaryDecision;
  plan?: LocalCanaryPlan;
};
export type LocalCanaryView = {
  plan: LocalCanaryPlan;
  planHash: string;
  head: string | null;
  state?: LocalCanaryState;
  timeline: {
    requestId: string;
    actor: string;
    at: string;
    effect: CanaryDecision["effect"];
    stage: LocalCanaryStage;
    windows: number;
    incidentId?: string;
    reason?: string;
    hash: string;
  }[];
};
