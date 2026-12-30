import { baselineKey, baselineTimers, baselineVersion, type BaselineStamp } from "./baseline-inputs.js";
import { fixtureContract, type FixtureProof } from "./fixture-contract.js";
import { measureApplication, admittedApplication, mediaResult } from "./media-application.js";
import {callerFixtures, checkCallers} from "./caller-compatibility.js";
import {measureDiscovery,type DiscoveryCheck} from "./discovery-check.js";
import { imageSource, imageSuite, imageTest, sharedPlan, requireSharedUse, provenReuse, type ReuseProof } from "./shared-image.js";
import { targetRuntime, type TargetRuntime } from "./target-runtime.js";
import { isDeepStrictEqual } from "node:util";
import type { NativeFlow } from "@client-agent-os/core-types";
import {
  DraftScopeError,
  appendTests,
  productionIssues,
  addedEvidence,
  methodKey,
  sha256,
  type EvidenceRow,
  type VersionEvidence,
} from "./index.js";
import { checkout, replayJest } from "./reference-jest.js";
import { bindingControls, measurePreflight, type CapabilityProof } from "./preflight.js";
import { hostPasses, hostPrograms, measureContract, type ContractProof } from "./contract.js";
import { faultBytes, routeObserved, sealTrust, type Observation, type TrustProof } from "./trust.js";
import { fixturePriorities } from "./fixture-priority.js";
import { submissionHints } from "./semantics.js";
import { checkStatic } from "./reference-static.js";
import { withCallCounters, nativeSnapshot, validateDraft, checkedPatch, type NativeCheck } from "./runtime.js";

type Proposal = { chain: string; files: { source: string; tests: string }[] };
export type FlowWork = {
  targetPlan?: boolean;
  stage: "plan" | "public" | "independent" | "business" | "target";
  profile: NativeFlow;
  privatePaths: string[];
  proposal?: Proposal;
  baseline?: EvidenceRow[];
};
export type FlowReport = { qualification?: BaselineStamp; inputs?: FixtureProof; urlDifferences?: VersionEvidence["urlDifferences"]; discovery?:DiscoveryCheck; reuse?:ReuseProof; target?: TargetRuntime; head: string; tree: string; check: NativeCheck; preflight?: CapabilityProof; trust?: TrustProof; contract?: ContractProof; contractDetails?: string[]; baseline?: EvidenceRow[]; diff?: string };
type Probe = NativeFlow["independent"];

export function flowSuites(p: NativeFlow) {
  return [...new Set([...p.units.map((u) => u.test), p.published.suite, p.independent.suite, ...p.regression])];
}

export function flowPatch(p: NativeFlow, proposal: Proposal) {
  if (proposal.files.length !== p.units.length) throw Error("模块缺失");
  const shared = sharedPlan(p);
  if (shared && !p.governance) throw new DraftScopeError(["shared-governance"]);
  const fixtures=callerFixtures(p,shared);
  const parts = p.units.map(({ source, test }, i) => {
    const peers = p.units.map((u) => u.source).filter((s) => s !== source);
    if (shared) {
      requireSharedUse(source, checkout(p.repo, source), proposal.files[i]!.source,shared);
      peers.push(shared.path);
    }
    const draft=validateDraft(
      { source, reference: test, repo: p.repo },
      {
        ...proposal.files[i]!,
        meta: { source, test, suites: [test], chain: proposal.chain },
      },
      undefined,
      peers, (p.observations === "jest-read-v5" || p.observations === "jest-read-v6" || p.observations === "jest-read-v7") ? p.observations : !!p.observations
    );
    const fixture=fixtures.get(test);
    if(!fixture)return draft;
    return checkedPatch(p.repo,[[source, proposal.files[i]!.source], [test,appendTests(fixture,proposal.files[i]!.tests)]],source,200);
  });
  if (shared?.install) {
    parts.push(checkedPatch(p.repo, [
      [imageSource, shared.source],
      [imageSuite, shared.suite],
    ], imageSource, 100));
  }
  return { pair: parts.flatMap((part) => part.pair), diff: parts.map((part) => part.diff).join("") };
}

