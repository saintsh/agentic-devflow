import { referenceTarget } from "./reference-target.js";
import { z } from "zod";

const hash = z.string().regex(/^[0-9a-f]{64}$/);
const head = z.string().regex(/^[0-9a-f]{40}$/);
const id = z
  .string()
  .max(128)
  .regex(/^[a-z][a-z0-9.-]*(?:\/[a-z0-9.-]+)*$/);
const platform = z.enum(["android", "ios", "harmonyos"]);
const text = (max: number) =>
  z
    .string()
    .trim()
    .min(1)
    .max(max)
    .refine((s) => !/(?:[\p{Cc}\p{Cf}]|https?:\/\/|\/Users\/|\/home\/|[\w.-]+@[\w.-]+\.)/iu.test(s.normalize("NFKC")));
const version = z
  .string()
  .max(32)
  .regex(/^\d+\.\d+\.\d+$/);
const reference = z.object({ label: text(160), hash }).strict();
export const KnowledgeItemSchema = z
  .object({
    id,
    kind: z.enum(["requirement", "incident", "repair", "feedback", "reference"]),
    title: text(180),
    detail: text(900),
    scope: id,
    platforms: z.array(platform).max(3),
    versions: z.array(version).max(100),
    head: head.optional(),
    tree: hash.optional(),
    requirementId: z
      .string()
      .regex(/^REQ-[A-Z0-9-]+$/)
      .optional(),
    owner: z.enum(["product", "qa", "engineering"]),
    basis: z.enum(["holdout", "incomplete", "reproduced", "candidate", "signal", "historical"]),
    observedAt: z.string().datetime(),
    expiresAt: z.string().datetime(),
    evidence: z.array(reference).min(1).max(16),
    related: z.array(id).max(128),
    interfaces: z.array(text(160)).max(24),
    files: z.array(text(240)).max(30),
  })
  .strict();
export type KnowledgeItem = z.infer<typeof KnowledgeItemSchema>;

export const KnowledgeQuerySchema = z
  .object({
    text: z.string().trim().min(1).max(4096),
    scope: id.optional(),
    platforms: z.array(platform).min(1).max(3).optional(),
    version: version.optional(),
    head: head.optional(),
    tree: hash.optional(),
    requirementId: z.string().max(96).optional(),
  })
  .strict();
export type KnowledgeQuery = z.infer<typeof KnowledgeQuerySchema>;
export const KnowledgeActionSchema = z
  .object({
    id,
    action: z.enum(["pause", "restore", "retire"]),
    reason: z.enum(["regression", "outdated", "rechecked", "superseded"]),
  })
  .strict();
export type KnowledgeAction = z.infer<typeof KnowledgeActionSchema>;
export type KnowledgeState =
  | "verified"
  | "context"
  | "pending"
  | "expired"
  | "future"
  | "invalid"
  | "paused"
  | "retired"
  | "mismatch"
  | "unbound"
  | "self";
export interface KnowledgeRecord extends KnowledgeItem {
  state: KnowledgeState;
  fingerprint: string;
  score?: number;
}
export type KnowledgeView = {
  product: string;
  digest: string;
  asOf: string;
  revision: number;
  items: KnowledgeRecord[];
  changes: (KnowledgeAction & { at: string; revision: number })[];
};
export interface KnowledgeContext {
  digest: string;
  revision: number;
  citations: { id: string; fingerprint: string }[];
  block: string;
}

// Only a local command can designate source files. Neither web input nor model output supplies paths.
const file = z.string().min(1).max(1000);
const previous = z.object({ receipt: file, expected: hash }).strict();
export const KnowledgePlanSchema = z
  .object({
    schema: z.literal("engineering-knowledge-v1"),
    product: z.literal(referenceTarget.appId),
    delivery: previous.extend({ root: file, holdout: file, holdoutHash: hash }).optional(),
    incidents: previous.extend({ root: file, frozen: file, observedAt: z.string().datetime() }).optional(),
    feedback: z.array(previous).max(8).default([]),
  })
  .strict()
  .refine((p) => p.delivery || p.incidents || p.feedback.length > 0);
export type KnowledgePlan = z.infer<typeof KnowledgePlanSchema>;
