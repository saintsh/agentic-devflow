import ts from "typescript";
import { execFileSync } from "node:child_process";
import type { ProductAnalysis } from "@client-agent-os/core-types";
import { checkout } from "./reference-jest.js";

function exported(d: ts.FunctionDeclaration | ts.VariableStatement) {
  return d.modifiers?.some((m) => m.kind === ts.SyntaxKind.ExportKeyword);
}
// The planner cannot supply source replacements. Both controls are synthesized
// at the declared function's entry from JSON by the host, only on the old code.
export function functionAnchor(code: string, name: string) {
  const tree = ts.createSourceFile("entry.ts", code, ts.ScriptTarget.Latest, true);
  const matches: { before: string; args: string }[] = [];
  const add = (node: ts.FunctionDeclaration | ts.ArrowFunction, args: string) => {
    if (!node.body || !ts.isBlock(node.body) || node.asteriskToken || node.parameters.length === 0) return;
    const before = code.slice(node.getStart(tree), node.body.getStart(tree) + 1);
    if (before.length <= 600 && code.split(before).length === 2) matches.push({ before, args });
  };
  for (const statement of tree.statements) {
    if (ts.isFunctionDeclaration(statement) && exported(statement) && statement.name?.text === name)
      add(statement, "Array.from(arguments)");
    if (ts.isVariableStatement(statement) && exported(statement))
      for (const d of statement.declarationList.declarations) {
        if (
          !ts.isIdentifier(d.name) ||
          d.name.text !== name ||
          !d.initializer ||
          !ts.isArrowFunction(d.initializer)
        )
          continue;
        const params = d.initializer.parameters;
        if (params.every((p) => ts.isIdentifier(p.name) && !p.dotDotDotToken && !p.initializer))
          add(d.initializer, "[" + params.map((p) => p.name.getText()).join(",") + "]");
      }
  }
  if (matches.length !== 1) throw Error("entry-signature");
  return matches[0]!;
}
function serviceFiles(service: string) {
  const [dir, file] = service.split("/");
  return ["services/" + service + ".ts", "services/" + dir + "/__tests__/" + file + ".test.ts"];
}
export function productScope(repo: string, plan: ProductAnalysis) {
  const services = [...plan.entries.map((e) => e.service), plan.regression];
  if (
    new Set(services).size !== 3 ||
    services.some((s) =>
      /auth|billing|purchase|payment|secret|credential|password|permission|privacy|wallet|subscription|tokenstore|accountsession|storage\/|webview|bridge/i.test(
        s,
      ),
    )
  )
    throw Error("restricted-or-duplicate-scope");
  const files = services.flatMap(serviceFiles);
  for (const file of files) checkout(repo, file);
  const dirty = execFileSync(
    "git",
    ["status", "--porcelain", "--untracked-files=all", "--", ...files.map((p) => "apps/reference/RN/" + p)],
    { cwd: repo, encoding: "utf8" },
  );
  if (dirty) throw Error("dirty-scope");
  return plan.entries.map((entry, i) => {
    const file = files[i * 2]!;
    if (
      !/^(screens|components|services|hooks|navigation|contexts)\//.test(entry.caller) ||
      entry.caller === file ||
      /\.(test|spec)\./.test(entry.caller) ||
      !checkout(repo, entry.caller)
        .split(/[^\w$]+/)
        .includes(entry.symbol)
    )
      throw Error("caller-unverified");
    const test = ts.createSourceFile("suite.ts", checkout(repo, files[i * 2 + 1]!), ts.ScriptTarget.Latest, true);
    const binding = test.statements.flatMap((stmt) => {
      if (
        !ts.isImportDeclaration(stmt) ||
        !ts.isStringLiteral(stmt.moduleSpecifier) ||
        stmt.moduleSpecifier.text !== "../" + entry.service.split("/")[1] ||
        stmt.importClause?.isTypeOnly
      )
        return [];
      const imports = stmt.importClause?.namedBindings;
      if (!imports || !ts.isNamedImports(imports)) return [];
      return imports.elements
        .filter((e) => !e.isTypeOnly && (e.propertyName ?? e.name).text === entry.symbol)
        .map((e) => e.name.text);
    });
    if (binding.length !== 1 || !/^[a-zA-Z_$][\w$]*$/.test(binding[0]!)) throw Error("test-import");
    return { ...functionAnchor(checkout(repo, file), entry.symbol), binding: binding[0]! };
  });
}
