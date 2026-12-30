import { verifyFlow, type FlowWork } from "./flow.js";
import { readFileSync } from "node:fs";
import { isDeepStrictEqual } from "node:util";
import { addedEvidence, classifyReproduction, compareNativeImpact, methodKey, planNativeRegression, preflightNativeInputs,
  sha256, type EvidenceRow, type Method, type VersionEvidence } from "./index.js";
import { verifySourceScope, matchesExpectedBaseline, inheritedTests, repairEvidence, caseDigest, keepsCoverage, nativeSnapshot, testPath, validateDraft, type NativeCheck, type NativeWork, type WorkerReport } from "./runtime.js";
import { checkout, replayJest } from "./reference-jest.js";
import { checkStatic } from "./reference-static.js";

function run(input: NativeWork): WorkerReport {
  const { profile: p, stage, draft: q, prior } = input;
  const snapshot = nativeSnapshot(p.repo);
  const valid = (s: typeof snapshot) => s.head === p.head && s.tree === p.tree;
  if (!valid(snapshot)) return { ...snapshot, error: "baseline" };
  if (stage === "snapshot") return snapshot;
  const { repo, source, reference } = p;
  const base = checkout(repo, source), original = checkout(repo, reference);
  const callers = p.callers.map(c => ({ ...c, original: checkout(repo, c.suite), digest: sha256(c.tests) }));
  const preflight = preflightNativeInputs({ target: { path: source, original: base },
    reference, fixture: original, independent: p.independent, published: p.published, callers });
  if (!preflight.ready || !callers.length || ![reference, ...p.required, ...callers.map(c => c.suite)].every(testPath))
    return { ...snapshot, error: "fixtures" };
  const replay = replayJest(repo, input.privatePaths);
  const check: NativeCheck = { status: "pass", issues: [] };
  let diff: string | undefined;
  function finish(): WorkerReport {
    if (!valid(nativeSnapshot(repo))) return { ...snapshot, error: "baseline" };
    if (check.issues.length && check.status === "pass") check.status = "blocked";
    return { ...snapshot, check, diff };
  }
  function gap(code: string) {
    check.status = "inconclusive";
    check.issues.push(code);
  }
  const keys = (rows: Method[]) => rows.map(methodKey).sort();
  const pass = (rows: EvidenceRow[]) => rows.length > 0 && rows.every(r => r.kind === "pass");
  const baseline = new Map<string, EvidenceRow[]>();
  function exercise(suite: string, tests: string, candidate?: string, expected?: string[], against = base) {
    if (!baseline.has(suite)) {
      // A caller's unmodified suite may exclusively mock the target. Establish
      // its existing methods in the module run; require real loads on each probe.
      const context = replay(source, suite === reference ? [suite] : [reference, suite]);
      const control = context.run(base);
      if (control.status !== "complete" || !pass(control.rows)) throw Error("原有套件不能作为基线");
      baseline.set(suite, control.rows.filter(t => t.suite === suite));
    }
    const context = replay(source, [suite], tests);
    const existing = baseline.get(suite)!;
    const exerciseVersion = (v: string) => addedEvidence(context.run(v), existing);
    const old = exerciseVersion(against);
    const methods = expected?.map(method => ({ suite, method })) ?? old.rows;
    if (!methods.length || old.status !== "complete" || !isDeepStrictEqual(keys(methods), keys(old.rows)))
      gap("original-" + (old.status === "complete" ? "methods" : old.status));
    if (!candidate) return { old };
    const next = exerciseVersion(candidate);
    const impact = compareNativeImpact({ original: sha256(against), candidate: sha256(candidate),
      fixture: context.fixture, methods }, old, next);
    if (impact.status === "inconclusive") gap("incomplete-pair");
    return { old, next, impact };
  }

  if (stage === "plan") {
    try { verifySourceScope(p, base); }
    catch { return { ...snapshot, error: "scope" }; }
    const plan = planNativeRegression({ required: [reference, ...p.required], affected: callers.map(c => c.suite),
      selected: [], maxSelected: 8, maxSuites: 16, unresolved: [] });
    if (!plan.ready) return { ...snapshot, error: "fixtures" };
    const control = replay(source, plan.suites.map(s => s.suite)).run(base);
    if (control.status !== "complete" || !pass(control.rows)) return { ...snapshot, error: "fixtures" };
    for (const { suite } of plan.suites) baseline.set(suite, control.rows.filter(t => t.suite === suite));
    const observed: EvidenceRow[] = [];
    for (const tests of [p.published, p.independent]) {
      const { old } = exercise(reference, tests);
      observed.push(...old.rows);
      if (tests === p.independent) check.independentMethods = caseDigest(old.rows);
      if (classifyReproduction(old) !== "reproduced" || !old.rows.some(row => row.kind === "pass"))
        return { ...snapshot, error: "fixtures" };
    }
    for (const c of callers) observed.push(...exercise(c.suite, c.tests, undefined, c.methods).old.rows);
    if (p.expectedBaseline && !matchesExpectedBaseline(p.expectedBaseline, observed))
      return { ...snapshot, error: "fixtures" };
    if (check.issues.length) return { ...snapshot, error: "fixtures" };
    check.regression = control.rows.length;
    return finish();
  }
  if (!q) return { ...snapshot, error: "scope" };
  let pair: [string, string][];
  try { ({ pair, diff } = validateDraft(p, q, prior)); }
  catch { return { ...snapshot, error: "scope" }; }
  if (stage === "public") {
    check.staticChecks = checkStatic(repo, pair);
    if (check.staticChecks.length) {
      check.issues.push("static");
      return finish();
    }
    const { old, next } = exercise(reference, q.tests, q.source);
    check.original = old.rows;
    check.tests = next!.rows;
    if (classifyReproduction(old) === "not-reproduced") check.issues.push("original-no-red");
    if (!old.rows.some(r => r.kind === "pass")) check.issues.push("positive-control");
    if (!pass(next!.rows)) check.issues.push("candidate-red");
    if (prior?.check.original && !keepsCoverage(prior.check, check)) gap("lost-coverage");
    if (input.repair) {
      const { parent, labels } = input.repair;
      const prefix = inheritedTests(parent);
      if (q.source===parent.source || !q.tests.startsWith(prefix) || !q.tests.slice(prefix.length).trim() ||
          parent.meta.suites.some(test=>!q.meta.suites.includes(test))) return {...snapshot,error:"scope"};
      const previous=exercise(reference,parent.tests,parent.source);
      if (!pass(previous.next!.rows)) gap("invalid-parent");
      const fix=exercise(reference,q.tests.slice(prefix.length),q.source,undefined,parent.source);
      check.repair=repairEvidence(labels,fix.old.rows,fix.next!.rows);
      if (!check.repair) check.issues.push("repair-coverage");
    }
    const published = exercise(reference, p.published, q.source);
    check.published = published.next!.rows;
    if (!pass(check.published)) check.issues.push("public-behavior");
    return finish();
  }
  const hidden = exercise(reference, p.independent, q.source);
  check.independent = hidden.next!.rows;
  if (!pass(check.independent)) check.issues.push("independent");
  const plan = planNativeRegression({ required: [reference, ...p.required], selected: q.meta.suites,
    affected: callers.map(c => c.suite), unresolved: [], maxSelected: 8, maxSuites: 16 });
  if (!plan.ready) { gap("suite-budget"); return finish(); }
  const suites = plan.suites.map(s => s.suite);
  const context = replay(source, suites);
  const before = context.run(base), after = context.run(q.source);
  const impact = compareNativeImpact({ original: sha256(base), candidate: sha256(q.source), fixture: context.fixture,
    methods: before.rows }, before, after);
  if (!pass(before.rows) || impact.status === "inconclusive") gap("regression-evidence");
  else if (impact.status !== "pass") check.issues.push("regression");
  check.regression = impact.preserved.length;
  check.suites = suites.length;
  check.callers = [];
  for (const c of callers) {
    const result = exercise(c.suite, c.tests, q.source, c.methods).impact!;
    if (result.status === "inconclusive") {
      check.callers.push(...c.methods.map(method => ({ suite: c.suite, method, outcome: "missing" as const })));
    } else {
      if (result.status !== "pass") check.issues.push("caller-" + result.status);
      for (const outcome of ["preserved", "fixed", "lost", "remaining"] as const)
        check.callers.push(...result[outcome].map(({ suite, method }) => ({ suite, method, outcome })));
    }
  }
  return finish();
}

try {
  const input = JSON.parse(readFileSync(0, "utf8")) as NativeWork | {flow:FlowWork};
  process.stdout.write(JSON.stringify("flow" in input ? verifyFlow(input.flow) : run(input)));
} catch {
  process.stdout.write(JSON.stringify({ error: "environment" }));
}
