import {
  ReplayRunId, ReuseRecordSchema, type ReuseReview, type ReuseRecord, type ReuseScore, type ReuseSeries, type ReuseTrial,
} from "@client-agent-os/core-types";
import { checkProbes } from "./entry-cases.js";
import { readProof } from "./change-evidence.js";
import { location } from "./project-replay.js";
import { digest, unique } from "./manifest.js";

const mutations = ["dropPage", "appendAll", "withinPage"] as const;
type Control = ReuseRecord["control"];
const empty = (): ReuseScore => ({
  detected: 0, total: 0, inconclusive: 0, equivalent: 0, invalid: 0, timeout: 0, environment: 0,
});

// Report failures only on the exact methods that were green in the unmodified run.
// A runtime error, suite change or spurious failure must never improve a score.
function score(series: ReuseSeries, suite: string, sameType: boolean, control?: Control, event?: string) {
  const base = series.base.tests.map(t => t.method).sort();
  unique(base, "对照方法");
  if (series.base.tests.some(t => t.suite !== suite || t.status !== "passed" || t.matcher) ||
      sameType !== !!series.withinPage) throw Error("复用基线不全绿或缺少指定的错误版本");
  const ids = control && new Map(control.cases.map(row => [event + " " + row.id, row]));
  if (ids && digest([...ids.keys()].sort()) !== digest(base)) throw Error("复用方法与冻结样本不一致");
  const result = empty();
  for (const kind of mutations) {
    const report = series[kind];
    if (!report) continue;
    result.total++;
    if (report.problem) { result[report.problem]++; continue; }
    if (digest(report.tests.map(t => t.method).sort()) !== digest(base)) throw Error("复用方法集合变化");
    const invalid = report.tests.some(t => t.status === "failed" && !t.matcher);
    if (invalid !== !!report.inconclusive || report.tests.some(t => t.suite !== suite || t.status === "passed" && t.matcher))
      throw Error("异常状态或断言来源不一致");
    if (invalid) { result.inconclusive++; continue; }
    let failed = 0;
    for (const t of report.tests) {
      const hit = t.status === "failed";
      if (!hit) continue;
      if (ids && (!ids.get(t.method)?.[kind] || t.matcher !== "toBe" || t.actual !== false || t.expected !== true))
        throw Error("错误版本未命中指定布尔断言");
      failed++;
    }
    // Generated suites have a per-input oracle. Partial detection is not a pass.
    if (failed && (!control || failed === control.cases.filter(c => c[kind]).length)) result.detected++;
  }
  return result;
}

function checkVersions({ versions, site }: Control | ReuseTrial, sameType: boolean, ...runs: ReuseSeries[]) {
  if (!!versions.withinPage !== sameType || !!site.replacements.withinPage !== sameType)
    throw Error("挑战范围与合并策略不一致");
  unique(mutations.flatMap(k => versions[k] ? [versions[k]!] : []), "错误版本");
  for (const series of runs) for (const k of mutations) {
    if (versions[k] && (versions[k] === versions.base) !== (series[k]?.problem === "equivalent"))
      throw Error("相同实现只能单列为等价");
  }
}

// M2.4 counterexample rules: preserve all prior methods, reproduce only
// the added boolean assertion on the surviving mutant, verify the clean suite.
function checkRepair(trial: ReuseTrial, test: string) {
  const { repair, existing } = trial;
  if (!repair) return;
  const { reports, method, origin } = repair;
  const prior = existing.base.tests.map(t => t.method);
  if (!trial.transfer || trial.versions.withinPage !== repair.targetSha256 || repair.testSha256 === trial.referenceSha256 ||
      !prior.includes(origin) || prior.includes(method) || !existing.withinPage || existing.withinPage.problem ||
      existing.withinPage.tests.some(t => t.status !== "passed")) throw Error("追加用例没有对应的漏检版本");
  const probes = [...prior.map(name => ({ method: name, title: name, before: "passed" as const })),
    { method, title: method, before: "failed" as const, expected: true }];
  checkProbes({ test, probes }, reports.base, "green");
  for (const kind of mutations) {
    const before = existing[kind], after = reports[kind];
    if (!before || !after || before.problem || after.problem) continue;
    if (digest(before.tests) !== digest(after.tests.filter(t => t.method !== method)))
      throw Error("追加测试改变了已有方法结果");
  }
  const replay = reports.withinPage;
  if (replay && !replay.problem && !replay.inconclusive && replay.tests.some(t => t.status === "failed"))
    checkProbes({ test, probes }, replay, "red");
}

