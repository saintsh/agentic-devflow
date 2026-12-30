import { z } from "zod";
import { ReplayReportSchema, ReplayRunId, replayFields } from "./project-replay.js";

import { AuditDecisionSchema, BaselineReviewSchema, ChangeAttemptSchema, EntryBindingSchema, EntryEvidenceSchema,
  EntrySampleSchema, GenerationSchema as timing, LearningPolicySchema, priorChanges } from "./entry-validation.js";

const { label, relative, hash, revision } = replayFields;
const count = z.number().int().nonnegative();
const method = z.object({ method: label, title: label });
const probe = z.discriminatedUnion("before", [
  method.extend({ before: z.literal("passed") }).strict(),
  method.extend({ before: z.literal("failed"), expected: z.boolean() }).strict(),
]);

const identifier = z.string().regex(/^[a-zA-Z_]\w*$/);
const caller = z.object({
  source: relative, argument: z.number().int().min(0).max(15), from: identifier, to: identifier,
}).strict();

// One function, optional argument forwarding, a new suite and existing regression suites.
const changeInput = z.object({
  project: label, reqId: z.string().regex(/^[\w-]{1,96}$/), title: label, scenario: label,
  head: revision, appDir: relative, testRoot: relative, pnpmHoisted: z.boolean(),
  requirement: relative, source: relative, symbol: identifier, caller: caller.optional(),
  test: relative, suites: z.array(relative).min(1).max(12),
}).strict();
export const AutoEntryMissionSchema = changeInput.omit({ caller: true }).strict();
export type AutoEntryMission = z.infer<typeof AutoEntryMissionSchema>;
export const EntryMissionSchema = AutoEntryMissionSchema.extend({
  binding: EntryBindingSchema.optional(), learning: LearningPolicySchema.optional(),
  preserve: z.array(EntrySampleSchema).min(1).max(15).optional(),
  harnessSha256: hash, contract: z.string().min(1).max(1800),
}).strict();
export type EntryMission = z.infer<typeof EntryMissionSchema>;
export const ChangePlanSchema = changeInput.extend({
  testSha256: hash, probes: z.array(probe).min(2).max(64), entry: EntryEvidenceSchema.optional(),
}).strict().superRefine((p, ctx) => {
  const fail = (message: string) => ctx.addIssue({ code: "custom", message });
  if (!p.requirement.endsWith(".md") || !p.source.startsWith(p.testRoot + "/") ||
      !/\.ts$/.test(p.source) || /__tests__|__mocks__|\.(spec|test|d)\./.test(p.source))
    fail("请指定需求文档和业务 TypeScript 文件");
  if (p.caller && (p.caller.from === p.caller.to || p.caller.source === p.source ||
      !p.caller.source.startsWith(p.testRoot + "/") || !/\.tsx?$/.test(p.caller.source) ||
      /__tests__|__mocks__|\.(spec|test|d)\./.test(p.caller.source))) fail("调用点必须是独立的业务文件且参数确实发生变化");
  if (p.entry) {
    if (p.caller || p.appDir !== "apps/reference" || p.testRoot !== "RN") fail("入口验证仅支持单函数 Reference 变更");
    const events = p.entry.trace.routes.map(r => r.event);
    if (new Set(events).size !== events.length || p.probes.some(probe => !events.includes(probe.method.split(" ")[0]!)))
      fail("必须明确区分每个入口事件");
    const sets = events.map(e => p.probes.filter(c => c.method.startsWith(e + " "))
      .map(c => c.method.slice(e.length) + "/" + c.before).sort());
    if (sets.some(rows => !rows.length || JSON.stringify(rows) !== JSON.stringify(sets[0]))) fail("每个入口必须执行同一组用例");
    const { adapter, learning, binding } = p.entry;
    if (adapter && (binding || !learning || !p.suites.includes(adapter.reference.path) ||
        adapter.review.decision.verdict !== "pass" || adapter.reviewedSha256 !== learning.testSha256 ||
        events.length !== 1 || !events[0]?.startsWith("action"))) fail("自动适配器缺少独立审查、冻结套件或分页入口");
    const automatic = p.entry.discovered;
    if (automatic) {
      const { discovery: d, review } = automatic;
      const expected = "action" + d.handler[0]!.toUpperCase() + d.handler.slice(1);
      if (adapter || binding || !learning || review.decision.verdict !== "pass" ||
          automatic.reviewedSha256 !== learning.testSha256 || events.length !== 1 || events[0] !== expected ||
          d.request.project !== p.project || d.request.reqId !== p.reqId || d.request.title !== p.title ||
          d.request.scenario !== p.scenario || !d.affected.includes(d.reference) ||
          d.affected.some(s => !p.suites.includes(s))) fail("自主定位的入口、测试或需求证据不一致");
    }
    if (!adapter && !automatic && events.some(e => e.startsWith("action"))) fail("操作入口缺少适配器验证");
    const history = priorChanges(p.entry.previous);
    const priorPaths = history.flatMap(record => [...record.sources, record.test].map(f => f.path));
    if (new Set(history.map(r => r.run)).size !== history.length ||
        new Set(priorPaths).size !== priorPaths.length || history.some(r => !p.suites.includes(r.test.path)) ||
        priorPaths.some(path => !path.startsWith(p.testRoot + "/") || [p.source, p.test].includes(path)))
      fail("前序变更重复、路径重叠或缺少回归");
  }
  const suites = [p.test, ...p.suites];
  if (!p.test.includes("/__tests__/") || new Set(suites).size !== suites.length ||
      suites.some(f => !f.startsWith(p.testRoot + "/") || !/\.test\.[jt]sx?$/.test(f)))
    fail("新增套件与工程回归文件必须不同且位于测试目录");
  if (new Set(p.probes.map(t => t.method)).size !== p.probes.length ||
      !p.probes.some(t => t.before === "failed") || !p.probes.some(t => t.before === "passed"))
    fail("需要唯一的新增断言和原有行为对照");
});
export type ChangePlan = z.infer<typeof ChangePlanSchema>;

