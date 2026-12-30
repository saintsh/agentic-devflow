import { join } from "node:path";
import {
  ChangePlanSchema, EntryReviewSchema, EntrySamplesSchema, PageAdapterSchema,
  type AdapterEvidence, type AutoEntryMission, type ChangePlan, type EntrySample, type EntryTrace,
  type PreviousChange, type ReplayReport,
} from "@client-agent-os/core-types";
import { checkProbes, formatSuite, renderEntrySuite } from "./entry-cases.js";
import type { GenerateSamples } from "./entry-suite.js";
import { runChangeTests } from "./jest-replay.js";
import { digest, sha256, unique } from "./manifest.js";
import { discoverPage, type PageContext } from "./page-context.js";
import { compilePage } from "./page-compiler.js";

type Response = Awaited<ReturnType<GenerateSamples>>;
export type AdapterModels = {
  design: (input: PageContext["context"]) => Promise<Response>;
  review: (input: { context: PageContext["context"]; test: string; trace: EntryTrace }) => Promise<Response>;
};

const contract = "data has exactly {current: string[], incoming: string[]}. Each array has 0-12 short nonempty ASCII IDs (letters, digits, dash, underscore). Current is unique. Expected output in first-seen order, first value per exact ID wins across and within pages. The adapter assigns different content to repeated IDs.";
const seedRequest = " Design about seven distinct cases using the provided original. Exercise adjacent and non-adjacent duplicates, overlaps, new rows and boundaries. Include passing controls for a fresh page, an empty incoming page and overlap with an old ID, plus failures on the original. Short Chinese titles.";

export function pageData(data: EntrySample["data"]) {
  const { current, incoming } = data;
  if (Object.keys(data).length !== 2 || !Array.isArray(current) || !Array.isArray(incoming) ||
      [current, incoming].some(a => a.length > 12 || a.some(id => !/^[\w-]{1,40}$/.test(id))) ||
      new Set(current).size !== current.length) throw Error("分页样本需要唯一的首页 ID 以及有效的下一页 ID");
  return { current, incoming };
}

// Predict each deliberate defect independently of the subject's implementation.
// A real control must regress on each mutant, in addition to reproducing the bug on HEAD.
export function challengeProbes(samples: EntrySample[], trace: EntryTrace, kind: "dropPage" | "appendAll") {
  let detected = false;
  const rows = samples.map(sample => {
    const { current, incoming } = pageData(sample.data);
    const all = [...current, ...incoming];
    const failed = new Set(all).size !== (kind === "dropPage" ? current.length : all.length);
    if (failed && sample.before === "passed") detected = true;
    return { ...sample, before: failed ? "failed" : "passed" };
  });
  if (!detected) throw Error("错误实现没有命中原先通过的对照 · " + kind);
  return renderEntrySuite("", trace, { samples: rows }).probes;
}

export function checkAdapterProof(plan: ChangePlan, baseSha256: string) {
  const entry = plan.entry;
  if (!entry?.adapter) return;
  const a = entry.adapter, seed = entry.learning;
  if (!seed || a.baseSha256 !== baseSha256 || a.review.decision.verdict !== "pass" ||
      seed.testSha256 !== a.reviewedSha256 || seed.contract !== contract) throw Error("分页适配器与审查或源码不符");
  unique([baseSha256, a.dropPage.sourceSha256, a.appendAll.sourceSha256], "挑战版本");
  const test = a.reference.path;
  const { probes } = renderEntrySuite("", entry.trace, { samples: seed.samples });
  checkProbes({ test, probes }, a.original, "red");
  for (const kind of ["dropPage", "appendAll"] as const) {
    checkProbes({ test, probes: challengeProbes(seed.samples, entry.trace, kind) }, a[kind].report, "red");
  }
}

function preview(repo: string, m: AutoEntryMission, ctx: PageContext, test: Buffer, source: string) {
  // Overlay the existing sibling in Jest so no worktree file exists until admission.
  // Keep its actual path in reports, distinct from the final suite on disk.
  const reference = ctx.reference;
  return runChangeTests(repo, { ...m, test: reference.path }, [reference.path], {
    target: m.source, baseSha256: sha256(ctx.base), source, suite: { expected: reference.sha256, bytes: test },
  });
}