export function evaluateReuse(record: ReuseRecord): ReuseReview["metrics"] {
  const { matrix, control, trials } = record;
  if (digest(matrix) !== record.matrixSha256 || matrix.targets.length !== trials.length)
    throw Error("复用清单或目标数量不符");
  unique(control.cases.map(c => c.id), "校准输入");
  checkVersions(control, true, control.reports);
  if (control.site.bodySha256 === control.previousBodySha256) throw Error("校准未覆盖变更");
  if (mutations.some(k => !control.cases.some(c => c[k]) || !control.cases.some(c => !c[k])) ||
      score(control.reports, control.test, true, control, control.event).detected !== 3)
    throw Error("原适配器未通过校准");
  const totals = {
    eligible: 0, generated: 0, validated: 0, modelCalls: 0, interventions: 0,
    direct: empty(), transfer: empty(), existing: empty(), boundary: empty(),
    repairs: 0, strengthened: empty(), criticalPassed: false,
    mutationScore: { assessed: 0, before: 0, after: 0, excluded: 0 },
  };
  function add(bucket: ReuseScore, result: ReuseScore) {
    for (const key of Object.keys(bucket) as (keyof ReuseScore)[]) bucket[key] += result[key];
  }
  for (const [index, trial] of trials.entries()) {
    const t = matrix.targets[index]!;
    const { direct, transfer } = trial;
    const eligible = t.policy === "first";
    if (trial.source !== t.source || t.source === control.source || t.reference === control.test ||
        eligible === (direct.stage === "policy") || !eligible && transfer)
      throw Error("目标、基准或策略分组不匹配");
    const sameType = !!transfer;
    if (trial.site.symbol !== t.symbol) throw Error("变异位置与目标函数不一致");
    checkVersions(trial, sameType, trial.existing, ...[trial.repair?.reports, transfer?.reports,
      direct.stage === "executed" ? direct.reports : undefined].filter(r => r !== undefined));
    checkRepair(trial, t.reference);
    const original = score(trial.existing, t.reference, sameType);
    add(eligible ? totals.existing : totals.boundary, original);
    totals.interventions += t.interventions.length;
    if (!eligible) continue;
    totals.eligible++;
    const improved = trial.repair && score(trial.repair.reports, t.reference, sameType);
    add(totals.strengthened, improved ?? original);
    if (transfer) add(totals.transfer, score(transfer.reports, control.test, true, control, control.event));
    // Compare like for like. Count a surviving mutant only if a separate
    // execution demonstrates that it changes observable behavior.
    for (const kind of mutations) {
      const before = trial.existing[kind];
      if (!before) continue;
      const after = trial.repair?.reports[kind] ?? before;
      const hit = (r?: typeof before) => r && !r.problem && !r.inconclusive && r.tests.some(t => t.status === "failed");
      const witnessed = hit(before) || hit(after) || hit(transfer?.reports[kind]);
      const grade = totals.mutationScore;
      if (before.problem || before.inconclusive || after.problem || after.inconclusive || !witnessed) {
        grade.excluded++;
        continue;
      }
      grade.assessed++;
      if (hit(before)) grade.before++;
      if (hit(after)) grade.after++;
      if (kind === "withinPage" && trial.repair && hit(after)) totals.repairs++;
    }
    if (direct.stage === "discovery" || direct.stage === "policy") continue;
    totals.modelCalls++;
    if (direct.stage === "binding") continue;
    totals.modelCalls++;
    if (!t.interventions.length) totals.generated++;
    if (direct.stage === "review") {
      if (direct.review.decision.verdict !== "changes_requested") throw Error("审查通过的目标缺少执行报告");
      continue;
    }
    if (direct.review.decision.verdict !== "pass") throw Error("未经审查通过的测试不能计入复用");
    const result = score(direct.reports, t.reference, sameType, control, direct.event);
    if (!t.interventions.length) {
      add(totals.direct, result);
      if (result.detected === result.total) totals.validated++;
    }
  }
  totals.criticalPassed = totals.strengthened.total === totals.eligible * 3 &&
    totals.strengthened.detected === totals.strengthened.total && totals.transfer.detected === totals.strengthened.total;
  return totals;
}

export function reviewPageReuse(artifacts: string, run: string, publicKey: string): ReuseReview {
  const dir = location(location(artifacts, "project-reuse"), ReplayRunId.parse(run));
  const proof = readProof(dir, publicKey);
  const reuse = ReuseRecordSchema.parse(proof.record);
  if (reuse.id !== run) throw Error("复用评测轮次不符");
  return { reuse, keyFingerprint: proof.fingerprint, metrics: evaluateReuse(reuse),
    result: { qaReady: false, integrationReady: false } };
}