export const ChangeEditsSchema = z.object({
  edits: z.array(z.object({
    find: z.string().min(1).max(1200), replace: z.string().max(1600),
  }).strict()).min(1).max(8),
}).strict();

export const ChangeProposalSchema = z.object({
  version: z.literal("m2.2.proposal"), id: ReplayRunId, createdAt: z.string().datetime(),
  plan: ChangePlanSchema, requirementSha256: hash, tree: revision, baseSha256: hash, candidateSha256: hash,
  original: z.string().min(1).max(8000), replacement: z.string().min(1).max(9000),
  caller: z.object({
    original: label, replacement: label, baseSha256: hash, candidateSha256: hash,
  }).strict().optional(),
  red: ReplayReportSchema, baseline: ReplayReportSchema,
  generation: timing, driver: z.literal("codex-cli"),
  baselineReview: BaselineReviewSchema.optional(),
  attempts: z.array(ChangeAttemptSchema).min(1).max(3).optional(),
}).strict().refine(p => !!p.caller === !!p.plan.caller, "缺少调用点变更凭据");
export type ChangeProposal = z.infer<typeof ChangeProposalSchema>;
const bundle = z.object({ sha256: hash, size: count.positive(), durationMs: count }).strict();
export const ChangeReceiptSchema = z.object({
  version: z.literal("m2.2.verified"), id: ReplayRunId, verifiedAt: z.string().datetime(),
  proposalSha256: hash, candidateSha256: hash, testSha256: hash, green: ReplayReportSchema, regression: ReplayReportSchema,
  checks: z.object({ lintMs: count, typecheckMs: count, integrityMs: count }).strict(),
  fingerprint: hash, android: bundle, ios: bundle,
}).strict();
export type ChangeReceipt = z.infer<typeof ChangeReceiptSchema>;
export const ChangeAuditSchema = z.object({
  version: z.literal("m2.2.audit"), id: ReplayRunId, reviewedAt: z.string().datetime(),
  receiptSha256: hash, verifierFingerprint: hash, decision: AuditDecisionSchema,
  driver: z.literal("codex-cli"), usage: timing,
}).strict();
export type ChangeAudit = z.infer<typeof ChangeAuditSchema>;
export interface ChangeReview {
  proposal: ChangeProposal;
  receipt: ChangeReceipt;
  developerFingerprint: string;
  keyFingerprint: string;
  audit?: ChangeAudit;
  auditorFingerprint?: string;
  regressionScope?: { directlyRelated: number; historical: number; missedFailures: number; skipped: 0 };
  result: { passed: boolean; qaReady: false; integrationReady: false };
}
