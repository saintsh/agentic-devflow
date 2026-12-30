import { z } from "zod";
import { PlatformTargetSchema as platform } from "./schemas.js";

const text = z.string().trim().min(1);
const sha = z.string().regex(/^[a-f0-9]{64}$/);
const gitId = z.string().regex(/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/);
const id = z.string().regex(/^[\w-]{1,160}$/);
const method = z.string().regex(/^[^#\r\n]+#[^#\r\n]+$/);
const slot = z.object({
  platform, slotId: text, theme: z.enum(["light", "dark"]), fontScale: z.number().positive(),
  stateVariant: text, screen: text, locale: text, deviceProfile: text,
}).strict();
const baseline = z.object({
  platform, slotId: text, fileKey: text, nodeId: text, designVersion: text, pngSha256: sha,
  screen: text, locale: text, deviceProfile: text,
}).strict();
export const VerificationTargetSchema = z.object({
  platform, appId: text, signingIdentity: text, channel: text,
  smokeMethod: method, integrationMethod: method,
}).strict();

export const VerificationPlanSchema = z.object({
  apiVersion: text,
  targets: z.array(VerificationTargetSchema),
  mappings: z.array(z.object({ caseId: text, scope: z.union([platform, z.literal("shared")]), method }).strict()),
  baselines: z.array(baseline),
}).strict();
export type VerificationPlan = z.infer<typeof VerificationPlanSchema>;

// A profile is operator input. It supplies environment facts only, never the result of a test.
export const VerificationProfileSchema = z.object({
  module: text, apiVersion: text, targets: z.array(VerificationTargetSchema),
  baselines: z.array(baseline.extend({ theme: slot.shape.theme, stateVariant: text, fontScale: slot.shape.fontScale })),
}).strict();
export type VerificationProfile = z.infer<typeof VerificationProfileSchema>;

export const ManifestInputSchema = z.object({
  schemaVersion: z.literal("m0.1"), reqId: id, revision: z.number().int().positive(),
  candidateId: id, parentId: id.optional(), baseRevision: gitId, treeHash: gitId, patch: z.string().min(1),
  platforms: z.array(platform).min(1),
  contract: z.object({
    title: text, module: text, prd: z.string(), decisions: z.array(z.object({ question: text, answer: text })),
    figmaUrl: z.string(), frame: z.string(), fields: z.array(text), intents: z.array(text), analytics: z.array(text),
  }).strict(),
  cases: z.array(z.object({ caseId: text, title: text, version: z.number().int().positive() }).strict()).min(1),
  visualMatrix: z.array(slot).min(1), plan: VerificationPlanSchema,
}).strict();
export const CandidateManifestSchema = ManifestInputSchema.extend({
  sourceHash: sha, contractHash: sha, designHash: sha, apiHash: sha, testPlanHash: sha, policyHash: sha, manifestHash: sha,
});
export type ManifestInput = z.infer<typeof ManifestInputSchema>;
export type CandidateManifest = z.infer<typeof CandidateManifestSchema>;

// The signature covers this complete envelope. The HTTP client can only select an attempt ID.
export const EvidenceBundleSchema = z.object({
  schemaVersion: z.literal("m0.1"), candidateId: id, attemptId: id, manifestHash: sha, sourceHash: sha,
  treeHash: gitId, runner: text, toolchain: text, executedAt: z.string().datetime(),
  sharedJUnit: z.array(sha),
  reports: z.array(z.object({
    platform, buildId: text, artifactSha256: sha, appId: text, signingIdentity: text, channel: text,
    target: z.enum(["device", "simulator"]), device: text, osVersion: text,
    junit: z.array(sha),
    visuals: z.array(slot.extend({
      source: z.literal("figma-version"), capture: z.literal("device"), fileKey: text, nodeId: text,
      designVersion: text, referenceSha256: sha, actualSha256: sha,
    })),
  }).strict()).min(1),
}).strict();
export type EvidenceBundle = z.infer<typeof EvidenceBundleSchema>;

// A separate signature domain, with no way to assert platform evidence.
export const JvmReceiptSchema = EvidenceBundleSchema.omit({ reports: true }).extend({
  schemaVersion: z.literal("m2.jvm"), sharedJUnit: z.array(sha).min(1), passed: z.boolean(),
}).strict();
export type JvmReceipt = z.infer<typeof JvmReceiptSchema>;
