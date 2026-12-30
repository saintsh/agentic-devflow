import { z } from "zod";
import { DeviceRoundSchema, DeviceReceiptSchema } from "./device-round.js";
import { ReleaseBuildRoundSchema, ReviewReleaseBuildSchema } from "./release-build.js";

const hash = z.string().regex(/^[a-f0-9]{64}$/);
const deviceId = z.string().regex(/^rd-[\w-]{1,150}$/);
const selected = ReviewReleaseBuildSchema.extend({ activation: hash, buildReceiptHash: hash });
export const OpenReleaseDeviceSchema = selected.extend({ previousDeviceAttemptId: deviceId.nullable() });
export const ReviewReleaseDeviceSchema = selected.extend({ deviceAttemptId: deviceId });
export const RestoreReleaseSchema = selected.extend({
  previous: ReleaseBuildRoundSchema.shape.releaseId,
  reason: z.string().trim().min(1).max(256),
});

// Version selection is distinct from requirement approval. M2.8 owns the task, execution and observation formats.
const subject = ReviewReleaseDeviceSchema.extend({
  releaseId: ReleaseBuildRoundSchema.shape.releaseId,
  buildRoundHash: hash,
  memberHash: hash,
});
export const ReleaseDeviceRoundSchema = subject.extend({
  schemaVersion: z.literal("m3.device.round.v1"),
  previousDeviceAttemptId: deviceId.nullable(),
  issuedAt: DeviceRoundSchema.shape.issuedAt,
  execution: DeviceRoundSchema.shape.execution,
  tasks: DeviceRoundSchema.shape.tasks,
});
export const ReleaseDeviceReceiptSchema = subject.extend({
  schemaVersion: z.literal("m3.device.receipt.v1"),
  roundHash: hash,
  executedAt: DeviceReceiptSchema.shape.executedAt,
  runner: DeviceReceiptSchema.shape.runner,
  reports: DeviceReceiptSchema.shape.reports,
});
export type ReleaseDeviceRound = z.infer<typeof ReleaseDeviceRoundSchema>;
export type ReleaseDeviceReceipt = z.infer<typeof ReleaseDeviceReceiptSchema>;
export type ReleaseDeviceSelection = z.infer<typeof ReviewReleaseDeviceSchema>;
export type ReleaseRestore = z.infer<typeof RestoreReleaseSchema>;
