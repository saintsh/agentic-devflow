import { z } from "zod";
import type { NativeManifest } from "./native-code.js";
const id = z.string().regex(/^[\w-]{1,160}$/);
const key = z.string().regex(/^reference\/[\w/-]+$/);
const sha = z.string().regex(/^[a-f0-9]{64}$/);
const text = z.string().trim().min(1).max(256);
const count = z.number().positive().int().safe();
const path = z.string().min(1).max(1024);
const version = text.max(100);
export const ReleaseConfigSchema = z
  .object({
    schemaVersion: z.literal("m3.reference.v1"),
    publicKey: z.string().max(512),
    objects: path,
    profiles: z
      .array(z.object({ profile: path, authority: path }).strict())
      .min(2)
      .max(24),
    probes: z
      .array(
        z
          .object({
            modules: z.array(key).min(2).max(12),
            suite: path,
            tests: z.string().min(1).max(24000),
            methods: z.array(text).min(1).max(40),
          })
          .strict()
      )
      .min(1)
      .max(20),
  })
  .strict();
export type ReleaseConfig = z.infer<typeof ReleaseConfigSchema>;
const selection = z.object({ version, snapshot: sha, include: z.array(id).min(1).max(12) }).strict();
export const ReleaseRequestSchema = z.discriminatedUnion("action", [
  selection.extend({ action: z.literal("develop") }),
  selection.extend({
    action: z.literal("freeze"),
    previous: id.nullable(),
    requestId: id,
    reason: text,
    rollback: text,
  }),
]);
export type ReleaseRequest = z.infer<typeof ReleaseRequestSchema>;
export type ReleaseItem = {
  reqId: string;
  revision: number;
  module: string;
  title: string;
  priority: string;
  owner: string;
  epic: string;
  due: string;
  dependsOn: string[];
  files: string[];
  profile?: string;
  policy?: string;
  candidateId?: string;
  manifestHash?: string;
  scope?: string;
  readyForIntegration: boolean;
  blocked?: string;
};
export type ReleaseTicket = {
  schemaVersion: "m3.integration.v1";
  id: string;
  previous: string | null;
  version: string;
  channel: "internal";
  requestId: string;
  snapshot: string;
  reason: string;
  rollback: string;
  actor: string;
  at: string;
  config: string;
  keyId: string;
  planned: ReleaseItem[];
  included: string[];
  deferred: string[];
  head: string;
  tree: string;
  baseline: string;
  patch: string;
  probes: string[];
  conflicts: string[];
};
export type ReleaseWork = { ticket: ReleaseTicket; manifests: NativeManifest[] };
const bundle = z.object({ sha256: sha, size: count, fingerprint: sha }).strict();
const base = z
  .object({ schemaVersion: z.literal("m3.regression.v1"), ticket: sha, finishedAt: z.string().datetime() })
  .strict();
export const ReleaseReceiptSchema = z
  .object({
    proof: z.discriminatedUnion("status", [
      base.extend({
        status: z.literal("failed"),
        stage: z.enum(["input", "merge", "regression", "combination", "bundle", "archive"]),
        reason: text,
      }),
      base.extend({
        status: z.literal("verified"),
        treeHash: sha,
        evidence: sha,
        fingerprint: sha,
        ios: bundle,
        android: bundle,
        suites: count,
        tests: count,
        methods: sha,
        resources: sha,
        resourceCount: count,
        members: z
          .array(
            z.object({ manifestHash: sha, tests: count, published: count, independent: count, callers: count }).strict()
          )
          .min(1)
          .max(12),
        probes: z.array(z.object({ id: sha, methods: z.array(text).min(1).max(40) }).strict()).max(20),
      }),
    ]),
    signature: z.string().regex(/^[A-Za-z0-9+/]{86}==$/),
  })
  .strict();
export type ReleaseReceipt = z.infer<typeof ReleaseReceiptSchema>;
export type ReleaseProof = ReleaseReceipt["proof"];
