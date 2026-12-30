import ts from "typescript";
import { posix } from "node:path";
import type { ProductAnalysis } from "@client-agent-os/core-types";
import { checkout } from "./reference-jest.js";
import { acceptanceContext } from "./product-inspection.js";

// Give the independent planner the functions that actually define an input or
// transform the output. Only follow one hop into tracked, adjacent pure code.
export function directHelpers(source: string, file: string, read: (p: string) => string, limit = 8500) {
  const tree = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true);
  const calls = new Set<string>();
  function walk(node: ts.Node) {
    if (ts.isCallExpression(node) && ts.isIdentifier(node.expression)) calls.add(node.expression.text);
    ts.forEachChild(node, walk);
  }
  walk(tree);
  const seen = new Set<string>(),
    helpers: { file: string; symbols: string[]; code: string; partial: boolean }[] = [];
  for (const stmt of tree.statements) {
    if (!ts.isImportDeclaration(stmt) || !ts.isStringLiteral(stmt.moduleSpecifier) || stmt.importClause?.isTypeOnly)
      continue;
    const spec = stmt.moduleSpecifier.text;
    if (!spec.startsWith(".") || spec.includes("\\") || !/^\.{1,2}\/[\w./-]+$/.test(spec)) continue;
    const path = posix.normalize(posix.join(posix.dirname(file), spec.replace(/\.ts$/, "") + ".ts"));
    if (
      !/^(services|utils)\/[\w/-]+\.ts$/.test(path) ||
      /secret|credential|auth|token|billing|config\/|network|http|storage|password|payment|(?:^|\/)(?:__|mock|test)/i.test(
        path,
      ) ||
      seen.has(path)
    )
      continue;
    const bindings = stmt.importClause?.namedBindings;
    if (!bindings || !ts.isNamedImports(bindings)) continue;
    const symbols = bindings.elements
      .filter((b) => !b.isTypeOnly && calls.has(b.name.text))
      .map((b) => b.propertyName?.text ?? b.name.text);
    if (!symbols.length) continue;
    let raw: string;
    try {
      raw = read(path);
    } catch {
      continue;
    }
    const parsed = ts.createSourceFile(path, raw, ts.ScriptTarget.Latest, true);
    // Keep whole top-level declarations. Rank directly called exports first.
    const declarations = parsed.statements.map((node) => node.getText(parsed));
    const hit = (s: string) => symbols.some((name) => s.includes(name));
    const chosen = new Set<string>();
    for (const s of [...declarations.filter(hit), ...declarations.filter((x) => !hit(x))]) {
      if (s.length + 1 > limit || chosen.has(s)) continue;
      if (!chosen.size && !hit(s)) continue;
      chosen.add(s);
      limit -= s.length + 1;
    }
    if (!chosen.size) continue;
    helpers.push({
      file: path,
      symbols,
      code: declarations.filter((d) => chosen.has(d)).join("\n"),
      partial: chosen.size !== declarations.length,
    });
    seen.add(path);
    if (helpers.length === 3 || limit < 200) break;
  }
  return helpers;
}
export function groundedContext(repo: string, plan: ProductAnalysis) {
  return acceptanceContext(repo, plan).map((entry) => ({
    ...entry,
    dependencies: directHelpers(entry.source, "services/" + entry.service + ".ts", (p) => checkout(repo, p)),
  }));
}
