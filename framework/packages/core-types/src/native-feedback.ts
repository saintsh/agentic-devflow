import { z } from "zod";

const id = z.string().regex(/^[\w-]{1,160}$/);
const hash = z.string().regex(/^[a-f0-9]{64}$/);
const text = z
  .string()
  .trim()
  .min(2)
  .max(1200)
  .regex(/^[^\u0000-\u0008\u000b\u000c\u000e-\u001f]+$/);
const selection = z
  .object({
    revision: z.number().int().positive().safe(),
    candidateId: id,
    attemptId: id,
    manifestHash: hash,
    scope: hash,
  })
  .strict();

export const NativeIssueSchema = z
  .object({
    kind: z.enum(["design", "qa"]),
    platform: z.enum(["android", "ios"]),
    title: text.max(140),
    steps: text,
    expected: text,
    reference: text.max(512).optional(),
  })
  .strict();

const repair = selection.extend({ issues: z.array(NativeIssueSchema).min(1).max(6) });
const unique = ({ issues }: z.infer<typeof repair>) =>
  new Set(issues.map((i) => JSON.stringify(i))).size === issues.length;
export const NativeRepairSchema = repair.refine(unique, "请合并重复问题");
export const NativeRepairRequestSchema = repair.extend({ requestId: id }).refine(unique, "请合并重复问题");
export const NativeSignoffSchema = selection
  .extend({
    role: z.enum(["designer", "qa"]),
    platform: z.enum(["android", "ios"]),
    note: text,
    caseIds: z.array(id).max(200),
    issueIds: z.array(id).max(200),
  })
  .strict();
// Both attestations share the authenticated role and the exact same candidate and run.
// Keep the existing single-platform payload for staggered reviews.
const attestation = NativeSignoffSchema.pick({ platform: true, note: true, caseIds: true, issueIds: true });
export const NativeReviewSubmissionSchema = z.union([
  NativeSignoffSchema,
  selection.extend({
    role: NativeSignoffSchema.shape.role,
    reviews: z.tuple([attestation, attestation]).refine(([a,b]) => a.platform !== b.platform),
  }).strict(),
]);

export const RepairBindingSchema = z
  .object({
    parentManifest: hash,
    parentProposal: hash,
    feedback: hash,
    verification: hash,
  })
  .strict();

export type NativeIssue = z.infer<typeof NativeIssueSchema>;
export type NativeRepair = z.infer<typeof NativeRepairSchema>;
export type NativeSignoff = z.infer<typeof NativeSignoffSchema>;
export const issueLabel = (i: NativeIssue, n: number) => (i.kind === "design" ? "UI" : "QA") + (n + 1);
