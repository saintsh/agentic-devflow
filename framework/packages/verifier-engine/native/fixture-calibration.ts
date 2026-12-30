import ts from "typescript";
import { registered } from "./call-count.js";

// A missing response may only come from an existing top-level fixture case.
// Never invent a new endpoint, throw, or turn the assertion into its own oracle.
function bodyOf(stmt: ts.Statement, title?: string) {
  if (!ts.isExpressionStatement(stmt) || !ts.isCallExpression(stmt.expression)) return;
  const call = stmt.expression,
    [label, fn] = call.arguments;
  if (
    !["it", "test"].includes(call.expression.getText()) ||
    call.arguments.length !== 2 ||
    !label ||
    !ts.isStringLiteral(label) ||
    (title !== undefined && title !== label.text) ||
    !fn ||
    !ts.isArrowFunction(fn) ||
    fn.parameters.length ||
    !ts.isBlock(fn.body)
  )
    return;
  return fn.body;
}

function plain(node: ts.Expression, helpers: Set<string>, params = new Set<string>()): boolean {
  if (ts.isParenthesizedExpression(node) || ts.isAsExpression(node)) return plain(node.expression, helpers, params);
  if (ts.isIdentifier(node)) return params.has(node.text);
  if (
    ts.isStringLiteral(node) ||
    ts.isNumericLiteral(node) ||
    [ts.SyntaxKind.TrueKeyword, ts.SyntaxKind.FalseKeyword, ts.SyntaxKind.NullKeyword].includes(node.kind)
  )
    return true;
  if (ts.isArrayLiteralExpression(node)) return node.elements.every((e) => plain(e, helpers, params));
  if (ts.isObjectLiteralExpression(node))
    return node.properties.every((p) => {
      if (!p.name || !ts.isIdentifier(p.name) || p.name.text === "__proto__") return false;
      if (ts.isShorthandPropertyAssignment(p)) return !p.objectAssignmentInitializer && params.has(p.name.text);
      return (
        ts.isPropertyAssignment(p) &&
        plain(p.initializer, helpers, params) &&
        (p.name.text !== "hasMore" || p.initializer.kind === ts.SyntaxKind.FalseKeyword)
      );
    });
  return (
    ts.isCallExpression(node) &&
    ts.isIdentifier(node.expression) &&
    helpers.has(node.expression.text) &&
    !node.questionDotToken &&
    node.arguments.every((a) => plain(a, new Set()))
  );
}

function response(tree: ts.SourceFile, id: string) {
  const helpers = new Set<string>(),
    matches = new Set<string>();
  for (const stmt of tree.statements) {
    if (ts.isVariableStatement(stmt) && stmt.declarationList.flags & ts.NodeFlags.Const) {
      for (const d of stmt.declarationList.declarations) {
        const fn = d.initializer;
        if (
          !ts.isIdentifier(d.name) ||
          !fn ||
          !ts.isArrowFunction(fn) ||
          ts.isBlock(fn.body) ||
          fn.modifiers?.length ||
          !fn.parameters.every((p) => ts.isIdentifier(p.name) && !p.initializer && !p.dotDotDotToken)
        )
          continue;
        if (plain(fn.body, new Set(), new Set(fn.parameters.map((p) => p.name.getText())))) helpers.add(d.name.text);
      }
    }
    for (const row of bodyOf(stmt)?.statements ?? []) {
      if (!ts.isExpressionStatement(row) || !ts.isCallExpression(row.expression)) continue;
      const call = row.expression,
        arg = call.arguments[0];
      if (
        call.expression.getText() !== "jest.mocked(" + id + ").mockResolvedValueOnce" ||
        call.questionDotToken ||
        call.arguments.length !== 1 ||
        !arg ||
        !ts.isObjectLiteralExpression(arg) ||
        !plain(arg, helpers)
      )
        continue;
      matches.add(call.getText() + ";");
    }
  }
  if (matches.size === 1) return [...matches][0];
}

function subject(body: ts.Block) {
  const ids = body.statements.flatMap((stmt) => {
    if (!ts.isExpressionStatement(stmt)) return [];
    const m = /^expect\(([a-zA-Z_$][\w$]*)\)\.(?:not\.toHaveBeenCalled\(\)|toHaveBeenCalledTimes\(0\))$/.exec(stmt.expression.getText());
    return m ? [m[1]!] : [];
  });
  if (ids.length === 1) return ids[0];
}

// The only extra Jest permission is cleanup of that exact, initially empty mock
// in a finally block. Even a passing candidate can leave a once-response queued.
export function calibrationCleanup(call: ts.CallExpression, fixture: ts.Node[]) {
  const id = call.arguments[0],
    block = call.parent.parent.parent.parent;
  if (
    !id ||
    !ts.isIdentifier(id) ||
    !registered(fixture, id.text, true) ||
    !ts.isBlock(block) ||
    !ts.isTryStatement(block.parent)
  )
    return false;
  const owner = block.parent,
    body = owner.parent,
    tree = fixture[0]?.getSourceFile();
  return (
    !!tree &&
    owner.finallyBlock === block &&
    !owner.catchClause &&
    block.statements.length === 1 &&
    block.statements[0]?.getText() === "jest.mocked(" + id.text + ").mockReset();" &&
    ts.isBlock(body) &&
    body.statements.length === 2 &&
    ts.isArrowFunction(body.parent) &&
    ts.isCallExpression(body.parent.parent) &&
    ts.isExpressionStatement(body.parent.parent.parent) &&
    ts.isSourceFile(body.parent.parent.parent.parent) &&
    bodyOf(body.parent.parent.parent) === body &&
    subject(owner.tryBlock) === id.text &&
    body.statements[0]!.getText() === response(tree, id.text)
  );
}

export function supplement(suite: string, original: string, tests: string, method: string) {
  const parse = (s: string) => ts.createSourceFile(suite, s, ts.ScriptTarget.Latest, true);
  const fixture = parse(original),
    added = parse(tests),
    nodes: ts.Node[] = [];
  function visit(n: ts.Node) {
    nodes.push(n);
    ts.forEachChild(n, visit);
  }
  visit(fixture);
  const targets = added.statements.flatMap((s) => bodyOf(s, method) ?? []);
  const block = targets[0];
  if (targets.length !== 1 || !block) return;
  const id = subject(block);
  if (!id || !registered(nodes, id, true)) return;
  const setup = response(fixture, id);
  if (!setup || block.getText().includes("jest.mocked(" + id + ")")) return;
  const a = block.getStart() + 1,
    b = block.end - 1;
  const wrapped =
    "\n  " + setup + "\n  try {" + tests.slice(a, b) + "  } finally {\n    jest.mocked(" + id + ").mockReset();\n  }\n";
  return { id, setup, tests: tests.slice(0, a) + wrapped + tests.slice(b) };
}
