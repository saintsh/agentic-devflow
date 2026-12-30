// Optional React Native adapter. A deployment owns this profile, never a task,
// model response, browser request or checked-out client project.
import { readFileSync, lstatSync } from "node:fs";
import { isAbsolute } from "node:path";
import { z } from "zod";

const qualifiedName = z.string().max(180).regex(/^[a-zA-Z][a-zA-Z0-9_]*(?:\.[a-zA-Z][a-zA-Z0-9_]*)+$/);
const product = z.string().max(64).regex(/^[A-Za-z][A-Za-z0-9_-]*$/);
const digest = z.string().regex(/^[a-f0-9]{64}$/).refine(value => !/^0+$/.test(value));
const pair = z.object({ sourcePin: digest, suitePin: digest }).strict();

// Keep the set of approved dependency files in the adapter. Configuration
// supplies expected digests only and cannot introduce a new file or command.
const pods = z.object({
  lockDigest: digest,
  specs: z.object({ Yoga: digest, ReactNativeDependencies: digest, "hermes-engine": digest }).strict(),
  archives: z.object({
    "ReactNativeDependencies-artifacts/reactnative-dependencies-0.85.0-debug.tar.gz": digest,
    "ReactNativeDependencies-artifacts/reactnative-dependencies-0.85.0-release.tar.gz": digest,
    "hermes-engine-artifacts/hermes-ios-250829098.0.10-debug.tar.gz": digest,
    "hermes-engine-artifacts/hermes-ios-250829098.0.10-release.tar.gz": digest,
  }).strict(),
}).strict();

export const ReferenceTargetSchema = z.object({
  appId: qualifiedName,
  androidActivity: qualifiedName,
  iosProduct: product,
  iosScheme: product,
  shared: z.object({
    client: pair.optional(), media: pair.optional(), numeric: pair.optional(),
    command: pair.optional(), campaign: pair.optional(),
  }).strict().default({}),
  pods: pods.optional(),
}).strict();

export function loadReferenceTarget(file?: string) {
  if (file === undefined) return ReferenceTargetSchema.parse({
    appId: "org.example.reference", androidActivity: "org.example.reference.MainActivity",
    iosProduct: "Reference", iosScheme: "Reference",
  });
  if (!isAbsolute(file)) throw new Error("AOS_REFERENCE_PROFILE must be an absolute path");
  const stat = lstatSync(file);
  if (!stat.isFile() || stat.size > 65536) throw new Error("Expected a regular profile of at most 64 KiB");
  try {
    return ReferenceTargetSchema.parse(JSON.parse(readFileSync(file, "utf8")));
  } catch {
    throw new Error("Invalid reference profile. See config/reference.example.json");
  }
}

export const referenceTarget = loadReferenceTarget(process.env.AOS_REFERENCE_PROFILE);
