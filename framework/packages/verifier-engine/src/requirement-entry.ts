import { existsSync, realpathSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import {
  ChangePlanSchema, ChildCountBindingSchema, DeliveryRequestSchema, EntryReviewSchema, EntrySamplesSchema,
  LookupSchema, SelectionSchema, priorChanges, type ChangePlan, type ChangeReview, type EntrySample,
} from "@client-agent-os/core-types";
import { childContract, childData, childHarness, childProbes, countVersions } from "./child-count.js";
import { checkProbes, formatSuite, renderEntrySuite } from "./entry-cases.js";
import { checkStart, type GenerateSamples } from "./entry-suite.js";
import { runChangeTests } from "./jest-replay.js";
import { digest, sha256, unique } from "./manifest.js";
import { routeCatalog, type LocatedEntry } from "./requirement-locator.js";
import { git, regularFile } from "./project-snapshot.js";

type Automatic = NonNullable<NonNullable<ChangePlan["entry"]>["discovered"]>;
type Step = "lookup" | "select" | "bind" | "review";
export type RequirementModel = (step: Step, input: unknown) => ReturnType<GenerateSamples>;
interface Input { repoRoot: string; request: unknown; model: RequirementModel; prior?: ChangeReview }
const controls = ["neverIncrement", "previewLength"] as const;

export async function locateRequirement({ repoRoot, request, model }: Input) {
  const input = DeliveryRequestSchema.parse(request);
  const search = await model("lookup", input);
  const index = routeCatalog(realpathSync(repoRoot), input, LookupSchema.parse(search.json));
  const choice = await model("select", { request: input, ...index.catalog });
  const ctx = index.resolve(SelectionSchema.parse(choice.json));
  return { ctx, search: search.usage, select: choice.usage };
}

// Discovery can describe reused helpers. Until all callers have verified
// coverage, automatic edits require a single consumer and a visible host.
function checkScope(repo: string, ctx: LocatedEntry) {
  const { mission: m, route, trace } = ctx;
  if (ctx.overflow) throw Error("保守回归范围超过当前预算，需细分场景");
  const allowed = [m.source, trace.routes[0]!.source];
  const files = git(repo, "grep", "-lwFz", "-e", m.symbol, m.head, "--", join(m.appDir, m.testRoot))
    .toString().split("\0").filter(Boolean).map(p => p.slice(m.head.length + m.appDir.length + 2));
  if (!trace.hosts.length || route.callSites !== 1 || files.some(path =>
      /\.[jt]sx?$/.test(path) && !path.includes("/__tests__/") && !allowed.includes(path)))
    throw Error("缺少宿主页面或发现其他调用点，需要核对共享范围");
}

function render(repo: string, ctx: LocatedEntry, design: Automatic["design"], samples: EntrySample[],
  snapshot: Automatic["refreshSnapshot"]) {
  // Older signed plans used the prospective list minus the incoming ID.
  // New plans use a sentinel containing "_" outside the sample ID alphabet.
  const harness = childHarness(ctx, design, snapshot === "distinct");
  const versions = countVersions(ctx, design);
  const rows = samples.map(s => ({ ...s, data: childData(s.data) }));
  const { code, probes, samplesSha256 } = renderEntrySuite(harness, ctx.trace, { samples: rows });
  const test = formatSuite(join(repo, ctx.mission.appDir), ctx.mission.test, code);
  const preview = (kind: keyof typeof versions) => {
    const { reference: path, referenceSha256: expected } = ctx.discovery;
    const report = runChangeTests(repo, { ...ctx.mission, test: path }, [path], {
      target: ctx.mission.source, baseSha256: sha256(ctx.base), source: versions[kind], suite: { expected, bytes: test },
    });
    checkProbes({ test: path, probes: childProbes(rows, ctx.trace.routes[0]!.event, kind) }, report, "red");
    return { report, sourceSha256: sha256(versions[kind]) };
  };
  return { test, preview, versions, probes, samplesSha256, harnessSha256: sha256(harness) };
}

export function checkDiscoveredProof(plan: ChangePlan, base: string) {
  const entry = plan.entry, a = entry?.discovered;
  if (!entry || !a) return;
  const seed = entry.learning, d = a.discovery, event = entry.trace.routes[0]!.event;
  if (!seed || seed.contract !== childContract || seed.reviewBaseline || a.baseSha256 !== base ||
      d.requestSha256 !== digest(d.request) || d.selection.route >= d.routeCount || d.selection.document >= d.documentCount ||
      d.links[0]!.symbol !== d.hook || d.links.at(-1)!.sha256 !== entry.trace.routes[0]!.sha256 ||
      d.links.at(-1)!.symbol !== entry.trace.routes[0]!.component || d.links.at(-1)!.source !== entry.trace.routes[0]!.source ||
      d.handler !== entry.trace.routes[0]!.handler || !entry.trace.hosts.length || d.callSites !== 1 ||
      digest(plan.suites) !== digest([...new Set([...d.affected, ...priorChanges(entry.previous).map(p => p.test.path)])]))
    throw Error("需求、入口、回归范围或原始版本证据不一致");
  unique([base, ...controls.map(c => a[c].sourceSha256)], "计数变体");
  unique(seed.samples.map(s => digest(s.data)), "计数样本");
  const original = childProbes(seed.samples, event, "original");
  if (seed.samples.some((s,i) => s.before !== original[i]!.before)) throw Error("原版预期与规则不符");
  checkProbes({ test: d.reference, probes: original }, a.original, "red");
  for (const kind of controls)
    checkProbes({ test: d.reference, probes: childProbes(seed.samples, event, kind) }, a[kind].report, "red");
}

export function checkDiscoveredWorkspace(repo: string, plan: ChangePlan, test: Buffer, replay: boolean) {
  const entry = plan.entry!;
  const a = entry.discovered!, d = a.discovery, seed = entry.learning!;
  const ctx = routeCatalog(repo, d.request, d.lookup).resolve(d.selection);
  checkScope(repo, ctx);
  const { suites, ...mission } = ctx.mission;
  if (digest(ctx.discovery) !== digest(d) || digest(ctx.trace) !== digest(entry.trace) ||
      Object.entries(mission).some(([k,v]) => plan[k as keyof ChangePlan] !== v)) throw Error("需求定位结果发生变化");
  checkDiscoveredProof(plan, sha256(ctx.base));
  const fresh = render(repo, ctx, a.design, seed.samples, a.refreshSnapshot);
  if (fresh.harnessSha256 !== entry.harnessSha256 || sha256(fresh.test) !== seed.testSha256 ||
      !test.subarray(0, seed.bytes).equals(fresh.test)) throw Error("测试无法由当前业务入口重建");
  for (const kind of controls) {
    if (sha256(fresh.versions[kind]) !== a[kind].sourceSha256) throw Error("计数变体摘要发生变化");
    if (replay) fresh.preview(kind);
  }
}

export async function prepareRequirement(options: Input & { generate: GenerateSamples }) {
  const repo = realpathSync(options.repoRoot);
  const { ctx, search, select } = await locateRequirement(options);
  const { discovery, mission: m, trace, route, fixture } = ctx;
  checkScope(repo, ctx);
  const target = join(repo, m.appDir, m.test);
  const previous = checkStart(repo, m, options.prior);
  function check() {
    if (existsSync(target) || realpathSync(dirname(target)) !== dirname(target) ||
        digest(checkStart(repo, m, options.prior) ?? null) !== digest(previous ?? null) ||
        sha256(regularFile(repo, join(m.appDir, m.source), 512 * 1024)) !== sha256(ctx.base))
      throw Error("工程状态变化或测试已存在，停止准备");
  }
  check();
  const context = { request: discovery.request, trace, original: route.original, callback: route.callback };
  const bound = await options.model("bind", { ...context, reference: fixture.text.slice(0, 9500) });
  const design = ChildCountBindingSchema.parse(bound.json);
  const generated = await options.generate({
    title: m.title, scenario: m.scenario, trace, original: route.original,
    contract: childContract + " Generate 7 distinct rows with short Chinese titles. Include overlap during refresh, reordering, empty, unseen count, exact case and partial ID controls. Include at least one fresh ID with refresh=true, a nonempty existing list and hidden > 0. Both fresh and duplicate IDs, with and without hidden replies. The original increments unconditionally.",
  });
  const samples = EntrySamplesSchema.parse(generated.json).samples.map(s => ({ ...s, data: childData(s.data) }));
  const original = childProbes(samples, trace.routes[0]!.event, "original");
  if (samples.some((s,i) => s.before !== original[i]!.before)) throw Error("样本的失败预测与规则冲突");
  for (const kind of controls) childProbes(samples, trace.routes[0]!.event, kind);
  const { test, preview, probes, samplesSha256, harnessSha256 } = render(repo, ctx, design, samples, "distinct");
  const testSha256 = sha256(test);
  const response = await options.model("review", { ...context, test: test.toString() });
  const review = EntryReviewSchema.parse({ decision: response.json, usage: response.usage });
  if (review.decision.verdict !== "pass") throw Error("测试独立审查未通过 · " + review.decision.summary);
  check();
  const discovered: Automatic = {
    kind: "child-count-v1", refreshSnapshot: "distinct", discovery, search, select, design, bind: bound.usage, review, reviewedSha256: testSha256,
    baseSha256: sha256(ctx.base), original: preview("original").report,
    neverIncrement: preview("neverIncrement"), previewLength: preview("previewLength"),
  };
  const plan = ChangePlanSchema.parse({
    ...m, probes, testSha256, suites: [...new Set([...m.suites, ...priorChanges(previous).map(p => p.test.path)])],
    entry: { trace, previous, discovered, generation: generated.usage, samplesSha256, harnessSha256,
      learning: { contract: childContract, reviewBaseline: false, samples, testSha256, bytes: test.length } },
  });
  checkDiscoveredProof(plan, sha256(ctx.base));
  check();
  writeFileSync(target, test, { flag: "wx" });
  return plan;
}
