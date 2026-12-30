import { z } from "zod";

const label = z.string().min(1).max(400).regex(/^[^\r\n\0]+$/);
const relative = z.string().max(512).regex(/^(?:[\w@+-][\w@.+-]*\/)*\.?[\w@+-][\w@.+-]*$/);
const hash = z.string().regex(/^[a-f0-9]{64}$/);
const revision = z.string().regex(/^([a-f0-9]{40}|[a-f0-9]{64})$/);
const platform = z.object({
  project: relative, appId: z.string().regex(/^[\w-]+(?:\.[\w-]+)+$/),
  bundle: relative, marker: relative,
}).strict();
const node = z.string().regex(/^\d+:\d+$/);
const dimension = z.number().int().positive().max(4096);
const value = z.union([z.boolean(), z.number().finite()]);
const sample = z.union([value, z.array(value).max(24)]);
export const replayFields = { label, relative, hash, revision };
const status = z.enum(["passed", "failed"]);
const failure = z.object({ matcher: z.string().regex(/^\w+$/), expected: sample.optional(), actual: sample.optional() }).strict();

// Only the trusted local runner consumes paths. Nothing here is an execution command.
export const ProjectReplayProfileSchema = z.object({
  project: label, reqId: z.string().regex(/^[\w-]{1,96}$/), title: label, scenario: label,
  head: revision, fix: revision, appDir: relative, testRoot: relative, source: relative,
  lockfile: relative, pnpmHoisted: z.boolean().default(false),
  environment: z.enum(["dev", "test", "uat"]), environmentFile: relative,
  android: platform.extend({ outputMetadata: relative.optional() }), ios: platform,
  design: z.object({
    fileKey: z.string().regex(/^[\w-]{8,100}$/), frame: node, node, source: relative,
    width: dimension, height: dimension, sha256: hash,
  }).strict(),
  probeSha256: hash,
  probes: z.array(z.object({ title: label, method: label, before: status, failure: failure.optional() }).strict()).min(2).max(64),
  suites: z.array(relative).min(1).max(20),
  checks: z.array(z.object({ title: label, suite: relative, method: label }).strict()).min(1).max(64),
}).strict().superRefine((p, ctx) => {
  const error = (message: string) => ctx.addIssue({ code: "custom", message });
  if (!p.probes.some(c => c.before === "failed") || !p.probes.some(c => c.before === "passed"))
    error("必须同时指定复现用例和前后均通过的对照用例");
  if (p.probes.some(c => c.before === "passed" && c.failure)) error("对照方法不能指定失败值");
  for (const names of [p.suites, p.probes.map(c => c.method), p.checks.map(c => c.suite + "#" + c.method)])
    if (new Set(names).size !== names.length) error("用例或套件重复");
  if (!/\.[jt]sx?$/.test(p.source) || /(__tests__|__mocks__|[.](spec|test)[.])/.test(p.source) ||
      !p.source.startsWith(p.testRoot + "/") || p.suites.some(f => !f.startsWith(p.testRoot + "/") || !/\.(spec|test)\.[jt]sx?$/.test(f)) ||
      p.checks.some(c => !p.suites.includes(c.suite)) || p.suites.some(s => !p.checks.some(c => c.suite === s)))
    error("业务源文件、测试目录与断言映射不一致");
});
export type ProjectReplayProfile = z.infer<typeof ProjectReplayProfileSchema>;

const host = z.object({ projectSha256: hash, bundleSha256: hash, marker: hash }).strict();
export const ReplayRunId = z.string().uuid();
export const ProjectReplayReceiptSchema = z.object({
  version: z.literal("m2.1.rn"), id: ReplayRunId, executedAt: z.string().datetime(),
  profile: ProjectReplayProfileSchema, tree: revision, parent: revision,
  beforeSha256: hash, afterSha256: hash, inputsSha256: hash,
  nodeVersion: label, jestVersion: label, reactNative: label,
  android: host.extend({ localOutput: z.enum(["missing", "id-mismatch", "id-only", "unreadable"]) }),
  ios: host,
  reports: z.object({ before: hash, after: hash, regression: hash }).strict(),
}).strict();
export type ProjectReplayReceipt = z.infer<typeof ProjectReplayReceiptSchema>;
export const ReplayReportSchema = z.object({
  durationMs: z.number().int().nonnegative(),
  tests: z.array(z.object({ suite: relative, method: label, status, matcher: z.string().regex(/^\w+$/).optional(), expected: sample.optional(), actual: sample.optional() }).strict()).min(1).max(5000),
}).strict();
export type ReplayReport = z.infer<typeof ReplayReportSchema>;
export const ReplayTrustSchema = z.array(z.object({
  run: ReplayRunId, publicKey: z.string().max(512).startsWith("-----BEGIN PUBLIC KEY-----"),
  developerKey: z.string().max(512).startsWith("-----BEGIN PUBLIC KEY-----").optional(),
  auditorKey: z.string().max(512).startsWith("-----BEGIN PUBLIC KEY-----").optional(),
  label: label.optional(), kind: z.literal("reuse").optional(),
}).strict().refine(t => t.kind === "reuse" ? !t.developerKey && !t.auditorKey : !t.auditorKey || t.developerKey, "复用报告单独验签，审查公钥需要开发公钥")).max(50).refine(list => list.length === new Set(list.map(t => t.run)).size, "回放编号重复");
export type ReplayTrust = z.infer<typeof ReplayTrustSchema>;
export interface ProjectReplayReview {
  receipt: ProjectReplayReceipt;
  reports: Record<"before" | "after" | "regression", ReplayReport>;
  result: {
    reproduced: boolean; recovered: boolean; regressionPassed: number; passed: boolean;
    qaReady: false; integrationReady: false;
  };
  keyFingerprint: string;
}
