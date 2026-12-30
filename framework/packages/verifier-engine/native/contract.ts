import { posix } from "node:path";
import ts from "typescript";
import type { NativeFlow } from "@client-agent-os/core-types";
import { sha256, methodKey, type EvidenceRow } from "./evidence.js";
import { addedEvidence, type VersionEvidence } from "./impact.js";
import { checkout, type replayJest } from "./reference-jest.js";
import { appendTests, checkFixture } from "./fixtures.js";
import { intervalBoundary } from "./interval-contract.js";

export type ContractProof = {
  individual?: { unit: number; method: string; boundary: string; rows: EvidenceRow[] }[];
  digest: string;
  fixture: string;
  boundary: string;
  original: EvidenceRow[];
  changed: EvidenceRow[];
};
const hash = (x: unknown) => sha256(JSON.stringify(x));
const parse = (path: string, body: string) => ts.createSourceFile(path, body, ts.ScriptTarget.Latest, true);

function probes(p: NativeFlow) {
  const c = p.contract!;
  return c.version === "host-v2" ? c.probes : c.probes.map((probe, unit) => ({ ...probe, unit }));
}
export function hostPrograms(p: NativeFlow) {
  const entries = probes(p);
  return new Map(
    p.units.map((u, i) => [
      u.test,
      entries
        .filter((t) => t.unit === i)
        .map((t) => t.tests)
        .join("\n"),
    ])
  );
}

// Explain missing named exports of literal mock factories only on an actual
// host failure. An unused import or an opaque factory is not a blocking rule.
export function missingExports(source: string, code: string, suite: string, fixture: string) {
  const key = (file: string, id: string) => (id.startsWith(".") ? posix.join(posix.dirname(file), id) : id);
  const mocks = new Map<string, Set<string>>();
  for (const s of parse(suite, fixture).statements) {
    if (
      !ts.isExpressionStatement(s) ||
      !ts.isCallExpression(s.expression) ||
      s.expression.expression.getText() !== "jest.mock"
    )
      continue;
    const [id, factory] = s.expression.arguments;
    if (!id || !ts.isStringLiteral(id) || !factory || !ts.isArrowFunction(factory)) continue;
    const body = ts.isParenthesizedExpression(factory.body) ? factory.body.expression : factory.body;
    if (!ts.isObjectLiteralExpression(body) || body.properties.some((x) => !x.name || !ts.isIdentifier(x.name)))
      continue;
    mocks.set(key(suite, id.text), new Set(body.properties.map((x) => x.name!.getText())));
  }
  const gaps: string[] = [];
  for (const d of parse(source, code).statements) {
    if (!ts.isImportDeclaration(d) || !ts.isStringLiteral(d.moduleSpecifier) || d.importClause?.isTypeOnly) continue;
    const fields = mocks.get(key(source, d.moduleSpecifier.text)),
      names = d.importClause?.namedBindings;
    if (!fields || !names || !ts.isNamedImports(names)) continue;
    for (const name of names.elements) {
      const field = (name.propertyName ?? name.name).text;
      if (!name.isTypeOnly && !fields.has(field)) gaps.push(field);
    }
  }
  return gaps;
}

type Rule = NonNullable<NativeFlow["trust"]>["published"];
// A point mutation can turn one future cache entry into a miss yet leave
// conflicting legacy reads green. Also exercise the lower age bound across
// the fixture when the probe actually writes that timestamp in the future.
// Restrict substitutions to a checked host expression and never infer a
// rule from the public title or interpolate an incoming test expression.
export function ageBoundary(rule: Rule, tests:string):Rule|undefined{
  const parts=/^([a-zA-Z_$][\w$]*) - ([a-zA-Z_$][\w$]*)\.([a-zA-Z_$][\w$]*) (?:<|<=) [A-Za-z_$][\w$]* &&$/.exec(rule.before);
  if(!parts||!/expect\(\w+\s*!==\s*null\)\.toEqual\(false\);/.test(tests))return;
  let future=false;
  function scan(n:ts.Node){
    if(ts.isPropertyAssignment(n)&&ts.isIdentifier(n.name)&&n.name.text===parts![3]){
      const e=n.initializer;
      if(ts.isBinaryExpression(e)&&e.operatorToken.kind===ts.SyntaxKind.PlusToken&&e.left.getText()==="Date.now()"){
        const delta=ts.isParenthesizedExpression(e.right)?e.right.expression:e.right;
        if(ts.isNumericLiteral(delta)&&Number.isSafeInteger(Number(delta.text))&&Number(delta.text)>0)future=true;
      }
    }
    ts.forEachChild(n,scan);
  }
  scan(parse("probe.ts",tests));
  if(!future)return;
  const after=parts[2]+"."+parts[3]+" <= "+parts[1]+" && "+rule.before;
  return after===rule.after?undefined:{...rule,after};
}
function labels(p: NativeFlow, rows: EvidenceRow[], active: Rule[] | "candidate") {
  if (!p.contract || !Array.isArray(rows) || rows.length !== p.contract.probes.length) return false;
  return probes(p).every((s) => {
    const r = rows.find((x) => x?.suite === p.units[s.unit]?.test && x.method === s.method && !x.sample);
    const kind =
      active === "candidate" || active.some((b) => b.unit === s.unit && b.method === s.method) ? "pass" : s.baseline;
    return (
      r?.kind === kind &&
      (r.kind !== "assertion" || (r.via === "structured" && ["toBe", "toEqual"].includes(r.matcher)))
    );
  });
}
export function hostPasses(p: NativeFlow, rows?: EvidenceRow[]) {
  return p.contract ? labels(p, rows ?? [], "candidate") : rows === undefined;
}

