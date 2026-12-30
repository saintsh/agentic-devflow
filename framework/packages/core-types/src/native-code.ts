import { RepairBindingSchema } from "./native-feedback.js";
import { z } from "zod";
import { CandidateManifestSchema } from "./verification.js";

const hash = z.string().regex(/^[0-9a-f]{64}$/);
const id = z.string().regex(/^[\w-]{1,160}$/);
const count = z.number().int().positive().safe();
const at = z.string().datetime();
const file = z.string().min(1).max(256);
const unit = z.object({ source: file, test: file, sourceHash: hash, testHash: hash }).strict();
const bundle = z.object({ sha256: hash, size: count, fingerprint: hash }).strict();

// A code check precedes a candidate. It can never certify an installation or a device.
export const NativeSubjectSchema = z.object({
  reqId: id, revision: count, jobId: id, module: z.string().regex(/^reference\/[\w/-]+$/),
  platforms: z.tuple([z.literal("android"), z.literal("ios")]),
  parentId: id.nullable(), parentAttempt: id.nullable(), repair: RepairBindingSchema.optional(),
  head: z.string().regex(/^[a-f0-9]{40}$/), tree: hash, policy: hash, contract: hash,
  profile: hash, plan: hash, draft: hash, turn: z.union([z.literal(1), z.literal(2)]),
  proposal: hash, patch: hash, checks: hash, authority: hash,
  // Only an explicitly enrolled host-v2 workflow may bind a prior physical rebuild.
  flowRebuild: hash.optional(),
}).strict().refine(s => s.repair ? !!s.parentId && !!s.parentAttempt : s.parentId === null && s.parentAttempt === null,
  "修复必须同时绑定原候选、审批轮次与复测摘要");
export const RebuildTicketSchema = z.object({
  schemaVersion: z.literal("m2.rn.rebuild.v1"), attemptId: id, subject: NativeSubjectSchema,
  keyId: hash, issuedAt: at, expiresAt: at,
}).strict();
const proof = z.object({
  schemaVersion: z.literal("m2.rn.code.v1"), ticket: RebuildTicketSchema, finishedAt: at,
  verifier: z.enum(["reference.rebuild.v1", "reference.flow.rebuild.v1"]), tools: z.object({ node: file, pnpm: file, lockfile: hash }).strict(),
  baseline: hash, treeHash: hash, replica: hash, resources: hash, resourceCount: count, fingerprint: hash,
  files: unit.extend({ additional: z.array(unit).min(1).max(3).optional() }),
  ios: bundle, android: bundle, checks: hash, evidence: hash,
  gates: z.object({
    jest: z.literal(true), eslint: z.literal(true), typescript: z.literal(true),
    integrity: z.literal(true), bundles: z.literal(true),
  }).strict(),
  results: z.object({
    originalFailures: count, originalControls: count, tests: count, published: count, independent: count,
    suites: count, regression: count, methods: hash,
    callers: z.array(z.object({ suite: file, method: z.string().min(1), outcome: z.enum(["fixed","preserved"]) }).strict()).min(1),
  }).strict(),
}).strict();
export const SignedCodeReceiptSchema = z.object({
  proof, signature: z.string().regex(/^[A-Za-z0-9+/]{86}==$/),
}).strict();
export const NativeManifestSchema = z.object({
  schemaVersion: z.literal("m2.rn.v1"), candidateId: id, reqId: id, revision: count,
  receipt: SignedCodeReceiptSchema, receiptHash: hash, sourceHash: hash, treeHash: hash, patch: z.string().min(1),
  approval: z.object({ reviewer: id, requestId: id, at, draft: hash, receiptHash: hash }).strict(),
  manifestHash: hash,
}).strict();
export const DeliveryManifestSchema = z.union([NativeManifestSchema, CandidateManifestSchema]);
export type NativeSubject = z.infer<typeof NativeSubjectSchema>;
export type RebuildTicket = z.infer<typeof RebuildTicketSchema>;
export type CodeProof = z.infer<typeof proof>;
export type SignedCodeReceipt = z.infer<typeof SignedCodeReceiptSchema>;
export type NativeManifest = z.infer<typeof NativeManifestSchema>;
export type DeliveryManifest = z.infer<typeof DeliveryManifestSchema>;
