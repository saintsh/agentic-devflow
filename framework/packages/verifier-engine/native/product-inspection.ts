import ts from "typescript";
import { posix } from "node:path";
import { execFileSync } from "node:child_process";
import { requiresStableInput } from "@client-agent-os/core-types";
import type { ProductAnalysis, ProductAcceptance, ProductRequest } from "@client-agent-os/core-types";
import { checkout, replayJest } from "./reference-jest.js";
import { projectIndex } from "./project-index.js";
import { productScope } from "./product-scope.js";
import { sha256 } from "./evidence.js";

export function importedCaller(code: string, relative: string, symbol: string) {
  const tree = ts.createSourceFile("caller.tsx", code, ts.ScriptTarget.Latest, true);
  const names = new Set<string>();
  for (const stmt of tree.statements) {
    if (!ts.isImportDeclaration(stmt) || !ts.isStringLiteral(stmt.moduleSpecifier) || stmt.importClause?.isTypeOnly)
      continue;
    const spec = stmt.moduleSpecifier.text.replace(/\.tsx?$/, "");
    if (!spec.startsWith(".") || posix.normalize(spec) !== posix.normalize(relative)) continue;
    const bindings = stmt.importClause?.namedBindings;
    if (bindings && ts.isNamedImports(bindings))
      for (const b of bindings.elements)
        if (!b.isTypeOnly && (b.propertyName ?? b.name).text === symbol) names.add(b.name.text);
  }
  let calls = 0;
  function visit(node: ts.Node) {
    if (ts.isCallExpression(node) && ts.isIdentifier(node.expression) && names.has(node.expression.text)) calls++;
    ts.forEachChild(node, visit);
  }
  if (names.size) visit(tree);
  return calls;
}
export function proveProductCallers(repo: string, plan: ProductAnalysis) {
  return plan.entries.map((e) => {
    const src = "services/" + e.service;
    const rel = posix.relative(posix.dirname(e.caller), src);
    const code = checkout(repo, e.caller);
    const calls = importedCaller(code, rel, e.symbol);
    if (!calls) throw Error("unbound-import-or-call");
    const dirty = execFileSync("git", ["status", "--porcelain", "--", "apps/reference/RN/" + e.caller], {
      cwd: repo,
      encoding: "utf8",
    });
    if (dirty) throw Error("dirty-caller");
    return { service: e.service, caller: e.caller, hash: sha256(code), calls };
  });
}
export function productInventory(repo: string) {
  const rows = new Map<string, string[]>();
  const index = projectIndex(repo);
  for (const line of index.content.split("\n")) {
    const [name, path] = line.split("\t");
    const match = /^services\/([A-Za-z]\w*\/[A-Za-z]\w*)\.ts$/.exec(path ?? "");
    if (!match || !name) continue;
    const file = match[1]!;
    if (!rows.has(file)) rows.set(file, []);
    rows.get(file)!.push(name);
  }
  const data = [...rows.keys()]
    .sort()
    .map((k) => k + " " + rows.get(k)!.join(","))
    .join("\n");
  return { index: index.digest, files: rows.size, digest: sha256(data), data };
}
function excerpt(src: string, symbol: string, cap: number) {
  if (src.length <= cap) return src;
  const ast = ts.createSourceFile("unit.ts", src, ts.ScriptTarget.Latest, true);
  const fragments = ast.statements.map((n) => n.getText(ast));
  const chosen = fragments
    .map((f, i) => ({ f, i }))
    .filter(({ f }) => f.includes(symbol))
    .sort((a, b) => Number(b.f.startsWith("export")) - Number(a.f.startsWith("export")));
  const pieces = new Map<number, string>();
  for (const { f, i } of chosen) {
    if (cap <= 0) break;
    pieces.set(i, f.slice(0, cap));
    cap -= f.length;
  }
  for (const [i, f] of fragments.entries())
    if (!pieces.has(i) && f.length <= cap) {
      pieces.set(i, f);
      cap -= f.length;
    }
  return [...pieces.entries()]
    .sort(([a], [b]) => a - b)
    .map(([, f]) => f)
    .join("\n");
}
// Acceptance receives the raw brief, selected coordinates and primary code.
// It never receives the planner's interpretation, a draft or previous answers.
export function acceptanceContext(repo: string, analysis: ProductAnalysis) {
  return analysis.entries.map((e) => {
    const [dir, file] = e.service.split("/");
    const source = checkout(repo, "services/" + e.service + ".ts");
    const test = checkout(repo, "services/" + dir + "/__tests__/" + file + ".test.ts");
    return {
      symbol: e.symbol,
      service: e.service,
      source: excerpt(source, e.symbol, 12500),
      tests: excerpt(test, e.symbol, 4500),
      partial: source.length > 12500 || test.length > 4500,
    };
  });
}

type Example = ProductAcceptance["cases"][number]["changes"][number];
function addressPaths(value: unknown, path: (number | string)[] = []): (number | string)[][] {
  if (!value || typeof value !== "object") return [];
  return Object.entries(value).flatMap(([k, v]) => {
    const next = [...path, Array.isArray(value) ? Number(k) : k];
    return /(?:url|uri|href)$/i.test(k) && typeof v === "string" && !v.trim() ? [next] : addressPaths(v, next);
  });
}
function replaceAddress(value: unknown, path: (number | string)[], replacement: string): unknown {
  if (!path.length) return replacement;
  const [k, ...rest] = path;
  if (Array.isArray(value)) return value.map((v, i) => (i === k ? replaceAddress(v, rest, replacement) : v));
  const row = value as Record<string, unknown>;
  return { ...row, [k!]: replaceAddress(row[k!], rest, replacement) };
}
const validAddress =
  /(?:地址|链接|网址|URL|URI).{0,10}(?:有效|合法|可用)|(?:有效|合法|可用).{0,10}(?:地址|链接|网址|URL|URI)|valid (?:url|link)/i;
