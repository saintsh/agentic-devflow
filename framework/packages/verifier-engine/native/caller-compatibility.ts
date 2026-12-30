import { posix } from "node:path";
import { isDeepStrictEqual } from "node:util";
import ts from "typescript";
import type { NativeFlow } from "@client-agent-os/core-types";
import { methodKey, sha256, type EvidenceRow, type VersionEvidence } from "./index.js";
import { checkout, replayJest } from "./reference-jest.js";
import type { sharedPlan } from "./shared-image.js";

type Provider = NonNullable<ReturnType<typeof sharedPlan>>;
type Missing = NonNullable<VersionEvidence["missingBinding"]>;
const allowed = new Map<string, [Missing, string]>([
  ["services/storage", ["storage.getString", "getString: () => undefined,"]],
  ["services/storage/storage", ["storage.getString", "getString: () => undefined,"]],
  ["services/languagePreference", ["languagePreference.getEffectiveLanguage", "getEffectiveLanguage: () => 'en',"]],
]);

// Only an existing literal Jest factory, with a single missing dependency.
// Neither CLI output nor an error string can supply code for this insertion.
export function callerSupplement(suite: string, source: string, provider: string) {
  if (provider !== "services/api/clientUtils.ts") return;
  const f = ts.createSourceFile(suite, source, ts.ScriptTarget.Latest, true);
  const fixes: { name: Missing; bytes: string }[] = [];
  for (const n of f.statements) {
    if (!ts.isExpressionStatement(n) || !ts.isCallExpression(n.expression)) continue;
    const call = n.expression,
      [path, fn] = call.arguments;
    if (
      call.expression.getText(f) !== "jest.mock" ||
      call.arguments.length !== 2 ||
      !path ||
      !ts.isStringLiteral(path) ||
      !path.text.startsWith(".") ||
      !fn ||
      !ts.isArrowFunction(fn) ||
      fn.parameters.length ||
      fn.modifiers
    )
      continue;
    const spec = allowed.get(posix.join(posix.dirname(suite), path.text));
    if (!spec) continue;
    const obj = ts.isParenthesizedExpression(fn.body) ? fn.body.expression : fn.body;
    if (
      !ts.isObjectLiteralExpression(obj) ||
      !obj.properties.length ||
      obj.properties.some(
        (p) => !ts.isPropertyAssignment(p) || !ts.isIdentifier(p.name) || p.name.text === spec[0].split(".")[1]
      )
    )
      continue;
    const offset = obj.getStart(f) + 1;
    // Keep line coordinates stable for parameterized Jest rows. A factory
    // forwarding to a file-level variable cannot serve module initialization
    // before Babel initializes the variable. Create the same mock inside the
    // hoisted factory, then give the existing fixture its original handle.
    let bytes = source.slice(0, offset) + " " + spec[1] + source.slice(offset);
    if (
      spec[0] === "storage.getString" &&
      path.text === "../../storage" &&
      source.startsWith(
        "const mockGetObject = jest.fn();\nconst mockSetObject = jest.fn();\n\njest.mock('../../storage', () => ({\n  getObject: (...args: unknown[]) => mockGetObject(...args),\n  setObject: (...args: unknown[]) => mockSetObject(...args),\n}));"
      )
    ) {
      bytes = bytes
        .replace("getObject: (...args: unknown[]) => mockGetObject(...args),", "getObject: jest.fn(),")
        .replace(
          "const mockGetObject = jest.fn();",
          "const mockGetObject = jest.requireMock('../../storage').getObject as jest.Mock;"
        );
    }
    fixes.push({ name: spec[0], bytes });
  }
  return fixes.length === 1 ? fixes[0] : undefined;
}
type Caller = {
  suite: string;
  source: string;
  original: string;
  provider: string;
  probe: string;
  binding: Missing | null;
  fixture: string;
  tests: number;
  methods: string;
};
export type CallerProof = { version: "caller-v1"; rows: Caller[] };
function layout(p: NativeFlow, provider: Provider) {
  return p.units.map((u) => {
    const suite = checkout(p.repo, u.test),
      source = checkout(p.repo, u.source);
    const fix = callerSupplement(u.test, suite, provider.path);
    const path = posix.relative(posix.dirname(u.source), provider.path.slice(0, -3));
    const request = JSON.stringify(path.startsWith(".") ? path : "./" + path);
    const probe =
      "if (typeof require(" +
      request +
      ")." +
      provider.symbol +
      " !== 'function') throw Error('caller-export');\n" +
      source;
    const fixture = fix?.bytes ?? suite;
    const row = {
      suite: u.test,
      source: sha256(source),
      original: sha256(suite),
      provider: sha256(provider.source),
      probe: sha256(probe),
      binding: fix?.name ?? null,
      fixture: sha256(fixture),
    };
    return { u, fixture, probe, row };
  });
}
export function callerFixtures(p: NativeFlow, provider?: Provider) {
  const result = new Map<string, string>();
  if (provider && p.units[0]?.shared?.caller)
    for (const { u, row, fixture } of layout(p, provider)) if (row.binding) result.set(u.test, fixture);
  return result;
}
const identity = (rows: EvidenceRow[]) => sha256(JSON.stringify(rows.map(methodKey).sort()));
function expected(p: NativeFlow, provider: Provider, base: EvidenceRow[]): CallerProof {
  return {
    version: "caller-v1",
    rows: layout(p, provider).map(({ row }) => {
      const tests = base.filter((t) => t.suite === row.suite);
      return { ...row, tests: tests.length, methods: identity(tests) };
    }),
  };
}
export function validCallers(p: NativeFlow, provider: Provider, base: EvidenceRow[], proof?: CallerProof) {
  if (!p.units[0]?.shared?.caller) return proof === undefined;
  if (!proof || base.some((t) => t.kind !== "pass")) return false;
  return isDeepStrictEqual(expected(p, provider, base), proof) && proof.rows.every((t) => t.tests > 0);
}

