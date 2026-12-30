import { z } from "zod";
const hash = z.string().regex(/^[a-f0-9]{64}$/);
export const ProductDecisionSchema = z
  .object({
    ticket: z.string().regex(/^prd-[a-f0-9]{24}$/),
    subject: hash,
    cursor: hash,
    action: z.enum(["answer", "accept", "return"]),
    note: z
      .string()
      .trim()
      .min(2)
      .max(1000)
      .regex(/^[^\x00-\x08\x0b-\x1f]+$/),
  })
  .strict();
export type ProductDecision = z.infer<typeof ProductDecisionSchema>;
export const productRoles = ["requester", "designer", "qa"] as const;
export type ProductRole = (typeof productRoles)[number];
export type ProductReviewItem = {
  ticket: string;
  subject: string;
  receipt?: string;
  binding?: string;
  revision: number;
  cursor: string;
  phase: "waiting" | "question" | "changes" | "pending" | "reviewed";
  decisions: {
    actor: string;
    role: ProductRole;
    action: ProductDecision["action"];
    note: string;
    at: string;
    active: boolean;
  }[];
  next: { id: string; revision: number; reason: string; source: ProductRole } | null;
  allowed: ProductDecision["action"][];
  pending: ProductRole[];
};
export type ProductReviewView = {
  mode: "isolated" | "enterprise";
  module: string;
  actor: string;
  role: string;
  items: ProductReviewItem[];
  readiness?: ProductReadiness | null;
  canRelease: false;
};

export type ProductReadiness = {
  releaseId: string;
  integrationHash: string;
  kind: "isolated" | "enterprise";
  count: number;
  tests: number;
  checks: number;
  reviewed: number;
  nativeBuild: boolean;
  runtime: boolean;
  blockers: ("team" | "identity" | "build" | "devices" | "mismatch")[];
  readyForApproval: boolean;
  canRelease: false;
};
