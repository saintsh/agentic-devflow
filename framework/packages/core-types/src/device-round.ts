import { z } from "zod";
import { ReviewPlatformRoundSchema } from "./platform-round.js";

const id = z.string().regex(/^[\w-]{1,160}$/);
const hash = z.string().regex(/^[a-f0-9]{64}$/);
const time = z.string().datetime();
const platform = z.enum(["android", "ios"]);
const label = z
  .string()
  .trim()
  .min(1)
  .max(160)
  .regex(/^[^\r\n]+$/);
const parent = ReviewPlatformRoundSchema.extend({ buildReceiptHash: hash });
export const OpenDeviceRoundSchema = parent.extend({ previousDeviceAttemptId: id.nullable() });
export const ReviewDeviceRoundSchema = parent.extend({ deviceAttemptId: id });
const subject = ReviewDeviceRoundSchema.extend({ reqId: id, buildRoundHash: hash });
const targets = z
  .object({ android: hash, ios: hash })
  .strict()
  .refine((t) => t.android !== t.ios);
export const DeviceTrustSchema = z.object({ publicKey: z.string().min(1), targets }).strict();
export const DeviceRoundSchema = subject.extend({
  schemaVersion: z.literal("m2.device.round.v1"),
  previousDeviceAttemptId: id.nullable(),
  issuedAt: time,
  execution: z.discriminatedUnion("mode", [
    z.object({ mode: z.literal("preflight") }).strict(),
    z.object({ mode: z.literal("physical"), keyId: hash, targets }).strict(),
  ]),
  tasks: z
    .array(
      z
        .object({
          platform,
          taskId: id,
          buildTaskId: id,
          appId: label,
          buildId: label,
          channel: label,
          signingIdentity: label,
          artifactSha256: hash,
          installedSha256: hash,
          executableSha256: hash.optional(),
          embeddedSha256: hash,
          smokeMethod: label,
        })
        .strict()
    )
    .length(2),
});

// Local input only. A web request or a round alone cannot authorize a device operation.
export const DeviceGrantSchema = z
  .object({
    deviceAttemptId: id,
    roundHash: hash,
    expiresAt: time,
    action: z.literal("install-fresh-launch-observe"),
    android: z
      .string()
      .regex(/^[A-Za-z0-9][A-Za-z0-9_-]{3,79}$/)
      .refine((s) => !/^emulator-/i.test(s)),
    ios: z.string().regex(/^(?:[a-fA-F0-9]{8}-[a-fA-F0-9]{16}|[a-fA-F0-9]{40})$/),
  })
  .strict();

const observation = z
  .object({
    taskId: id,
    deviceAttemptId: id,
    roundHash: hash,
    platform,
    deviceHash: hash,
    target: z.literal("device"),
    startedAt: time,
    endedAt: time,
  })
  .strict();
const pid = z.number().int().positive().safe();
export const DeviceObservationSchema = z.discriminatedUnion("outcome", [
  observation.extend({
    outcome: z.literal("observed"),
    osVersion: label,
    appId: label,
    buildId: label,
    installedAt: time,
    launchedAt: time,
    observedAt: time,
    launchPid: pid,
    finalPid: pid,
    installedSha256: hash,
    executableSha256: hash.optional(),
    loadedBundleSha256: hash,
    foreground: z.boolean(),
    source: z.enum(["android-hermes-file", "ios-rcthost-file"]),
  }),
  observation.extend({
    outcome: z.literal("blocked"),
    step: z.enum(["target", "install", "launch", "runtime"]),
  }),
]);
export const DeviceReceiptSchema = subject.extend({
  schemaVersion: z.literal("m2.device.receipt.v1"),
  roundHash: hash,
  executedAt: time,
  runner: z.literal("reference-physical-v1"),
  reports: z
    .array(
      z
        .object({
          platform,
          taskId: id,
          artifactSha256: hash,
          observation: hash,
          junit: hash.optional(),
        })
        .strict()
    )
    .length(2),
});
export type DeviceRound = z.infer<typeof DeviceRoundSchema>;
export type DeviceTask = DeviceRound["tasks"][number];
export type DeviceReceipt = z.infer<typeof DeviceReceiptSchema>;
export type DeviceTrust = z.infer<typeof DeviceTrustSchema>;
export type DeviceGrant = z.infer<typeof DeviceGrantSchema>;
export type DeviceObservation = z.infer<typeof DeviceObservationSchema>;