// Exercise actual module initialization in the caller, including the caller's
// own mocks and the installed RN globals. Every old test must still run.
export function checkCallers(
  p: NativeFlow,
  provider: Provider,
  base: EvidenceRow[],
  hidden: string[]
): { proof?: CallerProof; issue?: string } {
  if (!p.units[0]?.shared?.caller) return {};
  const replay = replayJest(p.repo, hidden, "jest-read-v7", true);
  const proof = expected(p, provider, base);
  for (const [i, { u, fixture, probe, row }] of layout(p, provider).entries()) {
    const run = (fixtures?: Map<string, string>) => {
      const ctx = replay(u.source, [u.test], "", [provider.path], fixtures);
      const v = ctx.run(probe, new Map([[provider.path, provider.source]]));
      const ok =
        v.status === "complete" &&
        v.fixture === ctx.fixture &&
        v.implementation === row.probe &&
        v.rows.length > 0 &&
        v.rows.every((t) => t.kind === "pass") &&
        identity(v.rows) === proof.rows[i]!.methods;
      return { ok, v };
    };
    const first = run();
    if (row.binding) {
      if (first.v.status !== "runtime" || first.v.missingBinding !== row.binding)
        return { issue: "caller-" + i + "-binding-unconfirmed" };
      const control = replay(u.source, [u.test], "", [], new Map([[u.test, fixture]]));
      const old = checkout(p.repo, u.source),
        v = control.run(old);
      if (
        v.status !== "complete" ||
        v.fixture !== control.fixture ||
        v.implementation !== sha256(old) ||
        v.rows.some((r) => r.kind !== "pass") ||
        identity(v.rows) !== proof.rows[i]!.methods
      )
        return { issue: "caller-" + i + "-baseline" };
      if (!run(new Map([[u.test, fixture]])).ok) return { issue: "caller-" + i + "-incompatible" };
    } else if (!first.ok)
      return {
        issue:
          "caller-" +
          i +
          "-" +
          (first.v.missingBinding ?? (first.v.status === "complete" ? "regression" : first.v.status)),
      };
  }
  return { proof };
}
