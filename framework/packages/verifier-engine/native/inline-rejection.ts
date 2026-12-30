import ts from "typescript";
import { registered } from "./call-count.js";
import { relativeImport, type Origin } from "./async-origin.js";

// A static match only proposes a control run. The verifier must also observe
// a different, per-site input message at this very same assertion.
export type RejectionSite = {
  path: string;
  method: string;
  start: number;
  end: number;
  received: string;
  expected: string;
};
function nodes(root: ts.Node) {
  const all: ts.Node[] = [];
  function walk(n: ts.Node) {
    all.push(n);
    ts.forEachChild(n, walk);
  }
  walk(root);
  return all;
}
function at(file: ts.SourceFile, n: ts.Node, line: string, col: string) {
  const p = file.getLineAndCharacterOfPosition(n.getStart(file));
  return p.line + 1 === Number(line) && p.character + 1 === Number(col);
}
function declaration(n: ts.Statement) {
  if (
    !ts.isVariableStatement(n) ||
    !(n.declarationList.flags & ts.NodeFlags.Const) ||
    n.declarationList.declarations.length !== 1
  )
    return;
  const d = n.declarationList.declarations[0]!;
  if (ts.isIdentifier(d.name) && d.initializer) return { name: d.name.text, value: d.initializer };
}
function joined(body: ts.Block, call: ts.CallExpression, file: ts.SourceFile) {
  const hold = body.statements.map(declaration).find((x) => x?.value === call);
  for (const stmt of body.statements) {
    if (!ts.isExpressionStatement(stmt) || !ts.isAwaitExpression(stmt.expression)) continue;
    const awaited = stmt.expression.expression;
    if (awaited === call) return true;
    if (
      !ts.isCallExpression(awaited) ||
      awaited.expression.getText(file) !== "Promise.all" ||
      awaited.arguments.length !== 1
    )
      continue;
    const args = awaited.arguments[0]!;
    if (!ts.isArrayLiteralExpression(args) || args.elements.some(ts.isSpreadElement)) continue;
    if (args.elements.includes(call)) return true;
    if (
      hold &&
      call.end <= stmt.getStart(file) &&
      args.elements.some((x) => ts.isIdentifier(x) && x.text === hold.name)
    )
      return true;
  }
  return false;
}
function unbound(list: ts.Node[], name: string) {
  return !list.some(
    (n) =>
      ts.isIdentifier(n) &&
      n.text === name &&
      (ts.isVariableDeclaration(n.parent) ||
        ts.isBindingElement(n.parent) ||
        ts.isParameter(n.parent) ||
        ts.isFunctionDeclaration(n.parent) ||
        ts.isClassDeclaration(n.parent))
  );
}

