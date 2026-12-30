import { z } from "zod";
import { ReleaseBuildRoundSchema } from "./release-build.js";
import { ReleaseDeviceRoundSchema } from "./release-device.js";

const hash = z.string().regex(/^[a-f0-9]{64}$/);
const id = z.string().regex(/^pub-[a-f0-9-]{36}$/);
const destination = z.literal("reference-local-rehearsal");
const product = ReleaseBuildRoundSchema.pick({ version: true, appVersion: true, buildId: true });
const artifact = ReleaseDeviceRoundSchema.shape.tasks.element
  .pick({
    platform: true,
    buildTaskId: true,
    appId: true,
    channel: true,
    signingIdentity: true,
    artifactSha256: true,
    embeddedSha256: true,
  })
  .extend({ size: z.number().int().positive().safe() });

// The server creates the manifest. A browser can refer to its digest, never supply evidence or an executor.
export const PublicationManifestSchema = product
  .extend({
    schemaVersion: z.literal("m5.publication.v1"),
    destination,
    executor: z.literal("local-archive-v1"),
    ...ReleaseDeviceRoundSchema.pick({
      releaseId: true,
      activation: true,
      integrationHash: true,
      attemptId: true,
      buildReceiptHash: true,
      buildRoundHash: true,
      memberHash: true,
      deviceAttemptId: true,
    }).shape,
    deviceRoundHash: hash,
    deliveryHash: hash,
    members: ReleaseBuildRoundSchema.shape.members,
    packages: z.array(artifact).length(2),
    deviceVerified: z.boolean(),
    productionBlockers: z.array(z.string().min(1)).min(1),
    readyForRelease: z.literal(false),
    released: z.literal(false),
  })
  .superRefine((m, ctx) => {
    if (
      m.packages[0]!.platform !== "android" ||
      m.packages[1]!.platform !== "ios" ||
      m.packages[0]!.artifactSha256 === m.packages[1]!.artifactSha256
    )
      ctx.addIssue({ code: "custom", message: "需要双端独立原包" });
  });
const selected = product.extend({ destination, manifestHash: hash });
const reason = z.string().trim().min(1).max(256);
export const PublicationCommandSchema = z.discriminatedUnion("action", [
  selected.extend({ action: z.literal("prepare"), previousTaskId: id.nullable() }),
  selected.extend({ action: z.literal("approve"), taskId: id, confirmLocalOnly: z.literal(true), reason }),
  selected.extend({ action: z.literal("reject"), taskId: id, reason }),
  selected.extend({ action: z.literal("execute"), taskId: id }),
]);
export type PublicationCommand = z.infer<typeof PublicationCommandSchema>;
export type PublicationManifest = z.infer<typeof PublicationManifestSchema>;
export type PublicationArtifact = PublicationManifest["packages"][number];
export type PublicationReceipt = {
  schemaVersion: "m5.local-receipt.v1";
  slot: string;
  taskId: string;
  manifestHash: string;
  approvalHash: string;
  destination: PublicationManifest["destination"];
  platform: PublicationArtifact["platform"];
  artifactSha256: string;
  size: number;
  at: string;
  outcome: "verified-locally";
};
export type PublicationTask = {
  id: string;
  manifest: PublicationManifest;
  manifestHash: string;
  status: "pending" | "rejected" | "approved" | "running" | "completed";
  requested: { actor: string; at: string };
  decision?: { actor: string; at: string; approved: boolean; reason: string };
  startedAt?: string;
  receipts: PublicationReceipt[];
  completedAt?: string;
  receiptHash?: string;
};
export type PublicationView = {
  manifest: PublicationManifest;
  manifestHash: string;
  task?: PublicationTask;
  conflicts: string[];
  history: Pick<PublicationTask, "id" | "status" | "manifestHash" | "requested" | "receiptHash">[];
};
