import ts from "typescript";
import { testGenerationContract } from "@client-agent-os/core-types";
import { directMockReader, registered } from "./call-count.js";

// Match an inert expected value. Never evaluate expressions or project into
// the received object. Bound both recursion and the entire comparison.
function literalArguments(expected: ts.Expression) {
  const { maxDepth, maxNodes } = testGenerationContract.comparison;
  let remaining: number = maxNodes;
  function value(n: ts.Expression, depth: number): boolean {
    if (--remaining < 0) return false;
    if (ts.isStringLiteral(n) || ts.isNumericLiteral(n) ||
        n.kind === ts.SyntaxKind.TrueKeyword || n.kind === ts.SyntaxKind.FalseKeyword ||
        n.kind === ts.SyntaxKind.NullKeyword || (ts.isIdentifier(n) && n.text === "undefined")) return true;
    if (depth >= maxDepth || !ts.isObjectLiteralExpression(n)) return false;
    const keys = new Set<string>();
    return n.properties.length > 0 && n.properties.every(prop => {
      if (!ts.isPropertyAssignment(prop) || !(ts.isIdentifier(prop.name) || ts.isStringLiteral(prop.name))) return false;
      const key = prop.name.text;
      if (keys.has(key) || ["__proto__", "constructor", "prototype"].includes(key)) return false;
      keys.add(key);
      return value(prop.initializer, depth + 1);
    });
  }
  return ts.isArrayLiteralExpression(expected) && expected.elements.every(e => value(e, 0));
}

// Allow only a read of the first argument. No escape of tuples, mapper
// side effects, other matchers, chained assertions or computed properties.
export function firstArguments(call: ts.CallExpression, fixture: ts.Node[], nodes: ts.Node[], strict = false, structural = false) {
  const subject = call.arguments[0];
  if (
    !subject ||
    !ts.isIdentifier(subject) ||
    !(structural ? directMockReader(call) : call.expression.getText() === "jest.mocked") ||
    call.questionDotToken ||
    (strict && (call.arguments.length !== 1 || call.typeArguments?.length)) ||
    !registered(fixture, subject.text, true, true, strict, strict)
  )
    return false;
  let node: ts.Node = call;
  for (const key of ["mock", "calls", "map"]) {
    const next: ts.Node = node.parent;
    if (
      !ts.isPropertyAccessExpression(next) ||
      next.expression !== node ||
      next.name.text !== key ||
      next.questionDotToken
    )
      return false;
    node = next;
  }
  const map = node.parent;
  if (!ts.isCallExpression(map) || map.expression !== node || map.questionDotToken || map.arguments.length !== 1)
    return false;
  const arrow = map.arguments[0]!;
  if (
    !ts.isArrowFunction(arrow) ||
    arrow.modifiers?.length ||
    arrow.parameters.length !== 1 ||
    !ts.isIdentifier(arrow.body)
  )
    return false;
  const param = arrow.parameters[0]!;
  if (
    param.initializer ||
    param.dotDotDotToken ||
    !ts.isArrayBindingPattern(param.name) ||
    param.name.elements.length !== 1
  )
    return false;
  const first = param.name.elements[0]!;
  if (
    !ts.isBindingElement(first) ||
    first.initializer ||
    first.dotDotDotToken ||
    !ts.isIdentifier(first.name) ||
    first.name.text !== arrow.body.text
  )
    return false;
  const expect = map.parent;
  if (
    !ts.isCallExpression(expect) ||
    expect.arguments.length !== 1 ||
    expect.arguments[0] !== map ||
    expect.questionDotToken ||
    !ts.isIdentifier(expect.expression) ||
    expect.expression.text !== "expect"
  )
    return false;
  const member = expect.parent;
  if (!ts.isPropertyAccessExpression(member) || member.questionDotToken || member.name.text !== "toEqual") return false;
  const assertion = member.parent;
  if (
    !ts.isCallExpression(assertion) ||
    assertion.questionDotToken ||
    assertion.expression !== member ||
    assertion.arguments.length !== 1 ||
    !ts.isExpressionStatement(assertion.parent)
  )
    return false;
  const expected = assertion.arguments[0]!;
  if (strict ? !literalArguments(expected) :
    !ts.isArrayLiteralExpression(expected) ||
    !expected.elements.every(
      (e) =>
        ts.isStringLiteral(e) ||
        ts.isNumericLiteral(e) ||
        (ts.isPropertyAccessExpression(e) && ts.isIdentifier(e.expression) && !e.questionDotToken)
    )
  )
    return false;
  const block = assertion.parent.parent;
  if (!ts.isBlock(block) || !(ts.isArrowFunction(block.parent) || ts.isFunctionExpression(block.parent))) return false;
  const fn = block.parent,
    test = fn.parent;
  if (
    fn.parameters.length ||
    !ts.isCallExpression(test) ||
    test.arguments[1] !== fn ||
    !["it", "test"].includes(test.expression.getText()) ||
    !ts.isExpressionStatement(test.parent) ||
    !ts.isSourceFile(test.parent.parent)
  )
    return false;
  const observedBy = (fn: ts.LeftHandSideExpression) =>
    (ts.isIdentifier(fn) && fn.text === "expect") ||
    (ts.isPropertyAccessExpression(fn) &&
      !fn.questionDotToken &&
      ts.isIdentifier(fn.expression) &&
      fn.expression.text === "jest" &&
      fn.name.text === "mocked");
  return nodes.every(
    (n) =>
      !ts.isIdentifier(n) ||
      n.pos < block.pos ||
      n.end > block.end ||
      n.text !== subject.text ||
      (strict && ts.isTypeQueryNode(n.parent) && n.parent.exprName === n) ||
      (ts.isCallExpression(n.parent) && n.parent.arguments[0] === n && observedBy(n.parent.expression))
  );
}