export function inlineRejection(
  origin: Origin,
  title: unknown,
  frame: string,
  stack: string,
  received: string,
  expected: string
): RejectionSite | undefined {
  if (typeof title !== "string" || !received || !expected || received.includes(expected)) return;
  const loc = /^    at Object\.toThrow \((.+):(\d+):(\d+)\)$/.exec(frame);
  const input =
    /^[^\n]*(?:\n(?![ \t]+at )[^\n]*)*\n      at (Object\.<anonymous> \()?RN\/(services\/[\w/-]+\.test\.ts):(\d+):(\d+)\)?(?:\n|$)/.exec(
      stack
    );
  if (!loc || loc[1] !== origin.testPath || !input || !origin.testPath.endsWith("/RN/" + input[2])) return;
  const suite = input[2]!,
    file = ts.createSourceFile(suite, origin.testSource, ts.ScriptTarget.Latest, true);
  const path = suite.replace("/__tests__/", "/").replace(".test.ts", ".ts");
  const implementation = origin.load(path);
  if (!implementation) return;
  const prod = ts.createSourceFile(path, implementation, ts.ScriptTarget.Latest, true);
  for (const s of file.statements) {
    if (
      !ts.isExpressionStatement(s) ||
      !ts.isCallExpression(s.expression) ||
      s.expression.expression.getText(file) !== "it"
    )
      continue;
    const [name, fn] = s.expression.arguments;
    if (
      !name ||
      !ts.isStringLiteral(name) ||
      name.text !== title ||
      !fn ||
      !ts.isArrowFunction(fn) ||
      fn.parameters.length ||
      !ts.isBlock(fn.body) ||
      !fn.modifiers?.some((m) => m.kind === ts.SyntaxKind.AsyncKeyword)
    )
      continue;
    const block = fn.body,
      all = nodes(block);
    if (!["Promise", "Error", "expect", "jest"].every((id) => unbound(all, id))) return;
    const assertion = all
      .filter(ts.isCallExpression)
      .find(
        (n) =>
          ts.isPropertyAccessExpression(n.expression) &&
          n.expression.name.text === "toThrow" &&
          at(file, n.expression.name, loc[2]!, loc[3]!)
      );
    if (!assertion || !joined(block, assertion, file) || assertion.arguments.length !== 1) return;
    const arg = assertion.arguments[0]!,
      chain = assertion.expression;
    if (
      !ts.isStringLiteral(arg) ||
      arg.text !== expected ||
      !ts.isPropertyAccessExpression(chain) ||
      !ts.isPropertyAccessExpression(chain.expression) ||
      chain.expression.name.text !== "rejects"
    )
      return;
    const ex = chain.expression.expression;
    if (!ts.isCallExpression(ex) || ex.expression.getText(file) !== "expect" || ex.arguments.length !== 1) return;
    const given = ex.arguments[0]!;
    const request = ts.isIdentifier(given)
      ? block.statements.map(declaration).find((d) => d?.name === given.text && d.value.end < given.pos)?.value
      : given;
    if (!request || !ts.isCallExpression(request) || !ts.isIdentifier(request.expression)) return;
    const service = request.expression.text;
    if (!unbound(all, service) || relativeImport(file, service, suite) !== path) return;
    const fun = prod.statements
      .filter(ts.isFunctionDeclaration)
      .find((f) => f.name?.text === service && f.modifiers?.some((m) => m.kind === ts.SyntaxKind.ExportKeyword));
    if (!fun?.body) return;
    const error = all.filter(ts.isNewExpression).find((n) => at(file, n, input[3]!, input[4]!));
    if (!error || error.expression.getText(file) !== "Error" || error.arguments?.length !== 1) return;
    const text = error.arguments[0]!;
    if (!ts.isStringLiteral(text) || text.text !== received) return;
    const setter = error.parent;
    if (
      !ts.isCallExpression(setter) ||
      setter.arguments.length !== 1 ||
      !ts.isPropertyAccessExpression(setter.expression)
    )
      return;
    if (input[1]) {
      // Match a registered dependency of the actual service, not just another
      // mock in this file or another request in the same Promise.all.
      const mock = setter.expression.expression;
      if (
        setter.expression.name.text !== "mockRejectedValueOnce" ||
        !ts.isCallExpression(mock) ||
        mock.expression.getText(file) !== "jest.mocked" ||
        mock.arguments.length !== 1 ||
        !ts.isIdentifier(mock.arguments[0]!) ||
        setter.end > request.pos
      )
        return;
      const id = mock.arguments[0]!.text,
        dep = relativeImport(file, id, suite);
      if (
        !dep ||
        !unbound(all, id) ||
        !registered(nodes(file), id) ||
        relativeImport(prod, id, path) !== dep ||
        !nodes(fun.body).some(
          (n) => ts.isCallExpression(n) && ts.isIdentifier(n.expression) && n.expression.text === id
        )
      )
        return;
      let outer: ts.Node = setter;
      while (
        ts.isPropertyAccessExpression(outer.parent) &&
        ts.isCallExpression(outer.parent.parent) &&
        ["mockReturnValueOnce", "mockResolvedValue", "mockResolvedValueOnce"].includes(outer.parent.name.text)
      )
        outer = outer.parent.parent;
      if (!ts.isExpressionStatement(outer.parent) || outer.parent.parent !== block) return;
    } else {
      const loader = setter.parent;
      if (
        setter.expression.getText(file) !== "Promise.reject" ||
        !ts.isArrowFunction(loader) ||
        loader.parameters.length ||
        loader.body !== setter
      )
        return;
      const parameter = fun.parameters[request.arguments.indexOf(loader)]?.name;
      if (!parameter || !ts.isIdentifier(parameter)) return;
      const source = /\n      at (\w+) \(RN\/(services\/[\w/-]+\.ts):(\d+):(\d+)\)/.exec(stack);
      if (
        !source ||
        source[1] !== parameter.text ||
        source[2] !== path ||
        !nodes(fun.body).some(
          (n) =>
            ts.isCallExpression(n) &&
            n.expression.getText(prod) === parameter.text &&
            at(prod, n, source[3]!, source[4]!)
        )
      )
        return;
    }
    return { path: origin.testPath, method: title, start: text.getStart(file), end: text.end, received, expected };
  }
}