export async function preparePage(repo: string, m: AutoEntryMission, previous: PreviousChange | undefined,
  generate: GenerateSamples, models: AdapterModels, check: () => void) {
  const ctx = discoverPage(repo, m);
  const { context, trace, reference } = ctx;
  const designed = await models.design(context);
  const design = PageAdapterSchema.parse(designed.json);
  const harness = compilePage(ctx, design);
  const generated = await generate({ title: m.title, scenario: m.scenario, trace, original: context.original, contract: contract + seedRequest });
  // Signing canonicalizes object keys. Normalize the input before rendering as
  // well so an equivalent model response always reconstructs the same bytes.
  const samples = EntrySamplesSchema.parse(generated.json).samples.map(s => ({ ...s, data: pageData(s.data) }));
  unique(samples.map(s => digest(s.data)), "分页样本");
  const drop = challengeProbes(samples, trace, "dropPage");
  const append = challengeProbes(samples, trace, "appendAll");
  const { probes, samplesSha256, code } = renderEntrySuite(harness, trace, { samples });
  const test = formatSuite(join(repo, m.appDir), m.test, code);
  const testSha256 = sha256(test);
  check();
  const response = await models.review({ context, test: test.toString(), trace });
  const review = EntryReviewSchema.parse({ decision: response.json, usage: response.usage });
  if (review.decision.verdict !== "pass") throw Error("适配器独立审查未通过 · " + review.decision.summary);
  check();
  function run(source: string, expected: ChangePlan["probes"]): ReplayReport {
    const report = preview(repo, m, ctx, test, source);
    checkProbes({ test: reference.path, probes: expected }, report, "red");
    return report;
  }
  const original = run(ctx.base, probes);
  const challenge = (source: string, expected: ChangePlan["probes"]) =>
    ({ sourceSha256: sha256(source), report: run(source, expected) });
  const adapter: AdapterEvidence = { kind: "paged-hook-v1", design, reference, generation: designed.usage,
    review, reviewedSha256: testSha256, baseSha256: sha256(ctx.base), original,
    dropPage: challenge(ctx.dropPage, drop), appendAll: challenge(ctx.appendAll, append) };
  const plan = ChangePlanSchema.parse({
    ...m, testSha256, probes,
    entry: { trace, previous, harnessSha256: sha256(harness), samplesSha256, generation: generated.usage, adapter,
      learning: { samples, bytes: test.length, testSha256, contract, reviewBaseline: false } },
  });
  checkAdapterProof(plan, adapter.baseSha256);
  return { test, plan };
}

// Recompile from tracked fixtures. Never trust a prepared plan to authorize an arbitrary test.
export function checkPageWorkspace(repo: string, plan: ChangePlan, test: Buffer, replay = false) {
  const entry = plan.entry!, a = entry.adapter!, seed = entry.learning!;
  const ctx = discoverPage(repo, plan);
  checkAdapterProof(plan, sha256(ctx.base));
  const harness = compilePage(ctx, a.design);
  const samples = seed.samples.map(s => ({ ...s, data: pageData(s.data) }));
  const { code } = renderEntrySuite(harness, ctx.trace, { samples });
  const fresh = formatSuite(join(repo, plan.appDir), plan.test, code);
  if (digest(ctx.reference) !== digest(a.reference) || digest(ctx.trace) !== digest(entry.trace) ||
      sha256(harness) !== entry.harnessSha256 || sha256(fresh) !== seed.testSha256 ||
      !fresh.equals(test.subarray(0, seed.bytes))) throw Error("自动适配器或调用链已变化");
  for (const kind of ["dropPage", "appendAll"] as const) {
    if (sha256(ctx[kind]) !== a[kind].sourceSha256) throw Error("错误版本与原版不符");
    if (replay) checkProbes({ test: a.reference.path, probes: challengeProbes(seed.samples, ctx.trace, kind) },
      preview(repo, plan, ctx, fresh, ctx[kind]), "red");
  }
}