export function productEdges(request: ProductRequest, plan: ProductAnalysis, acceptance: ProductAcceptance) {
  const output: { unit: number; example: Example; unchanged?: true }[] = [];
  if (requiresStableInput(request.prdMarkdown)) {
    for (const [unit, group] of acceptance.cases.entries()) {
      const affected = plan.rules.some((r) => requiresStableInput(r.quote) && r.units.some((n) => n === unit));
      if (!affected) continue;
      const examples = [...group.changes, ...group.preserves].filter((e) =>
        e.args.some((v) => v !== null && typeof v === "object"),
      );
      if (!examples.some((e) => e.args.some((v) => v !== null && typeof v === "object" && Object.keys(v).length)))
        throw Error("missing-object-input");
      for (const example of examples) output.push({ unit, example, unchanged: true });
    }
    if (!output.length) throw Error("missing-input-rule");
  }
  if (!validAddress.test(request.prdMarkdown)) return output;
  const beforeAddress = output.length;
  for (const [unit, group] of acceptance.cases.entries()) {
    const affected = plan.rules.some((rule) => rule.units.some((n) => n === unit) && validAddress.test(rule.quote));
    const pool = [...group.changes, ...group.preserves];
    const anchor = pool.find((e) => addressPaths(e.args).length === 1);
    if (!anchor) {
      if (affected) throw Error("missing-empty-address-control");
      continue;
    }
    const path = addressPaths(anchor.args)[0]!;
    for (const invalid of ["https://", "https://?v=1"]) {
      const args = replaceAddress(anchor.args, path, invalid) as unknown[];
      const prior = pool.find(
        (e) =>
          JSON.stringify(e.args) === JSON.stringify(args) && JSON.stringify(e.path) === JSON.stringify(anchor.path),
      );
      if (prior && JSON.stringify(prior.expected) !== JSON.stringify(anchor.expected))
        throw Error("conflicting-address-oracle");
      output.push({ unit, example: { ...anchor, args } });
    }
  }
  if (output.length === beforeAddress) throw Error("missing-address-control");
  return output;
}

export function inputCheck(label: string, binding: string, args: unknown[]) {
  if (!/^[A-Za-z_$][\w$]*$/.test(binding)) throw Error("binding");
  const data = JSON.stringify(JSON.stringify(args));
  // Pass the function by value before creating locals, including for a
  // service that happens to be named "input" or "call".
  return (
    "it(" +
    JSON.stringify(label) +
    ",async()=>{await (async(call)=>{const input=JSON.parse(" +
    data +
    ");const prior=JSON.parse(" +
    data +
    ");await call(...input);expect(input).toStrictEqual(prior);})(" +
    binding +
    ");});"
  );
}
export type EdgeSet = ReturnType<typeof productEdges>;
export function checkProductEdges(
  repo: string,
  hidden: string[],
  plan: ProductAnalysis,
  edges: EdgeSet,
  sources: string[],
) {
  if (!edges.length) return { status: "not-applicable" as const, count: 0, modes: [] };
  if (sources.length !== 2) throw Error("missing-pair");
  const anchors = productScope(repo, plan);
  const suites = plan.entries.map((e) => {
    const [d, n] = e.service.split("/");
    return "services/" + d + "/__tests__/" + n + ".test.ts";
  });
  const [main, other] = plan.entries.map((e) => "services/" + e.service + ".ts");
  const tests = new Map<string, string>();
  const names = edges.map(({ unit, example: e, unchanged }, i) => {
    const label = (unchanged ? "prerelease input " : "prerelease address ") + i;
    const projection = e.path.map((k) => "?.[" + JSON.stringify(k) + "]").join("");
    const statement = unchanged
      ? inputCheck(label, anchors[unit]!.binding, e.args)
      : "it(" +
        JSON.stringify(label) +
        ",async()=>{const v=await " +
        anchors[unit]!.binding +
        "(" +
        e.args.map((a) => JSON.stringify(a)).join(",") +
        ");expect(JSON.stringify(v" +
        projection +
        "??null)).toEqual(" +
        JSON.stringify(JSON.stringify(e.expected)) +
        ");});";
    const suite = suites[unit]!;
    tests.set(suite, (tests.get(suite) ?? "") + "\n" + statement);
    return label;
  });
  const modes = [false, true].map((target) => {
    const ctx = replayJest(repo, hidden, "jest-read-v7", target)(main!, suites, tests, [other!]);
    const result = ctx.run(sources[0]!, new Map([[other!, sources[1]!]]));
    const rows = result.rows.filter((r) => names.includes(r.method));
    if (
      result.status !== "complete" ||
      ctx.fixture !== result.fixture ||
      result.implementation !== sha256(sources[0]!) ||
      rows.length !== names.length ||
      names.some((n, i) => !rows.some((r) => r.method === n && r.suite === suites[edges[i]!.unit] && !r.sample)) ||
      result.rows.some((r) => r.kind !== "pass" && (!names.includes(r.method) || r.kind !== "assertion"))
    )
      throw Error("unverified-edge");
    return {
      target: target ? "rn" : "node",
      fixture: ctx.fixture,
      failures: rows
        .filter((r) => r.kind !== "pass")
        .map((r) => r.method)
        .sort(),
    };
  });
  return {
    status: modes.every((m) => m.failures.length === 0) ? ("pass" as const) : ("blocked" as const),
    count: names.length,
    modes,
  };
}