const keys = (rows: EvidenceRow[]) => rows.map(methodKey).sort().join("\n");
const allPass = (rows: EvidenceRow[]) => rows.length > 0 && rows.every((r) => r.kind === "pass");

export function checkFlowProbe(probe: Probe, rows: EvidenceRow[], stage: "plan" | "candidate") {
  const actual = new Map(rows.map((r) => [r.method, r.kind]));
  if (
    rows.length !== probe.cases.length ||
    actual.size !== rows.length ||
    rows.some((r) => r.suite !== probe.suite || r.sample || !["pass", "assertion"].includes(r.kind)) ||
    probe.cases.some((c) => !actual.has(c.method))
  )
    return "inconclusive";
  if (stage === "plan") return probe.cases.every((c) => actual.get(c.method) === c.baseline) ? "pass" : "inconclusive";
  return allPass(rows) ? "pass" : "blocked";
}

export function verifyFlow(input: FlowWork): FlowReport {
  const { profile: p, stage, proposal } = input;
  if ((p.observations === "jest-read-v6" || p.observations === "jest-read-v7") &&
      !isDeepStrictEqual(p.units, withCallCounters(p,true,p.observations==="jest-read-v7")))
    throw Error("测试可观察范围与原始文件不一致");
  const snapshot = () => {
    const s = nativeSnapshot(p.repo);
    if (s.tree !== p.tree || s.head !== p.head) throw Error("工程基线变化");
    return s;
  };
  const started = performance.now(), measuredAt=Date.now(), timings=baselineTimers();
  const pin = stage === "plan" ? baselineKey(p) : undefined;
  let last = performance.now();
  function lap(key: keyof typeof timings) {
    const now=performance.now();
    timings[key]+=Math.round(now-last);
    last=now;
  }
  const check: NativeCheck = { status: "pass", issues: [] };
  const report: FlowReport = { ...snapshot(), check };
  const fail = (issue: string, incomplete = false) => {
    check.issues.push(issue);
    if (incomplete || check.status === "inconclusive") check.status = "inconclusive";
    else check.status = "blocked";
  };
  if (stage === "plan" && p.observations === "jest-read-v7") {
    try {
      report.inputs = fixtureContract(p);
      if (report.inputs.findings.length) fail("fixture-record-mismatch", true);
    } catch { fail("fixture-record-unavailable", true); }
    lap("fixtureMs");
    snapshot();
    if (check.issues.length) return report;
  }
  const bound = stage === "target" || (stage === "plan" && input.targetPlan === true);
  if (bound) report.target = targetRuntime(p.repo);
  const replay = replayJest(p.repo, input.privatePaths, p.observations === "jest-read-v7" ? p.observations : (p.observations === "jest-read-v5" || p.observations === "jest-read-v6") ? "jest-read-v4" : p.observations === "jest-read-v4" ? p.observations : !!p.observations, bound);
  const suites = flowSuites(p);
  const sources = p.units.map((u) => u.source);
  const base = checkout(p.repo, sources[0]!);
  const shared = sharedPlan(p);
  const fixtures=callerFixtures(p,shared);
  const run = (group: string[], tests: string | Map<string, string>, loads: string[], candidate: boolean, mutate = false) => {
    const ctx = replay(sources[0]!, group, tests, [...sources.slice(1), ...loads, ...(shared && candidate ? [shared.path] : [])],candidate?fixtures:undefined);
    const bytes = candidate ? proposal!.files[0]!.source : base;
    const peers = new Map<string, string>();
    if (candidate) sources.slice(1).forEach((s, i) => peers.set(s, proposal!.files[i + 1]!.source));
    if (shared && candidate) peers.set(shared.path, mutate ? shared.mutant : shared.source);
    const result = ctx.run(bytes, peers);
    if (result.fixture !== ctx.fixture || result.implementation !== sha256(bytes))
      return { ...result, status: "missing" as const };
    return result;
  };
  last = performance.now();
  const baseline = stage === "plan" ? run(suites, "", [], false) : undefined;
  const original = baseline?.rows ?? input.baseline ?? [];
  if (
    (baseline && baseline.status !== "complete") ||
    !allPass(original) ||
    suites.some((s) => !original.some((r) => r.suite === s))
  ) {
    fail("baseline-" + (baseline?.status ?? "missing"), true);
    return report;
  }
  const additions = (group: string[], result: VersionEvidence, key: string) => {
    const extra = addedEvidence(
      result,
      original.filter((r) => group.includes(r.suite))
    );
    if(extra.status!=="complete"){
      const existing=new Set(original.filter(r=>group.includes(r.suite)).map(methodKey));
      const regressions=result.rows.filter(r=>r.kind==="assertion"&&existing.has(methodKey(r)));
      if(key==="candidate"&&result.status==="complete"&&regressions.length){
        fail("candidate-regression");
        report.contractDetails=regressions.map(methodKey);
      }else fail(key+"-"+extra.status,true);
    }
    return extra.rows;
  };
  if (stage === "plan") {
    lap("regressionMs");
    report.baseline = original;
    if (bound) {
      if (!baseline?.urlDifferences) { fail("target-url-control",true); return report; }
      report.urlDifferences = baseline.urlDifferences;
    }
    if (shared && p.units[0]?.shared?.index) {
      report.discovery=measureDiscovery(p,original,input.privatePaths,shared);
      if(!report.discovery){fail("discovery-controls",true);return report;}
      if (p.units[0]?.shared?.application) {
        const proof = measureApplication(p, shared, original, input.privatePaths);
        if (!proof) { fail("application-evidence", true); return report; }
        report.discovery.application = proof;
        if (!admittedApplication(p, shared, proof)) { fail("application-direct-conflict"); return report; }
      }
      const consumers=checkCallers(p,shared,original,input.privatePaths);
      if(consumers.issue){fail(consumers.issue,true);return report;}
      if(consumers.proof)report.discovery.callers=consumers.proof;
    }
    lap("discoveryMs");
    check.regression = original.length;
    check.suites = suites.length;
    if (p.preflight) {
      const measured = measurePreflight(p, original, (group, tests) => run(group, tests, [], false));
      if (!measured.proof) {
        fail(measured.issue, true);
        return report;
      }
      for (const name of ["published", "independent"] as const) {
        const { suite, tests } = p[name];
        const controls = bindingControls(checkout(p.repo, suite), tests);
        if (!controls.length) continue;
        const group = [...new Set([...p.units.map((u) => u.test), suite])];
        const program = controls.map((c) => c.source).join("\n");
        const result = run(group, new Map([[suite, program]]), [], false);
        const extra = addedEvidence(result, original.filter((r) => group.includes(r.suite)));
        if (
          extra.status !== "complete" ||
          extra.rows.length !== controls.length ||
          !controls.every((c) => extra.rows.some((r) =>
            r.suite === suite && r.method === c.method && !r.sample && r.kind === "pass"))
        ) {
          fail("preflight-" + name + "-mock-binding", true);
          return report;
        }
      }
      report.preflight = measured.proof;
      lap("capabilitiesMs");
      if (p.contract) {
        const host = measureContract(p, original, replay);
        if ("issue" in host) {
          fail(host.issue, true);
          report.contractDetails = host.details;
          return report;
        }
        report.contract = host.proof;
        lap("contractMs");
      }
    }
  } else {
    if (!proposal) throw Error("没有交付稿");
    let patch;
    try {
      if (stage === "business") {
        // Diagnostic only. Generated test bytes must never run or gate source attribution.
        if (proposal.files.length !== p.units.length) throw Error("模块缺失");
        const pair = sources.map((path, i): [string, string] => {
          const bytes = proposal.files[i]!.source;
          if (shared) requireSharedUse(path, checkout(p.repo, path), bytes, shared);
          const issues = productionIssues(
            { path, original: checkout(p.repo, path) },
            bytes,
            [...sources.filter((s) => s !== path), ...(shared ? [shared.path] : [])], undefined, undefined, p.observations === "jest-read-v7"
          );
          if (issues.length) throw new DraftScopeError(issues);
          return [path, bytes];
        });
        if (shared?.install) pair.push([imageSource, shared.source]);
        check.staticChecks = checkStatic(p.repo, pair);
        if (check.staticChecks.length) fail("static");
        patch = { pair, diff: undefined };
      } else patch = flowPatch(p, proposal);
    } catch (error) {
      if (error instanceof DraftScopeError) {
        fail("scope");
        check.issues.push(...error.reasons);
      } else fail("patch-unverified", true);
      return report;
    }
    report.diff = patch.diff;
    if (stage === "target") {
      const control=run(suites,"",[],false);
      if(control.status!=="complete" || keys(control.rows)!==keys(original) || !allPass(control.rows)){
        fail("target-baseline",true);
        return report;
      }
      const extra=new Map(p.units.map((unit,i)=>[unit.test,proposal.files[i]!.tests]));
      if (shared?.install) extra.set(imageSuite, imageTest);
      const candidate=run(suites,extra,[],true);
      if (!control.urlDifferences || !isDeepStrictEqual(control.urlDifferences,candidate.urlDifferences)) {
        fail("target-url-control",true);
        return report;
      }
      report.urlDifferences=control.urlDifferences;
      check.tests=candidate.rows;
      check.regression=control.rows.length;
      check.suites=suites.length;
      if(candidate.status!=="complete"||!allPass(candidate.rows)){
        // A rejected promise can surface as a runtime failure. Preserve the
        // distinction and let the host match the complete set of test IDs.
        fail("target-"+candidate.status, candidate.status!=="complete");
        return report;
      }
      if(p.contract){
        check.host=additions(p.units.map(u=>u.test),run(p.units.map(u=>u.test),hostPrograms(p),[],true),"host");
        if(!hostPasses(p,check.host))fail("target-host");
      }
    } else if (stage === "public") {
      check.staticChecks = checkStatic(p.repo, patch.pair);
      if (check.staticChecks.length) fail("static");
      const tests = new Map(p.units.map((u, i) => [u.test, proposal.files[i]!.tests]));
      if (shared?.install) tests.set(imageSuite, imageTest);
      const group = [...tests.keys()];
      check.original = additions(group, run(group, tests, [], false), "original");
      check.tests = additions(group, run(group, tests, [], true), "candidate");
      if (keys(check.original) !== keys(check.tests) || group.some((s) => !check.tests!.some((r) => r.suite === s)))
        fail("agent-coverage", true);
      const controls = shared?.install ? check.original.filter((r) => r.suite !== imageSuite) : check.original;
      if (!controls.some((r) => r.kind === "assertion") || !controls.some((r) => r.kind === "pass"))
        fail("agent-controls");
      if (!allPass(check.tests)) fail("candidate-red");
      if (p.observations === "jest-read-v7") {
        check.semanticChecks = submissionHints(p.units, proposal.files, check);
        for (const [i, unit] of p.units.entries()) {
          const red = check.tests.filter(t => t.suite === unit.test && t.kind === "assertion" &&
            check.original?.some(o => o.kind === "assertion" && methodKey(o) === methodKey(t)));
          if (!red.length) continue;
          for (const field of fixturePriorities(checkout(p.repo, unit.test), proposal.files[i]!.tests, red.map(t => t.method)))
            check.semanticChecks.push(unit.test + ":check-fixture-priority:" + field);
        }
      }
    } else {
      const after = run(suites, "", [], true);
      if (after.status !== "complete" || keys(original) !== keys(after.rows)) fail("regression-" + after.status, true);
      else if (!allPass(after.rows)) fail("regression");
      if (p.contract) {
        const group = p.units.map(u => u.test);
        check.host = additions(group, run(group, hostPrograms(p), [], true), "host");
        if (!hostPasses(p, check.host)) fail("host-behavior", check.host.some(r => r.kind === "runtime"));
      }
      check.regression = after.rows.filter((r) => r.kind === "pass").length;
      check.suites = suites.length;
    }
  }
  const observations: Partial<TrustProof["routes"]> = {};
  for (const name of ["published", "independent"] as const) {
    if ((stage === "public" && name === "independent") || (stage === "independent" && name === "published")) continue;
    last = performance.now();
    const probe = p[name];
    const rows = additions([probe.suite], run([probe.suite], probe.tests, probe.loads, stage !== "plan"), name);
    check[name] = rows;
    const status = checkFlowProbe(probe, rows, stage === "plan" ? "plan" : "candidate");
    if (status !== "pass") fail(name + "-behavior", status === "inconclusive");
    lap("probesMs");
    if (stage !== "plan" || !p.trust || status !== "pass" || check.status !== "pass") continue;
    const rule = p.trust[name], path = sources[rule.unit]!;
    const source = checkout(p.repo, path), mutant = faultBytes(source, rule);
    if (!mutant) {
      fail(name + "-fault-target", true);
      continue;
    }
    const ctx = replay(sources[0]!, [probe.suite], probe.tests, [...sources.slice(1), ...probe.loads]);
    const bytes = rule.unit === 0 ? mutant : base;
    const outcome = ctx.run(bytes, rule.unit === 0 ? new Map() : new Map([[path, mutant]]));
    const measured: Observation = {
      source: sha256(source), mutant: sha256(mutant), fixture: ctx.fixture,
      rows: additions([probe.suite], outcome, name + "-fault"),
    };
    if (outcome.fixture !== ctx.fixture || outcome.implementation !== sha256(bytes) || !routeObserved(p, name, measured))
      fail(name + "-fault-undetected", true);
    else observations[name] = measured;
    lap("faultsMs");
  }
  if (observations.published && observations.independent && check.status === "pass")
    report.trust = sealTrust(p, original, { published: observations.published, independent: observations.independent });
  if (stage === "target" && shared && check.status === "pass") {
    // Invert just the policy examples. Preserve all controls and original test identities.
    const probes = [p.published, p.independent];
    const group = probes.map((x) => x.suite);
    const tests = new Map(probes.map((x) => [x.suite, x.tests]));
    const faults = additions(group, run(group, tests, probes.flatMap((x) => x.loads), true, true), "shared");
    const rows = faults.filter((r) => r.kind !== "pass");
    const application = mediaResult(p, shared.rule, [...(check.published ?? []), ...(check.independent ?? [])]);
    const proof = { digest: shared.digest, source: sha256(shared.source), mutant: sha256(shared.mutant), rows,
      ...(application ? { application } : {}) };
    if (probes.some((x) => checkFlowProbe(x, faults.filter((r) => r.suite === x.suite), "candidate") === "inconclusive"))
      fail("shared-incomplete", true);
    else if (!provenReuse(p, proof)) fail("shared-not-observed");
    else report.reuse = proof;
  }
  if (bound && !isDeepStrictEqual(report.target,targetRuntime(p.repo)))
    throw Error("目标运行库在校验时变化");
  snapshot();
  if (pin && check.status==="pass") {
    if (baselineKey(p)!==pin) throw Error("基线验证期间工具或输入变化");
    timings.totalMs=Math.round(performance.now()-started);
    report.qualification={version:baselineVersion,key:pin,measuredAt,timings};
  }
  return report;
}
