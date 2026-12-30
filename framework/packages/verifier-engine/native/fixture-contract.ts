import ts from "typescript";
import { join } from "node:path";
import type { NativeFlow } from "@client-agent-os/core-types";
import { sha256 } from "./index.js";
import { checkout } from "./reference-jest.js";
import { hostPrograms } from "./contract.js";

type Part = { scope: string; tests: string };
type Input = { suite: string; file: string; original: string; parts: Part[] };
export type FixtureFinding = { suite: string; scope: string; field: string; line: number };
const version = "fixture-record.v1";
export type FixtureProof = {
  version: typeof version;
  compiler: string;
  pin: string;
  suites: number;
  findings: FixtureFinding[];
};

// Type-check only supplied scalar values in positions requiring records. This
// leaves partial test doubles, unions accepting scalars and old suites intact.
// Never run the test body or expose a private expression to the generator.
export function recordMismatches(inputs: Input[]) {
  const files = new Map<string, { text: string; spans: { start: number; end: number; scope: string }[] }>();
  for (const { file, original, parts } of inputs) {
    if (files.has(file)) throw Error("重复验收入口");
    let text = original;
    const spans = parts.map(({ scope, tests }) => {
      const start = text.length;
      text += "\n" + tests + "\n";
      return { scope, start, end: text.length };
    });
    files.set(file, { text, spans });
  }
  const opts: ts.CompilerOptions = {
    types: [],
    strictNullChecks: true,
    skipLibCheck: true,
    noEmit: true,
    module: ts.ModuleKind.ESNext,
    moduleResolution: ts.ModuleResolutionKind.Bundler,
    target: ts.ScriptTarget.ESNext,
  };
  const host = ts.createCompilerHost(opts);
  const read = host.readFile.bind(host);
  host.readFile = (name) => files.get(name)?.text ?? read(name);
  const program = ts.createProgram([...files.keys()], opts, host);
  const checker = program.getTypeChecker(),
    findings: FixtureFinding[] = [];
  for (const { file, suite, original } of inputs) {
    const sf = program.getSourceFile(file);
    const { text, spans } = files.get(file)!;
    if (!sf || sf.text !== text || program.getSyntacticDiagnostics(sf).length) throw Error("验收输入解析失败");
    const visit = (node: ts.Node): void => {
      if (node.end <= original.length) return;
      if (ts.isPropertyAssignment(node)) {
        const v = node.initializer;
        const span = spans.find((s) => v.pos >= s.start && v.end <= s.end);
        const target = span && checker.getContextualType(v);
        if (span && target) {
          const expected = checker.getNonNullableType(target);
          const choices = expected.isUnion() ? expected.types : [expected];
          const record =
            choices.length > 0 &&
            choices.every(
              (t) => t.flags & ts.TypeFlags.Object && t.getProperties().length > 0 && !checker.isArrayType(t)
            );
          if (record) {
            const actual = checker.getTypeAtLocation(v);
            const scalar =
              ts.TypeFlags.StringLike | ts.TypeFlags.NumberLike | ts.TypeFlags.BooleanLike | ts.TypeFlags.BigIntLike;
            if (
              (actual.isUnion() ? actual.types : [actual]).every((t) => t.flags & scalar) &&
              !checker.isTypeAssignableTo(actual, target)
            )
              findings.push({
                suite,
                scope: span.scope,
                field: ts.isIdentifier(node.name) ? node.name.text : "property",
                line: text.slice(span.start, v.getStart(sf)).split("\n").length - 1,
              });
          }
        }
      }
      ts.forEachChild(node, visit);
    };
    visit(sf);
  }
  return findings;
}

function registered(p: NativeFlow) {
  const hosts = p.contract ? hostPrograms(p) : new Map<string, string>();
  return p.units.map(({ test: suite }) => ({
    suite,
    parts: [
      { scope: "contract", tests: hosts.get(suite) ?? "" },
      ...(["published", "independent"] as const)
        .filter((scope) => p[scope].suite === suite)
        .map((scope) => ({ scope, tests: p[scope].tests })),
    ],
  }));
}
function stamp(p: NativeFlow, inputs: ReturnType<typeof registered>) {
  return sha256(JSON.stringify([version, ts.version, p.head, p.tree, inputs]));
}
// Private holdouts may be checked separately before enrollment. Their proof
// cannot stand in for the registered suite proof.
export function fixtureContract(p: NativeFlow, extra?: ReadonlyMap<string, string>): FixtureProof {
  const inputs = registered(p);
  if (extra) {
    if (extra.size !== inputs.length) throw Error("预留用例入口不完整");
    for (const row of inputs) {
      const tests = extra.get(row.suite);
      if (!tests?.trim()) throw Error("缺少预留用例");
      row.parts.push({ scope: "holdout", tests });
    }
  }
  const findings = recordMismatches(
    inputs.map((row) => ({
      ...row,
      file: join(p.repo, "apps/reference/RN", row.suite),
      original: checkout(p.repo, row.suite),
    }))
  );
  return { version, compiler: ts.version, pin: stamp(p, inputs), suites: inputs.length, findings };
}
export function validFixtures(p: NativeFlow, proof?: FixtureProof) {
  return (
    p.observations !== "jest-read-v7" ||
    !!(
      proof &&
      proof.version === version &&
      proof.compiler === ts.version &&
      proof.pin === stamp(p, registered(p)) &&
      proof.suites === p.units.length &&
      Array.isArray(proof.findings) &&
      proof.findings.length === 0
    )
  );
}
