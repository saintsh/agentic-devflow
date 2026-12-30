import { z } from "zod";
import { PlatformTargetSchema } from "./schemas.js";
import { VerificationTargetSchema } from "./verification.js";

const id = z.string().regex(/^[\w-]{1,160}$/);
const text = z.string().min(1).max(256).regex(/^\S(?:[^\r\n]*\S)?$/);
const sha = z.string().regex(/^[a-f0-9]{64}$/);
const git = z.string().regex(/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/);
const time = z.string().datetime();
const selection = z.object({
  revision: z.number().int().positive().safe(), candidateId: id, manifestHash: sha,
}).strict();

// Clients can select only the current subject, never the target identities, paths or verifier.
export const OpenPlatformRoundSchema = selection.extend({ previousAttemptId: id.nullable() });
export const ReviewPlatformRoundSchema = selection.extend({ attemptId: id });
const subject = ReviewPlatformRoundSchema.extend({
  reqId: id, sourceHash: sha, treeHash: git,
});
export const PlatformRoundSchema = subject.extend({
  schemaVersion: z.literal("m2.platform.round.v1"), previousAttemptId: id.nullable(),
  manifestVersion: z.enum(["m0.1", "m2.rn.v1"]), baseRevision: git,
  codeReceiptHash: sha.optional(), keyId: sha, issuedAt: time, purpose: z.literal("qa"),
  tasks: z.array(VerificationTargetSchema.extend({
    buildTaskId: id, embedded: z.object({ sha256: sha, size: z.number().int().positive().safe() }).strict().optional(),
  })).min(1).max(3),
});

// The CI signer attests facts about the package and the device. The gate computes every verdict.
const identity = z.object({
  appId: text, buildId: text, artifactSha256: sha,
}).strict();
const smoke = identity.extend({
  target: z.enum(["device", "simulator"]), device: text, osVersion: text, executedAt: time,
  loadedBundleSha256: sha.optional(), junit: z.array(sha).min(1).max(16),
});
export const PlatformReceiptSchema = subject.extend({
  schemaVersion: z.literal("m2.platform.receipt.v1"), roundHash: sha, runner: text, executedAt: time,
  reports: z.array(identity.extend({
    platform: PlatformTargetSchema, buildTaskId: id, builtAt: time, toolchain: text,
    target: z.enum(["device", "simulator"]), signingIdentity: text, channel: text, smoke: smoke.optional(),
  })).min(1).max(3),
});
export type PlatformRound = z.infer<typeof PlatformRoundSchema>;
export type PlatformReceipt = z.infer<typeof PlatformReceiptSchema>;
