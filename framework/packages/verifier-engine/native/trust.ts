import ts from "typescript";
import type { NativeFlow } from "@client-agent-os/core-types";
import { methodKey, sha256, type EvidenceRow } from "./evidence.js";
import { checkout } from "./reference-jest.js";
import { appendTests } from "./fixtures.js";

const routes = ["published", "independent"] as const;
type Route = (typeof routes)[number];
type Fault = NonNullable<NativeFlow["trust"]>[Route];
export type Observation = { fixture: string; source: string; mutant: string; rows: EvidenceRow[] };
export type TrustProof = { digest: string; routes: Record<Route, Observation> };
const hash = (value: unknown) => sha256(JSON.stringify(value));

// Require a direct, awaited test in the registered suite. A title on a
// different test, an uncalled nested callback or a comment cannot qualify.
function awaitedTest(program: string, method: string) {
  const file = ts.createSourceFile("suite.tsx", program, ts.ScriptTarget.Latest, true);
  return (
    file.statements.filter((stmt) => {
      if (!ts.isExpressionStatement(stmt) || !ts.isCallExpression(stmt.expression)) return false;
      const call = stmt.expression,
        [name, fn] = call.arguments;
      if (
        call.expression.getText(file) !== "it" ||
        !name ||
        !ts.isStringLiteral(name) ||
        name.text !== method ||
        !fn ||
        !ts.isArrowFunction(fn) ||
        !fn.modifiers?.some((m) => m.kind === ts.SyntaxKind.AsyncKeyword)
      )
        return false;
      function awaits(n: ts.Node): boolean {
        if (ts.isFunctionLike(n)) return false;
        return ts.isAwaitExpression(n) || ts.forEachChild(n, (c) => awaits(c) || undefined) === true;
      }
      return awaits(fn.body);
    }).length === 1
  );
}

export function faultBytes(source: string, rule: Fault) {
  const start = source.indexOf(rule.before);
  if (start < 0 || source.indexOf(rule.before, start + 1) >= 0 || rule.before === rule.after) return;
  return source.slice(0, start) + rule.after + source.slice(start + rule.before.length);
}

export function routeObserved(p: NativeFlow, name: Route, seen?: Observation, read = checkout) {
  const spec = p.trust?.[name],
    probe = p[name];
  if (!spec || !seen || !Array.isArray(seen.rows) || !p.units[spec.unit] || !awaitedTest(probe.tests, spec.method))
    return false;
  const source = read(p.repo, p.units[spec.unit]!.source),
    mutant = faultBytes(source, spec);
  const fixture = hash([[probe.suite, sha256(appendTests(read(p.repo, probe.suite), probe.tests))]]);
  if (!mutant || seen.source !== sha256(source) || seen.mutant !== sha256(mutant) || seen.fixture !== fixture)
    return false;
  const rows = new Map(seen.rows.map((r) => [r.method, r]));
  return (
    rows.size === seen.rows.length &&
    rows.size === probe.cases.length &&
    probe.cases.every((c) => {
      const row = rows.get(c.method);
      if (!row || row.sample || row.suite !== probe.suite) return false;
      if (c.method !== spec.method) return c.baseline === row.kind;
      return (
        c.baseline === "pass" &&
        row.kind === "assertion" &&
        row.via === "structured" &&
        ["toEqual", "toBe"].includes(row.matcher)
      );
    })
  );
}

export function sealTrust(p: NativeFlow, base: EvidenceRow[], observations: TrustProof["routes"]): TrustProof {
  const normalized = routes.map((name) => {
    const { fixture, source, mutant, rows } = observations[name];
    return [
      name,
      fixture,
      source,
      mutant,
      rows.map((r) => [methodKey(r), r.kind, r.kind === "assertion" ? r.matcher : null]).sort(),
    ];
  });
  return {
    digest: hash([p.head, p.tree, p.requirement, p.trust, base.map(methodKey).sort(), normalized]),
    routes: observations,
  };
}

export function validTrust(p: NativeFlow, base: EvidenceRow[], proof?: TrustProof, read = checkout) {
  if (!p.trust) return proof === undefined;
  if (!proof?.routes || p.preflight !== "jest-v1") return false;
  return (
    routes.every((name) => routeObserved(p, name, proof.routes[name], read)) &&
    sealTrust(p, base, proof.routes).digest === proof.digest
  );
}
