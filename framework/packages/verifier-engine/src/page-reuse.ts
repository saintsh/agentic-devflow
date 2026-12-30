import { createPublicKey, randomUUID, type KeyObject } from "node:crypto";
import { realpathSync } from "node:fs";
import { join } from "node:path";
import {
  EntryReviewSchema, PageAdapterSchema, ReuseMatrixSchema, ReuseRecordSchema,
  type AutoEntryMission, type ChangeReview, type DirectReuse, type ReuseSeries, type ReuseRecord, type ReuseTarget, type ReuseTrial,
} from "@client-agent-os/core-types";
import { fingerprint, storeProof } from "./change-evidence.js";
import { formatSuite, renderEntrySuite } from "./entry-cases.js";
import { runChangeTests, NonAssertionFailure, JestTimeout, JestEnvironmentFailure } from "./jest-replay.js";
import { digest, sha256 } from "./manifest.js";
import type { AdapterModels } from "./page-adapter.js";
import { compilePage } from "./page-compiler.js";
import { planPageRepair } from "./page-gap.js";
import { discoverPage, parser } from "./page-context.js";
import { outputDirectory } from "./project-replay.js";
import { evaluateReuse, reviewPageReuse } from "./reuse-evidence.js";
import { reuseInputs } from "./reuse-subject.js";

type Inputs = ReturnType<typeof reuseInputs>;
type Sources = Inputs["origin"]["sources"];
type Preview = { path: string; expected: string; bytes?: Buffer };
interface Workspace { repoRoot: string; prior: ChangeReview; matrix: unknown }
interface Run extends Workspace { artifactsDir: string; privateKey: KeyObject; models: AdapterModels }

function runSeries(repo: string, plan: AutoEntryMission, target: string, sources: Sources, test: Preview): ReuseSeries {
  const settings = { ...plan, test: test.path };
  const baseSha256 = sha256(sources.base);
  const run = (kind: keyof Sources): ReuseSeries["dropPage"] => {
    const start = Date.now();
    if (kind !== "base" && sources[kind] === sources.base)
      return { tests: [], problem: "equivalent", durationMs: 0 };
    if (kind !== "base") {
      const ts = parser();
      const checked = ts.transpileModule(sources[kind]!, { fileName: target, reportDiagnostics: true,
        compilerOptions: { target: ts.ScriptTarget.ESNext, module: ts.ModuleKind.ESNext } });
      if (checked.diagnostics?.some(d => d.category === ts.DiagnosticCategory.Error))
        return { tests: [], problem: "invalid", durationMs: Date.now() - start };
    }
    try {
      return runChangeTests(repo, settings, [test.path], {
        target, source: sources[kind]!, baseSha256,
        suite: test.bytes ? { expected: test.expected, bytes: test.bytes } : undefined,
      });
    } catch (error) {
      if (kind !== "base" && error instanceof NonAssertionFailure)
        return { ...error.report, inconclusive: true as const };
      if (kind !== "base" && error instanceof JestTimeout)
        return { tests: [], problem: "timeout", durationMs: Date.now() - start };
      if (kind !== "base" && error instanceof JestEnvironmentFailure)
        return { tests: [], problem: "environment", durationMs: Date.now() - start };
      throw Error([target, test.path, kind, (error as Error).message].join(" · "), { cause: error });
    }
  };
  const base = run("base");
  if (base.problem || base.tests.some(t => t.status !== "passed")) throw Error("目标基线未全绿，不能计算检出率 · " + test.path);
  // Prioritize the previous defect, then lost data, then duplicate data.
  const withinPage = sources.withinPage ? run("withinPage") : undefined;
  return { base, withinPage, dropPage: run("dropPage"), appendAll: run("appendAll") };
}

function discoverReuse(repo: string, plan: AutoEntryMission, target: ReuseTarget, sources: Sources) {
  let ctx;
  try {
    ctx = discoverPage(repo, { ...plan, ...target, test: target.reference, suites: [target.reference] });
  } catch (err) {
    if (!(err instanceof Error) || !/^(需要唯一的|需要直接导出|缺少可模拟)/.test(err.message)) throw err;
    return err.message;
  }
  if (ctx.dropPage !== sources.dropPage || ctx.appendAll !== sources.appendAll)
    throw Error("自动适配与工程用例未使用相同的错误实现");
  return ctx;
}

