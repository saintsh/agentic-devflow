import { z } from "zod";
import { reviewSeconds } from "./approval-cost.js";
import { RiskSchema, type Budget } from "./model-routing.js";

const hash = z.string().regex(/^[0-9a-f]{64}$/);
const level = z.enum(["L1", "L2", "L3", "L4", "L5"]);
const role = z.enum(["rd", "owner", "auditor"]);
const identifier = z
  .string()
  .regex(/^[a-z][a-z0-9_-]{1,62}$/i)
  .refine((id) => !["local", "system", "agent"].includes(id.toLowerCase()));
const rule = z
  .object({
    module: z.string().regex(/^reference\/[a-z0-9_-]+(?:\/[a-z0-9_-]+)*$/),
    scope: hash,
    max: level,
    risk: z.enum(["low", "standard", "high", "sensitive"]),
    capability: z.enum(["complete", "partial", "missing"]),
    proof: hash.nullable(),
    complexity: RiskSchema,
    // Booleans keep existing grants byte-compatible. A study names a role,
    // never a model or an arbitrary CLI argument.
    pilotCandidate: z.union([
      z.boolean(),
      z.object({ version: z.literal("paired-v1"), role: z.enum(["scheduled", "comparison"]), verification: z.enum(["jest-read-v4", "jest-read-v5", "jest-read-v6", "jest-read-v7"]).optional() }).strict(),
    ]),
    sampleRate: z.number().min(0).max(1),
  })
  .strict()
  .refine((r) => r.pilotCandidate === false || (r.risk === "low" && r.capability === "complete"));
export const GrantSchema = z
  .object({
    version: z.enum(["reference.governance.v1", "reference.governance.v2"]),
    identity: hash.optional(),
    project: z.literal("reference"),
    revision: z.number().int().positive().safe(),
    organizationMax: level,
    projectMax: level,
    expiresAt: z.string().datetime(),
    reviewMinutes: z.number().int().min(1).max(1440),
    archive: hash,
    rules: z.array(rule).min(1).max(100),
    reviewers: z.array(z.object({ id: identifier, role, tokenSha256: hash }).strict()).max(100),
  })
  .strict()
  .refine(
    (p) =>
      new Set(p.rules.map((r) => r.module)).size === p.rules.length &&
      p.rules.every(
        (r) =>
          typeof r.pilotCandidate !== "object" ||
          (p.version === "reference.governance.v2" && r.max === "L4" && r.sampleRate === 0)
      ) &&
      (p.version === "reference.governance.v2"
        ? !!p.identity && !p.reviewers.length
        : !p.identity &&
          new Set(p.reviewers.map((r) => r.id.toLowerCase())).size === p.reviewers.length &&
          new Set(p.reviewers.map((r) => r.tokenSha256)).size === p.reviewers.length &&
          new Set(p.reviewers.map((r) => r.role)).size === 3)
  );
export const GovernanceActionSchema = z
  .object({
    action: z.enum(["approve", "reject", "suspend", "restore", "sample-pass", "sample-fail"]),
    revision: z.number().int().positive(),
    binding: hash,
    reviewSeconds: reviewSeconds.optional(),
    reason: z
      .string()
      .trim()
      .min(1)
      .max(160)
      .refine((v) => !/[\\\u0000-\u001f]|bearer\s|https?:\/\/|eyJ[\w-]+\./i.test(v)),
  })
  .strict()
  .refine(v => v.reviewSeconds === undefined || v.action === "approve" || v.action === "reject");
export type Grant = z.infer<typeof GrantSchema>;
export type GrantRule = Grant["rules"][number];
export type GovernanceAction = z.infer<typeof GovernanceActionSchema>;
export type ReviewerRole = z.infer<typeof role>;
export type GovernanceView = {
  module: string;
  project: string;
  reqId: string;
  revision: number;
  binding: string;
  policy: string;
  risk: GrantRule["risk"];
  level: z.infer<typeof level>;
  budget: Budget;
  capability: GrantRule["capability"];
  required: ReviewerRole[];
  approved: ReviewerRole[];
  expiresAt: string;
  sampled: boolean;
  failures: number;
  status:
    | "denied"
    | "pending"
    | "ready"
    | "rejected"
    | "suspended"
    | "queued"
    | "running"
    | "blocked"
    | "review"
    | "sample"
    | "accepted";
  reasons: string[];
  engineeringAccepted: boolean;
  readyForQa: false;
  release: "human";
  approval?: {
    confirmedAt: string | null;
    resolvedAt: string | null;
    decisions: { hash: string; at: string; seconds: number | null }[];
  };
  events: { action: string; actor: string; at: string; reason: string; hash: string }[];
};