// Resolve every cut against the same pristine bytes. Never let the output of
// one replacement become the input anchor of a second one.
function overlay(sources: string[], rules: Rule[]) {
  const result = [...sources];
  for (const [unit, source] of sources.entries()) {
    const edits = rules
      .filter((r) => r.unit === unit)
      .map((rule) => ({ rule, at: source.indexOf(rule.before) }))
      .sort((a, b) => b.at - a.at);
    let end = source.length;
    for (const { rule, at } of edits) {
      if (
        at < 0 ||
        source.indexOf(rule.before, at + 1) !== -1 ||
        at + rule.before.length > end ||
        rule.before === rule.after
      )
        return;
      result[unit] = result[unit]!.slice(0, at) + rule.after + result[unit]!.slice(at + rule.before.length);
      end = at;
    }
    if (edits.length && result[unit] === source) return;
  }
  return result;
}
const keys = (rows: EvidenceRow[]) =>
  rows.map((r) => [methodKey(r), r.kind, r.kind === "assertion" ? r.matcher : null]).sort();
function identity(p: NativeFlow, base: EvidenceRow[], read: typeof checkout) {
  const c = p.contract!,
    programs = hostPrograms(p);
  const rules = c.version === "host-v1" ? [c.boundary] : c.boundaries;
  if (
    !rules.every((b) =>
      probes(p).some(
        (s) => s.unit === b.unit && s.method === b.method && (c.version === "host-v2" || s.baseline === "assertion")
      )
    )
  )
    return;
  const files = [...new Set([...p.units.map((u) => u.test), p.published.suite, p.independent.suite, ...p.regression])];
  const fixture = hash(
    files.map((path) => {
      const bytes = read(p.repo, path),
        extra = programs.get(path);
      return [path, sha256(extra ? appendTests(bytes, extra) : bytes)];
    })
  );
  const sources = p.units.map((u) => read(p.repo, u.source));
  const joint = overlay(sources, rules);
  if (!joint) return;
  const combined = c.version === "host-v2";
  const fingerprint = (b: string[]) => (combined ? hash(b.map((v) => sha256(v))) : sha256(b[rules[0]!.unit]!));
  const boundary = fingerprint(joint);
  const extra=combined && p.observations==="jest-read-v7"?rules.flatMap(rule=>{
    const probe=probes(p).find(x=>x.method===rule.method&&x.unit===rule.unit);
    const age=probe&&ageBoundary(rule,probe.tests);
    const suite=p.units[rule.unit]!.test;
    const examples=[p.published,p.independent].filter(x=>x.suite===suite).map(x=>x.tests).join("\n");
    const interval=probe&&intervalBoundary(rule,probe.tests,examples,sources[rule.unit]!);
    return age?[age]:interval?[interval]:[];
  }):[];
  const runs = combined ? [...rules,...extra].map((rule) => ({ rule, bytes: overlay(sources, [rule])! })) : [];
  const seal = (original: EvidenceRow[], changed: EvidenceRow[], steps: EvidenceRow[][]): ContractProof => {
    const individual = runs.map(({ rule, bytes }, i) => ({
      unit: rule.unit,
      method: rule.method,
      boundary: fingerprint(bytes),
      rows: steps[i]!,
    }));
    return {
      fixture,
      boundary,
      original,
      changed,
      ...(combined ? { individual } : {}),
      digest: hash([
        c,
        p.requirement,
        p.head,
        p.tree,
        p.units,
        fixture,
        fingerprint(sources),
        boundary,
        keys(base),
        keys(original),
        keys(changed),
        ...(combined ? [individual.map((t) => [t.unit, t.method, t.boundary, keys(t.rows)])] : []),
      ]),
    };
  };
  return { programs, files, fixture, sources, joint, rules, runs, boundary, seal, combined, fingerprint };
}
export function validContract(p: NativeFlow, base: EvidenceRow[], proof?: ContractProof, read = checkout) {
  if (!p.contract) return proof === undefined;
  if (!proof || !labels(p, proof.original, [])) return false;
  const id = identity(p, base, read);
  if (!id || proof.fixture !== id.fixture || proof.boundary !== id.boundary || !labels(p, proof.changed, id.rules))
    return false;
  if (id.combined) {
    const steps = proof.individual;
    if (
      !Array.isArray(steps) ||
      steps.length !== id.runs.length ||
      !id.runs.every(({ rule, bytes }, i) => {
        const r = steps[i];
        return (
          r?.method === rule.method &&
          r.unit === rule.unit &&
          r.boundary === id.fingerprint(bytes) &&
          labels(p, r.rows, [rule])
        );
      })
    )
      return false;
  } else if (proof.individual !== undefined) return false;
  return proof.digest === id.seal(proof.original, proof.changed, proof.individual?.map((s) => s.rows) ?? []).digest;
}

