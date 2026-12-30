import { z } from "zod";
import { PlatformReceiptSchema, PlatformRoundSchema } from "./platform-round.js";

const sha = z.string().regex(/^[a-f0-9]{64}$/);
const id = z.string().regex(/^[\w-]{1,160}$/);
const releaseId = z.string().regex(/^rc-[\w-]{1,150}$/);
const attemptId = z.string().regex(/^rb-[\w-]{1,150}$/);
const time = z.string().datetime();
const count = z.number().int().positive().safe();
const embedded = z.object({ sha256: sha, size: count }).strict();
const platform = z.enum(["android", "ios"]);
export const OpenReleaseBuildSchema = z
  .object({ integrationHash: sha, previousAttemptId: attemptId.nullable() })
  .strict();
export const ReviewReleaseBuildSchema = z.object({ integrationHash: sha, attemptId }).strict();
export const ClaimReleaseBuildSchema = ReviewReleaseBuildSchema.extend({
  signature: z.string().regex(/^[A-Za-z0-9+/]{86}==$/),
});
const scope = z
  .object({
    releaseId,
    version: z.string().min(1).max(100),
    integrationHash: sha,
    ticketHash: sha,
    head: z.string().regex(/^[0-9a-f]{40}$/),
    treeHash: sha,
    fingerprint: sha,
    members: z
      .array(
        z.object({ reqId: id, revision: count, candidateId: id, manifestHash: sha, module: z.string().min(1) }).strict()
      )
      .min(1)
      .max(12),
    appVersion: z.string().regex(/^\d+\.\d+\.\d+$/),
    buildId: z.string().regex(/^\d+$/),
    attemptId,
  })
  .strict();
// A release has its own identity. A requirement ID can never stand in for a version.
export const ReleaseBuildRoundSchema = scope.extend({
  schemaVersion: z.literal("m3.build.round.v1"),
  previousAttemptId: attemptId.nullable(),
  issuedAt: time,
  keyId: sha,
  tasks: z.array(PlatformRoundSchema.shape.tasks.element.extend({ platform, embedded })).length(2),
});
export const ReleaseBuildReceiptSchema = scope.extend({
  schemaVersion: z.literal("m3.build.receipt.v1"),
  runner: z.literal("reference-local-build-v1"),
  roundHash: sha,
  executedAt: time,
  reports: z
    .array(
      PlatformReceiptSchema.shape.reports.element.omit({ smoke: true }).extend({
        platform,
        embedded,
        target: z.literal("device"),
        size: count,
      })
    )
    .length(2),
});
export type ReleaseBuildRound = z.infer<typeof ReleaseBuildRoundSchema>;
export type ReleaseBuildReceipt = z.infer<typeof ReleaseBuildReceiptSchema>;