// No synthetic reference or fallback counts as a successful hook measurement.
export async function tryDirectReuse(repo: string, plan: AutoEntryMission, target: ReuseTarget,
  models: AdapterModels, inputs: Pick<Inputs, "samples">, sources: Sources): Promise<DirectReuse> {
  if (target.policy !== "first") return { stage: "policy" };
  const ctx = discoverReuse(repo, plan, target, sources);
  if (typeof ctx === "string") return { stage: "discovery", reason: ctx };
  const { json, usage: generation } = await models.design(ctx.context);
  const parsed = PageAdapterSchema.safeParse(json);
  if (!parsed.success) return { stage: "binding", generation, reason: "标识符不符合适配器约束" };
  let harness;
  try { harness = compilePage(ctx, parsed.data); }
  catch (error) {
    if (!(error instanceof Error) || error.constructor !== Error) throw error;
    return { stage: "binding", generation, reason: error.message };
  }
  const { code } = renderEntrySuite(harness, ctx.trace, { samples: inputs.samples });
  const bytes = formatSuite(join(repo, plan.appDir), target.reference, code);
  const response = await models.review({ context: ctx.context, trace: ctx.trace, test: bytes.toString() });
  const review = EntryReviewSchema.parse({ decision: response.json, usage: response.usage });
  const evidence = { generation, review, testSha256: sha256(bytes) };
  if (review.decision.verdict !== "pass") return { ...evidence, stage: "review" };
  const reports = runSeries(repo, plan, target.source, sources, { path: target.reference, expected: ctx.reference.sha256, bytes });
  return { ...evidence, stage: "executed", designSha256: digest(parsed.data), event: ctx.event, reports };
}

export function checkReuseWorkspace(options: Workspace, record: ReuseRecord) {
  const matrix = ReuseMatrixSchema.parse(options.matrix);
  const repo = realpathSync(options.repoRoot);
  const { control, targets } = reuseInputs(repo, options.prior, matrix);
  const { reports, ...saved } = record.control;
  if (digest(matrix) !== record.matrixSha256 || digest(control) !== digest(saved) ||
      record.head !== options.prior.proposal.plan.head || targets.length !== record.trials.length)
    throw Error("复用评测清单或基准变化");
  targets.forEach(({ info, transfer, sources, reference }, i) => {
    const { direct, existing, repair, transfer: observed, ...actual } = record.trials[i]!;
    if (digest(info) !== digest(actual) || observed?.testSha256 !== (transfer && sha256(transfer)))
      throw Error("复用输入或错误版本已变化");
    const target = matrix.targets[i]!;
    if (target.policy !== "first") return;
    const extra = planPageRepair(target, reference, options.prior.proposal.plan.entry!.adapter!.design.identity,
      existing, info.versions.withinPage);
    const { reports: _, ...stamp } = repair ?? {};
    if (digest(extra?.stamp ?? {}) !== digest(stamp)) throw Error("追加用例与工作区不一致");
    const ctx = discoverReuse(repo, options.prior.proposal.plan, target, sources);
    if (typeof ctx === "string" ? direct.stage !== "discovery" || direct.reason !== ctx :
        direct.stage === "discovery" || direct.stage === "executed" && direct.event !== ctx.event)
      throw Error("入口识别结果与原始评测不符");
  });
}

// A benchmark has no apply step. Only the signed measurement is persisted, outside the app.
export async function runPageReuse(options: Run) {
  const repo = realpathSync(options.repoRoot);
  const { prior, privateKey, models } = options;
  const key = createPublicKey(privateKey);
  if (key.asymmetricKeyType !== "ed25519" ||
      [prior.developerFingerprint, prior.keyFingerprint, prior.auditorFingerprint].includes(fingerprint(key)))
    throw Error("复用评测需要独立签名密钥");
  const matrix = ReuseMatrixSchema.parse(options.matrix);
  const inputs = reuseInputs(repo, prior, matrix);
  const root = outputDirectory(options.artifactsDir, repo, "project-reuse");
  const plan = prior.proposal.plan;
  const signedTest = { path: plan.test, expected: plan.testSha256 };
  const control = { ...inputs.control, reports: runSeries(repo, plan, plan.source, inputs.origin.sources,
    { ...signedTest, bytes: inputs.seed }) };
  const trials: ReuseTrial[] = [];
  for (const [index, target] of matrix.targets.entries()) {
    const { info, sources, transfer, reference } = inputs.targets[index]!;
    const direct = await tryDirectReuse(repo, plan, target, models, inputs, sources);
    const existing = runSeries(repo, plan, target.source, sources, { path: target.reference, expected: info.referenceSha256 });
    const extra = planPageRepair(target, reference, plan.entry!.adapter!.design.identity, existing, info.versions.withinPage);
    const repair = extra && { ...extra.stamp, reports: runSeries(repo, plan, target.source, sources,
      { path: target.reference, expected: info.referenceSha256, bytes: extra.bytes }) };
    trials.push({ ...info, direct, existing, repair, transfer: transfer && {
      testSha256: sha256(transfer), reports: runSeries(repo, plan, target.source, sources, { ...signedTest, bytes: transfer }),
    } });
  }
  const record = ReuseRecordSchema.parse({
    version: "m2.6.reuse", id: randomUUID(), executedAt: new Date().toISOString(),
    head: plan.head, matrix, matrixSha256: digest(matrix), control, trials,
  });
  evaluateReuse(record);
  checkReuseWorkspace(options, record);
  storeProof(root, record.id, record, privateKey);
  return reviewPageReuse(options.artifactsDir, record.id, key.export({ type: "spki", format: "pem" }).toString());
}
