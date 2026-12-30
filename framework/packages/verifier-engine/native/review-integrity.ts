import { posix } from "node:path";
import ts from "typescript";

const parse = (path: string, text: string) => ts.createSourceFile(path, text, ts.ScriptTarget.Latest, true);
const exported = (node: ts.FunctionDeclaration) => node.modifiers?.some((m) => m.kind === ts.SyntaxKind.ExportKeyword);
function names(node: ts.Statement): string[] {
  if (ts.isFunctionDeclaration(node) && node.body && node.name) return [node.name.text];
  if (ts.isVariableStatement(node))
    return node.declarationList.declarations.flatMap((d) => (ts.isIdentifier(d.name) ? [d.name.text] : []));
  return [];
}
function literal(x: ts.Expression): boolean {
  return (
    ts.isStringLiteral(x) ||
    ts.isNumericLiteral(x) ||
    x.kind === ts.SyntaxKind.TrueKeyword ||
    x.kind === ts.SyntaxKind.FalseKeyword ||
    x.kind === ts.SyntaxKind.NullKeyword
  );
}
function dataMap(x: ts.Expression) {
  if (
    !ts.isNewExpression(x) ||
    !ts.isIdentifier(x.expression) ||
    x.expression.text !== "Map" ||
    x.arguments?.length !== 1
  )
    return false;
  const data = x.arguments[0]!;
  return (
    ts.isArrayLiteralExpression(data) &&
    data.elements.every(
      (row) => ts.isArrayLiteralExpression(row) && row.elements.length === 2 && row.elements.every(literal)
    )
  );
}

// This is for negative controls only. Retain new helpers referenced by the
// remaining consumer, never the replaced business entry or arbitrary setup.
export function restoreConsumer(units: { source: string }[], original: string[], draft: string[], index: number) {
  if (units.length !== 2 || draft.length !== 2 || original.length !== 2 || (index !== 0 && index !== 1))
    throw Error("需要一对已封存的业务入口");
  const other = 1 - index,
    path = units[index]!.source,
    peer = units[other]!.source;
  const old = parse(path, original[index]!),
    now = parse(path, draft[index]!);
  const existing = new Set(old.statements.flatMap(names));
  const imports = new Set<string>();
  for (const stmt of parse(peer, draft[other]!).statements) {
    if (!ts.isImportDeclaration(stmt) || !ts.isStringLiteral(stmt.moduleSpecifier) || stmt.importClause?.isTypeOnly)
      continue;
    const mod = stmt.moduleSpecifier.text;
    if (
      !mod.startsWith(".") ||
      posix.join(posix.dirname(peer), mod).replace(/\.(ts|js)$/, "") !== path.replace(/\.ts$/, "")
    )
      continue;
    const bindings = stmt.importClause?.namedBindings;
    if (bindings && ts.isNamedImports(bindings))
      for (const s of bindings.elements) {
        const name = (s.propertyName ?? s.name).text;
        if (!s.isTypeOnly && !existing.has(name)) imports.add(name);
      }
  }
  function shadowsCollection(file: ts.SourceFile) {
    let shadow = false;
    function visit(n: ts.Node) {
      if (
        ts.isIdentifier(n) &&
        (n.text === "Map" || n.text === "Set") &&
        !(ts.isNewExpression(n.parent) && n.parent.expression === n) &&
        !ts.isTypeReferenceNode(n.parent)
      )
        shadow = true;
      ts.forEachChild(n, visit);
    }
    visit(file);
    return shadow;
  }
  const definitions = new Map<string, ts.Statement>();
  for (const s of now.statements) for (const n of names(s)) if (!existing.has(n)) definitions.set(n, s);
  const keep = new Set<string>();
  let unsupported = false;
  function include(name: string) {
    if (keep.has(name)) return;
    const s = definitions.get(name);
    if (!s) {
      unsupported = true;
      return;
    }
    if (ts.isFunctionDeclaration(s) && s.body) {
      keep.add(name);
      function visit(n: ts.Node) {
        if (ts.isIdentifier(n) && definitions.has(n.text)) include(n.text);
        ts.forEachChild(n, visit);
      }
      visit(s.body);
      return;
    }
    if (
      !ts.isVariableStatement(s) ||
      !(s.declarationList.flags & ts.NodeFlags.Const) ||
      s.declarationList.declarations.length !== 1
    ) {
      unsupported = true;
      return;
    }
    const value = s.declarationList.declarations[0]!.initializer;
    if (!value) {
      unsupported = true;
      return;
    }
    if (literal(value)) {
      keep.add(name);
      return;
    }
    // Only literal map entries and a projection of that exact earlier map are
    // allowed. No factory, getter, spread, computed key or user-defined constructor.
    if (shadowsCollection(old) || shadowsCollection(now)) {
      unsupported = true;
      return;
    }
    if (dataMap(value)) {
      keep.add(name);
      return;
    }
    if (
      ts.isNewExpression(value) &&
      ts.isIdentifier(value.expression) &&
      value.expression.text === "Set" &&
      value.arguments?.length === 1
    ) {
      const arg = value.arguments[0]!;
      if (
        ts.isCallExpression(arg) &&
        !arg.arguments.length &&
        ts.isPropertyAccessExpression(arg.expression) &&
        arg.expression.name.text === "values" &&
        ts.isIdentifier(arg.expression.expression)
      ) {
        const id = arg.expression.expression.text,
          source = definitions.get(id);
        const init = source && ts.isVariableStatement(source) && source.declarationList.declarations[0]?.initializer;
        if (init && dataMap(init) && source!.pos < s.pos) {
          include(id);
          keep.add(name);
          return;
        }
      }
    }
    unsupported = true;
  }
  for (const name of imports) {
    const s = definitions.get(name);
    if (s && ts.isFunctionDeclaration(s) && exported(s)) include(name);
    else unsupported = true;
  }
  const added = now.statements.filter((s) => names(s).some((n) => keep.has(n)));
  const files = [...draft];
  if (!unsupported) files[index] = original[index]! + added.map((s) => "\n" + s.getText(now) + "\n").join("");
  return { files: unsupported ? null : files, retained: unsupported ? [] : added.flatMap(names) };
}

export type ReviewRun = { status: string; results?: { suite: string; passed: number; failed: string[] }[] };
// Callers verify each declared method. Compare failing identities and passing counts across runs. Each isolated run is a
// disjoint slice of the declared program. Runtime failures are unobserved.
export function consistentReview(forward: ReviewRun, reverse: ReviewRun, isolated: ReviewRun[]) {
  const known = (r: ReviewRun) => !!r.results?.length && ["pass", "blocked"].includes(r.status);
  if (!isolated.length || ![forward, reverse, ...isolated].every(known)) return false;
  function summary(runs: ReviewRun[]) {
    const grouped = new Map<string, { passes: number; failures: string[] }>();
    for (const run of runs)
      for (const s of run.results!) {
        const g = grouped.get(s.suite) ?? { passes: 0, failures: [] };
        g.passes += s.passed;
        g.failures.push(...s.failed);
        grouped.set(s.suite, g);
      }
    return JSON.stringify(
      [...grouped].sort(([a], [b]) => a.localeCompare(b)).map(([name, g]) => [name, g.passes, g.failures.sort()])
    );
  }
  return (
    forward.status === reverse.status &&
    summary([forward]) === summary([reverse]) &&
    summary([forward]) === summary(isolated)
  );
}
