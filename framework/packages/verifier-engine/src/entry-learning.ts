import { join } from "node:path";
import {
  ChangePlanSchema, EntryCounterexampleSchema, EntrySamplesSchema, PromotionSchema,
  type ChangeAttempt, type ChangePlan, type EntrySample, type Promotion, type ReplayReport,
} from "@client-agent-os/core-types";
import { digest, sha256, unique } from "./manifest.js";
import { childData } from "./child-count.js";
import { pageData } from "./page-adapter.js";
import { formatSuite, renderEntrySuite, checkProbes } from "./entry-cases.js";

type Review = NonNullable<ChangeAttempt["review"]>;
type Stamp = Pick<Promotion, "bytes" | "testSha256">;
export type GenerateCounterexample = (task: {
  scenario: string; contract: string; decision: Review["decision"]; reviewed: string; samples: EntrySample[];
}) => Promise<{ json: unknown; usage: Promotion["usage"] }>;

function shape(data: EntrySample["data"]) {
  return digest(Object.entries(data).map(([k, v]) => [k, Array.isArray(v) ? "array" : typeof v]).sort());
}

function checkSample(samples: EntrySample[], sample: Omit<EntrySample, "before">) {
  if (!samples.some(s => shape(s.data) === shape(sample.data)) ||
      samples.some(s => s.id === sample.id || digest(s.data) === digest(sample.data)))
    throw Error("反例必须使用既有数据结构和全新的输入与编号");
}

export function withSamples(plan: ChangePlan, samples: EntrySample[], stamp: Stamp): ChangePlan {
  const entry = plan.entry!;
  const { probes, samplesSha256 } = renderEntrySuite("", entry.trace, { samples });
  return ChangePlanSchema.parse({ ...plan, testSha256: stamp.testSha256, probes, entry: { ...entry, samplesSha256 } });
}

export function checkSuiteStamp(test: Buffer, stamp: Stamp) {
  if (stamp.bytes > test.length || sha256(test.subarray(0, stamp.bytes)) !== stamp.testSha256)
    throw Error("已冻结套件被改写");
}

// Only the new methods may turn red on a previously green candidate. A baseline replay
// must reproduce the existing failures too. Errors, skipped methods and other matchers fail closed.
function checkReplay(plan: ChangePlan, report: ReplayReport, sample: EntrySample, baseline: boolean) {
  const probes = plan.probes.map(c => c.method.endsWith(" " + sample.id)
    ? { ...c, before: "failed" as const, expected: true }
    : baseline ? c : { method: c.method, title: c.title, before: "passed" as const });
  checkProbes({ ...plan, probes }, report, "red");
  if (baseline && sample.before !== "failed") throw Error("原版审查反例必须在原版失败");
}

// Rebuild each version's method set instead of accepting a mutable list from the proposer.
export function evidenceHistory(final: ChangePlan, test?: Buffer) {
  const seed = final.entry?.learning;
  const samples = [...(seed?.samples ?? [])];
  if (seed) {
    if (!test) throw Error("缺少反例套件");
    checkSuiteStamp(test, seed);
    unique(samples.map(row => digest(row.data)), "原始样本");
  }
  let stamp: Stamp | undefined = seed;
  let plan = seed ? withSamples(final, samples, seed) : final;
  return {
    current: () => plan,
    advance(target: string, review?: Review, promotion?: Promotion, baseline = false) {
      if (!seed || review?.decision.verdict !== "changes_requested") {
        if (promotion) throw Error("缺少退回意见，无法追加反例");
        return;
      }
      if (!promotion || !stamp || promotion.targetSha256 !== target ||
          promotion.decisionSha256 !== digest(review.decision) || promotion.bytes <= stamp.bytes)
        throw Error("审查意见、目标版本与反例记录不一致");
      checkSuiteStamp(test!, promotion);
      if (final.entry?.adapter) pageData(promotion.sample.data);
      if (final.entry?.discovered) childData(promotion.sample.data);
      checkSample(samples, promotion.sample);
      samples.push(promotion.sample);
      stamp = promotion;
      plan = withSamples(plan, samples, stamp);
      checkReplay(plan, promotion.replay, promotion.sample, baseline);
    },
    finish() {
      if (digest(plan) !== digest(final) || (stamp && stamp.bytes !== test?.length))
        throw Error("最终套件与审查反例不一致");
    },
  };
}

// The LLM supplies literal inputs. The adapter computes the expected result and Jest
// determines whether the untouched HEAD passes. Never let the model declare a reproduction.
export async function reproduceFinding(input: {
  repo: string; plan: ChangePlan; samples: EntrySample[]; test: Buffer; targetSha256: string;
  reviewed: string; review: Review; baseline: boolean; generate: GenerateCounterexample;
  run: (test: Buffer, original: boolean) => ReplayReport; check: () => void;
}) {
  const { plan, samples, test, review, baseline, targetSha256, reviewed } = input;
  const entry = plan.entry!;
  if (review.decision.verdict !== "changes_requested" || !entry.learning) throw Error("没有可转化的退回意见");
  const events = entry.trace.routes.map(r => r.event);
  if (samples.length >= 16 || (samples.length + 1) * events.length > 64) throw Error("没有剩余反例预算");
  const { usage, json } = await input.generate({ scenario: plan.scenario, contract: entry.learning.contract,
    decision: review.decision, reviewed, samples });
  input.check();
  const literal = EntryCounterexampleSchema.parse(json);
  if (entry.adapter) pageData(literal.data);
  if (entry.discovered) childData(literal.data);
  checkSample(samples, literal);
  const block = [
    "", "for (const event of " + JSON.stringify(events) + ") {",
    "  test(event + ' " + literal.id + "', async () => {",
    "    expect(await exercise(event, " + JSON.stringify(literal.data) + ")).toBe(true);",
    "  });", "}", "",
  ].join("\n");
  const expanded = formatSuite(join(input.repo, plan.appDir), plan.test, test.toString() + block);
  const stamp = { testSha256: sha256(expanded), bytes: expanded.length };
  checkSuiteStamp(expanded, { bytes: test.length, testSha256: plan.testSha256 });
  const replay = input.run(expanded, baseline);
  input.check();
  const rejected: EntrySample = { ...literal, before: "failed" };
  checkReplay(withSamples(plan, [...samples, rejected], stamp), replay, rejected, baseline);
  const red = baseline ? replay : input.run(expanded, true);
  input.check();
  const before = red.tests.find(t => t.method === events[0] + " " + literal.id)?.status;
  const rows = EntrySamplesSchema.parse({ samples: [...samples, { ...literal, before }] }).samples;
  const next = withSamples(plan, rows, stamp);
  checkProbes(next, red, "red");
  const promotion = PromotionSchema.parse({ ...stamp, usage, targetSha256, sample: rows.at(-1),
    decisionSha256: digest(review.decision), replay });
  return { promotion, plan: next, samples: rows, test: expanded, red };
}
