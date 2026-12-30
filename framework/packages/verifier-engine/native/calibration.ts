import type { NativeFlow } from "@client-agent-os/core-types";
import { methodKey, sha256 } from "./evidence.js";
import { guardInjection } from "./injected-errors.js";
import { supplement } from "./fixture-calibration.js";
import { checkFlowProbe, type FlowWork } from "./flow.js";
import { checkout } from "./reference-jest.js";
import type { NativeCheck } from "./runtime.js";

function complete(p: NativeFlow, c: NativeCheck) {
  const { original, tests } = c;
  if (
    !tests?.length ||
    !original?.length ||
    tests.length !== original.length ||
    !c.staticChecks ||
    c.staticChecks.some((s) => !p.units.some((u) => s.startsWith("RN/" + u.source + ":")))
  )
    return false;
  const ids = new Set(tests.map(methodKey));
  return (
    ids.size === tests.length &&
    new Set(original.map(methodKey)).size === ids.size &&
    tests.every((t) => t.kind === "pass" && p.units.some((u) => u.test === t.suite)) &&
    p.units.every((u) => tests.some((t) => t.suite === u.test)) &&
    original.every((r) => ids.has(methodKey(r))) &&
    original.some((r) => r.kind === "pass")
  );
}

export function generatedTestsPass(p: NativeFlow, c: NativeCheck) {
  return (
    complete(p, c) &&
    c.issues.every((i) => i === "published-behavior" || i.startsWith("published-") || i === "static") &&
    c.original!.some((r) => r.kind === "assertion") &&
    c.original!.every((r) => r.kind === "pass" || r.kind === "assertion")
  );
}

// Pure, reproducible decision. The fixture is read from the frozen checkout,
// never from generated tests or the published/independent acceptance suites' additions.
function runtimeTarget(p: NativeFlow, c: NativeCheck) {
  if (
    p.calibration !== "fixture-v1" ||
    c.status !== "inconclusive" ||
    !c.issues.includes("original-runtime") ||
    c.issues.some((i) => !["original-runtime", "agent-controls"].includes(i)) ||
    !complete(p, c) ||
    c.staticChecks?.length ||
    checkFlowProbe(p.published, c.published ?? [], "candidate") !== "pass"
  )
    return;
  const errors = c.original!.filter((r) => r.kind !== "pass" && r.kind !== "assertion");
  if (
    !errors.length ||
    errors.length > (p.contract ? 4 : 1) ||
    errors.some((row) => row.kind !== "runtime" || row.sample || !p.units.some((u) => u.test === row.suite))
  )
    return;
  return errors;
}

export function calibrationPlan(
  p: NativeFlow,
  proposal: NonNullable<FlowWork["proposal"]>,
  c: NativeCheck,
  load = checkout
) {
  const rows = runtimeTarget(p, c);
  if (!rows || proposal.files.length !== p.units.length) return;
  const row = rows[0]!;
  if (p.contract) {
    const files = proposal.files.map((f) => ({ ...f }));
    const guarded = [];
    for (const { suite, method } of rows) {
      const index = p.units.findIndex((u) => u.test === suite);
      const file = files[index]!,
        fixture = load(p.repo, suite);
      const result = guardInjection(suite, fixture, file.tests, method);
      if (!result) break;
      file.tests = result.tests;
      guarded.push({ suite, method, mock: result.mock, fixture: sha256(fixture), tests: sha256(file.tests) });
    }
    if (guarded.length === rows.length)
      return {
        method: row.method,
        suite: row.suite,
        mock: guarded[0]!.mock,
        fixture: guarded[0]!.fixture,
        setup: sha256(JSON.stringify(guarded)),
        guarded,
        proposal: { ...proposal, files },
      };
    if (rows.length !== 1) return;
  }
  const index = p.units.findIndex((u) => u.test === row.suite),
    original = load(p.repo, row.suite);
  const added = supplement(row.suite, original, proposal.files[index]!.tests, row.method);
  if (!added) return;
  const files = proposal.files.map((file, i) => (i === index ? { ...file, tests: added.tests } : file));
  return {
    suite: row.suite,
    method: row.method,
    mock: added.id,
    fixture: sha256(original),
    setup: sha256(added.setup),
    proposal: { ...proposal, files },
  };
}

export function retainsCalibration(p: NativeFlow, before: NativeCheck, after: NativeCheck) {
  if (
    !runtimeTarget(p, before) ||
    after.status !== "pass" ||
    after.issues.length ||
    after.staticChecks?.length ||
    checkFlowProbe(p.published, after.published ?? [], "candidate") !== "pass" ||
    !generatedTestsPass(p, after) ||
    before.original!.length !== after.original!.length
  )
    return false;
  const results = new Map(after.original!.map((r) => [methodKey(r), r]));
  return before.original!.every((r) => {
    const observed = results.get(methodKey(r));
    if (r.kind === "runtime") return observed?.kind === "assertion";
    if (r.kind === "assertion")
      return observed?.kind === "assertion" && observed.matcher === r.matcher && observed.via === r.via;
    return observed?.kind === r.kind;
  });
}
