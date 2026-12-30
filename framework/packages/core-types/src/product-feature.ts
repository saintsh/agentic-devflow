import { z } from "zod";

const text = z.string().trim().min(1).max(800);
const path = z
  .string()
  .regex(/^(?:screens|services|components|hooks)\/(?:[\w-]+\/)*[\w-]+(?:\.[\w-]+)*\.tsx?$/)
  .max(200);
export const FeaturePlanSchema = z
  .object({
    screen: text,
    operation: text,
    findings: z.array(text).min(1).max(12),
    risks: z.array(text).min(1).max(12),
    entries: z
      .array(z.object({ source: path, test: path, reason: text }).strict())
      .min(2)
      .max(6),
    acceptance: z
      .array(z.object({ quote: text, observe: text }).strict())
      .min(1)
      .max(16),
    contract: z
      .object({
        frame: text,
        confirm: text,
        dismiss: text,
        route: text,
        method: text,
        keys: z.array(text).min(1).max(10),
        status: text,
      })
      .strict(),
  })
  .strict();
const fragment = z
  .string()
  .min(1)
  .max(9000)
  .refine((x) => !x.includes("\0") && !x.includes("\r"));
export const FeatureDraftSchema = z
  .object({
    units: z
      .array(
        z
          .object({
            file: path,
            edits: z
              .array(z.object({ before: fragment, after: z.union([fragment, z.literal("")]) }).strict())
              .min(1)
              .max(16),
            test: z
              .object({
                title: z
                  .string()
                  .trim()
                  .min(6)
                  .max(150)
                  .regex(/^[^\\\x00-\x1f]+$/),
                body: fragment,
              })
              .strict(),
          })
          .strict(),
      )
      .min(2)
      .max(6),
    review: z.array(text).min(2).max(12),
  })
  .strict();
export type FeatureDraft = z.infer<typeof FeatureDraftSchema>;
export type FeaturePlan = z.infer<typeof FeaturePlanSchema>;
export type FeatureScope = {
  units: { source: string; test: string }[];
  regression: string[];
  zones: { file: string; from: string; until?: string }[];
  observation?: { test: string; before: string; after: string };
  harness?: { test: string; setup: string; teardown: string }[];
  known: { target: "rn" | "node"; suite: string; method: string; matcher: string }[];
};
export type FeatureProbe = { suite: string; method: string; red: boolean; code: string };

const entry = FeatureDraftSchema.shape.units.element;
export const FeatureTestsSchema = z
  .object({
    cases: z
      .array(entry.pick({ file: true, test: true }))
      .min(2)
      .max(6),
  })
  .strict();
export const FeatureEditsSchema = z
  .object({
    units: z
      .array(entry.pick({ file: true, edits: true }))
      .min(2)
      .max(6),
    review: FeatureDraftSchema.shape.review,
  })
  .strict();

// The repair model supplies only short local replacements. A host-composed
// result may span an entire previously registered function, bounded to 30k.
export const FeatureCorrectionSchema = z
  .object({
    units: z
      .array(entry.pick({ file: true, edits: true }))
      .min(1)
      .max(6),
    review: FeatureDraftSchema.shape.review,
  })
  .strict();
