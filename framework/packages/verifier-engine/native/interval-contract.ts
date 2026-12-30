import ts from "typescript";
import type { NativeFlow } from "@client-agent-os/core-types";
type Rule = NonNullable<NativeFlow["trust"]>["published"];
const pairs = [
  ["startMs", "endMs"],
  ["fromMs", "toMs"],
  ["start", "end"],
  ["from", "to"],
] as const;

// Only a typed shape of a positive/negative observation is recognized.
// Record the surrounding arguments too, so examples varying an unrelated
// field cannot be combined into a new bound.
function observations(body: string, start: string, end: string) {
  const rows: { signature: string; length: number; accepts: boolean }[] = [];
  const parse = ts.createSourceFile("contract.ts", body, ts.ScriptTarget.Latest, true);
  function visit(n: ts.Node) {
    ts.forEachChild(n, visit);
    if (
      !ts.isCallExpression(n) ||
      !ts.isExpressionStatement(n.parent) ||
      n.arguments.length !== 1 ||
      !ts.isPropertyAccessExpression(n.expression) ||
      !["toBe", "toEqual"].includes(n.expression.name.text)
    )
      return;
    const expected = n.arguments[0]!.kind;
    if (expected !== ts.SyntaxKind.TrueKeyword && expected !== ts.SyntaxKind.FalseKeyword) return;
    const expect = n.expression.expression;
    if (!ts.isCallExpression(expect) || expect.expression.getText() !== "expect" || expect.arguments.length !== 1)
      return;
    const outer = expect.arguments[0]!;
    if (
      !ts.isPrefixUnaryExpression(outer) ||
      outer.operator !== ts.SyntaxKind.ExclamationToken ||
      !ts.isPrefixUnaryExpression(outer.operand) ||
      outer.operand.operator !== ts.SyntaxKind.ExclamationToken
    )
      return;
    const call = outer.operand.operand;
    if (!ts.isCallExpression(call) || !ts.isIdentifier(call.expression) || call.questionDotToken) return;
    for (const obj of call.arguments) {
      if (
        !ts.isObjectLiteralExpression(obj) ||
        !obj.properties.every((p) => ts.isPropertyAssignment(p) && ts.isIdentifier(p.name))
      )
        continue;
      const props = obj.properties.filter(ts.isPropertyAssignment);
      if (new Set(props.map((p) => p.name.getText())).size !== props.length) continue;
      const a = props.find((p) => p.name.getText() === start)?.initializer,
        b = props.find((p) => p.name.getText() === end)?.initializer;
      if (
        !a ||
        !b ||
        !ts.isNumericLiteral(a) ||
        !ts.isNumericLiteral(b) ||
        Number(a.text) !== 0 ||
        !Number.isSafeInteger(Number(b.text))
      )
        continue;
      const signature = JSON.stringify([
        call.expression.text,
        call.arguments.map((arg) =>
          arg === obj
            ? props.map((p) => [p.name.getText(), p.initializer === b ? null : p.initializer.getText()])
            : arg.getText()
        ),
      ]);
      rows.push({ signature, length: Number(b.text), accepts: expected === ts.SyntaxKind.TrueKeyword });
    }
  }
  visit(parse);
  return rows;
}

// A point substitution cannot reveal a shifted window in the old fixture.
// Only try an additional, host-owned counterfactual with adjacent evidence
// and a second, more distant rejection. Never infer an accepted patch.
export function intervalBoundary(rule: Rule, probe: string, tests: string, source: string): Rule | undefined {
  if (!rule.after.endsWith(rule.before)) return;
  const guard = /^if\s*\(\s*(\w+)\s*===\s*(\d+)\s*\)\s*return\s+undefined\s*;$/.exec(
    rule.after.slice(0, -rule.before.length)
  );
  const pair = pairs.find(([, end]) => end === guard?.[1]);
  if (!guard || !pair) return;
  const [start, end] = pair,
    limit = Number(guard[2]) - 1;
  if (!Number.isSafeInteger(limit) || limit <= 0) return;
  const focus = observations(probe, start, end);
  if (focus.length !== 1 || focus[0]!.accepts || focus[0]!.length !== limit + 1) return;
  const rows = observations(tests, start, end).filter((r) => r.signature === focus[0]!.signature);
  if (
    !rows.some((r) => r.length === limit && r.accepts) ||
    !rows.some((r) => r.length > limit + 1 && !r.accepts) ||
    rows.some((r) => r.accepts !== r.length <= limit)
  )
    return;
  // Require both names to be bound by the same plain object pattern before
  // the insertion point. Missing evidence leaves the original controls intact.
  const file = ts.createSourceFile("unit.ts", source, ts.ScriptTarget.Latest, true);
  const at = source.indexOf(rule.before);
  let bound = false;
  function find(n: ts.Node) {
    if (
      ts.isObjectBindingPattern(n) &&
      n.end <= at &&
      [start, end].every((key) =>
        n.elements.some((e) => !e.propertyName && !e.dotDotDotToken && ts.isIdentifier(e.name) && e.name.text === key)
      )
    ) {
      const owner = ts.findAncestor(n, ts.isBlock);
      if (owner && at >= owner.getStart() && at < owner.end) bound = true;
    }
    ts.forEachChild(n, find);
  }
  find(file);
  if (bound)
    return { ...rule, after: "if (" + end + " - " + start + " > " + limit + ") return undefined;" + rule.before };
}