export function measureContract(
  p: NativeFlow,
  base: EvidenceRow[],
  replay: ReturnType<typeof replayJest>,
  read = checkout
): { proof: ContractProof } | { issue: string; details: string[] } {
  const failure = (issue: string, details: string[] = []) => ({ issue: "contract-" + issue, details });
  const id = identity(p, base, read);
  if (!id) return failure("boundary-target");
  const entries = probes(p);
  for (const [index, unit] of p.units.entries()) {
    const tests = id.programs.get(unit.test)!,
      suite = unit.test,
      original = read(p.repo, suite);
    const code = parse(unit.source, read(p.repo, unit.source));
    const issues = checkFixture({ suite, original, tests }, false, true, [code, code]);
    const stmts = parse(suite, tests).statements,
      expected = entries.filter((e) => e.unit === index);
    if (
      issues.length ||
      stmts.length !== expected.length ||
      !stmts.every((s, i) => {
        if (
          !ts.isExpressionStatement(s) ||
          !ts.isCallExpression(s.expression) ||
          s.expression.expression.getText() !== "it"
        )
          return false;
        const key = s.expression.arguments[0];
        return !!key && ts.isStringLiteral(key) && key.text === expected[i]!.method;
      })
    )
      return failure("host-scope", [suite, ...issues]);
  }
  const ctx = replay(
    p.units[0]!.source,
    id.files,
    id.programs,
    p.units.slice(1).map((u) => u.source)
  );
  function checked(r: VersionEvidence, bytes: string) {
    return r.fixture === id!.fixture && r.implementation === sha256(bytes) && r.fixture === ctx.fixture;
  }
  const before = ctx.run(id.sources[0]!);
  if (!checked(before, id.sources[0]!)) return failure("host-evidence");
  const old = addedEvidence(before, base);
  if (old.status !== "complete" || !labels(p, old.rows, [])) {
    const details = entries.flatMap((s) => {
      const u = p.units[s.unit]!;
      return old.rows.some((r) => r.suite === u.test && r.method === s.method && r.kind === "runtime")
        ? [u.test, ...missingExports(u.source, read(p.repo, u.source), u.test, read(p.repo, u.test))]
        : [];
    });
    return failure("host-" + (old.status === "complete" ? "behavior" : old.status), details);
  }
  const steps: EvidenceRow[][] = [];
  for (const { rules, bytes } of [
    ...id.runs.map((t) => ({ rules: [t.rule], bytes: t.bytes })),
    { rules: id.rules, bytes: id.joint },
  ]) {
    const joint = rules.length > 1;
    const expanded = !joint && !id.rules.includes(rules[0]!);
    const context = id.combined ? [joint ? "combined" : expanded ? "expanded" : "individual", ...rules.map((b) => b.method)] : [];
    const peers = new Map<string, string>();
    bytes.forEach((v, i) => {
      if (i > 0 && v !== id.sources[i]) peers.set(p.units[i]!.source, v);
    });
    const changed = ctx.run(bytes[0]!, peers);
    if (!checked(changed, bytes[0]!)) return failure("boundary-evidence", context);
    const lost = changed.rows.filter((r) => r.kind !== "pass" && base.some((b) => methodKey(r) === methodKey(b)));
    if (lost.length) {
      const issue = joint
        ? "combined-conflict"
        : lost.some((r) => r.kind === "runtime")
        ? "regression-runtime"
        : lost.some((r) => r.kind === "assertion")
        ? "regression-conflict"
        : "boundary-evidence";
      return failure(issue, [
        ...context,
        ...lost.map((r) => (id.combined ? r.kind + " " + methodKey(r) : methodKey(r))),
      ]);
    }
    if (changed.status !== "complete") return failure("boundary-evidence", context);
    const extra = addedEvidence(changed, base);
    if (extra.status !== "complete" || !labels(p, extra.rows, rules))
      return failure(joint ? "combined-behavior" : "boundary-behavior", context);
    if (joint || !id.combined) return { proof: id.seal(old.rows, extra.rows, steps) };
    steps.push(extra.rows);
  }
  return failure("boundary-evidence");
}
