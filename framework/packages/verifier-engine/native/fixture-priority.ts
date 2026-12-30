import ts from "typescript";

type Observation = { entry: string; builder: string; field: string; expected: string; method: string };

// Match observations only inside the same test. Never evaluate helper code or
// treat a prior expected value as an answer for a new scenario.
function observations(code: string) {
  const tree = ts.createSourceFile("suite.ts", code, ts.ScriptTarget.Latest, true);
  const found: Observation[] = [];
  function walk(node: ts.Node) {
    if (!ts.isCallExpression(node) || !["it", "test"].includes(node.expression.getText())) {
      ts.forEachChild(node, walk);
      return;
    }
    const [name, fn] = node.arguments;
    if (!name || !ts.isStringLiteralLike(name) || !fn || !ts.isArrowFunction(fn) || !ts.isBlock(fn.body)) return;
    const method = name.text;
    const refs = new Map<string, ts.Expression>();
    for (const stmt of fn.body.statements) {
      if (ts.isVariableStatement(stmt) && stmt.declarationList.flags & ts.NodeFlags.Const) {
        for (const d of stmt.declarationList.declarations)
          if (ts.isIdentifier(d.name) && d.initializer) refs.set(d.name.text, d.initializer);
      }
      if (!ts.isExpressionStatement(stmt) || !ts.isCallExpression(stmt.expression)) continue;
      const call = stmt.expression,
        matcher = call.expression,
        expected = call.arguments[0];
      if (!expected || !ts.isPropertyAccessExpression(matcher) || !["toBe", "toEqual"].includes(matcher.name.text))
        continue;
      const expect = matcher.expression;
      if (!ts.isCallExpression(expect) || expect.expression.getText() !== "expect") continue;
      const actual = expect.arguments[0];
      if (!actual) continue;
      const access = ts.isPropertyAccessExpression(actual) ? actual : undefined;
      let target = access?.expression ?? actual;
      if (ts.isIdentifier(target)) target = refs.get(target.text) ?? target;
      if (!ts.isCallExpression(target) || !ts.isIdentifier(target.expression)) continue;
      const arg = target.arguments[0];
      if (!arg || !ts.isCallExpression(arg) || !ts.isIdentifier(arg.expression)) continue;
      const entry = target.expression.text,
        builder = arg.expression.text;
      function capture(field: string, value: ts.Expression) {
        if (!/^[\w$]{1,120}$/.test(field)) return;
        found.push({ entry, builder, field, expected: value.getText(), method });
      }
      if (access) capture(access.name.text, expected);
      else if (ts.isObjectLiteralExpression(expected))
        for (const p of expected.properties)
          if (ts.isPropertyAssignment(p) && ts.isIdentifier(p.name)) capture(p.name.text, p.initializer);
    }
  }
  walk(tree);
  return found;
}

export function fixturePriorities(original: string, added: string, failed: string[]) {
  if (!failed.length) return [];
  const prior = observations(original);
  const fields = new Set<string>();
  for (const item of observations(added)) {
    if (!failed.includes(item.method)) continue;
    const values = new Set(
      prior
        .filter((p) => p.entry === item.entry && p.builder === item.builder && p.field === item.field)
        .map((p) => p.expected),
    );
    if (values.size && !values.has(item.expected)) fields.add(item.field);
  }
  return [...fields].sort().slice(0, 8);
}
