import ts from "typescript";
import { registered } from "./call-count.js";

const nodes = (file: ts.Node) => {
  const out: ts.Node[] = [];
  function visit(n: ts.Node) {
    out.push(n);
    ts.forEachChild(n, visit);
  }
  visit(file);
  return out;
};

// Recognize only a direct response configured on an existing mock. There is
// no catch-all conversion from runtime exceptions or from a matching message.
function injection(error: ts.NewExpression, body: ts.Block, fixture: ts.Node[]) {
  if (
    error.expression.getText() !== "Error" ||
    error.arguments?.length !== 1 ||
    !ts.isStringLiteral(error.arguments[0]!) ||
    !error.arguments[0]!.text.trim()
  )
    return;
  let value: ts.Expression = error;
  let getter = false;
  if (ts.isThrowStatement(error.parent)) {
    const block = error.parent.parent;
    if (
      !ts.isBlock(block) ||
      block.statements.length !== 1 ||
      !ts.isGetAccessorDeclaration(block.parent) ||
      !ts.isObjectLiteralExpression(block.parent.parent)
    )
      return;
    value = block.parent.parent;
    getter = true;
  }
  const setter = value.parent;
  if (
    !ts.isCallExpression(setter) ||
    setter.arguments[0] !== value ||
    setter.arguments.length !== 1 ||
    !ts.isExpressionStatement(setter.parent) ||
    setter.parent.parent !== body ||
    !ts.isPropertyAccessExpression(setter.expression)
  )
    return;
  const member = setter.expression;
  const methods = getter ? ["mockReturnValueOnce", "mockReturnValue"] : ["mockRejectedValueOnce", "mockRejectedValue"];
  if (!methods.includes(member.name.text) || member.questionDotToken || setter.questionDotToken) return;
  const mock = member.expression;
  if (!ts.isCallExpression(mock) || mock.expression.getText() !== "jest.mocked" || mock.arguments.length !== 1) return;
  const subject = mock.arguments[0]!;
  if (!ts.isIdentifier(subject) || !registered(fixture, subject.text)) return;
  return subject.text;
}

export function guardInjection(suite: string, original: string, tests: string, method: string) {
  const tree = (value: string) => ts.createSourceFile(suite, value, ts.ScriptTarget.Latest, true);
  const fixture = nodes(tree(original));
  const targets = tree(tests).statements.flatMap((s) => {
    if (
      !ts.isExpressionStatement(s) ||
      !ts.isCallExpression(s.expression) ||
      s.expression.expression.getText() !== "it"
    )
      return [];
    const [name, fn] = s.expression.arguments;
    if (
      !name ||
      !ts.isStringLiteral(name) ||
      name.text !== method ||
      !fn ||
      !ts.isArrowFunction(fn) ||
      fn.parameters.length ||
      !fn.modifiers?.some((m) => m.kind === ts.SyntaxKind.AsyncKeyword) ||
      !ts.isBlock(fn.body)
    )
      return [];
    return [fn.body];
  });
  if (targets.length !== 1) return;
  const body = targets[0]!,
    all = nodes(body);
  if (
    all.some(
      (n) =>
        ts.isTryStatement(n) ||
        ts.isReturnStatement(n) ||
        (ts.isIdentifier(n) && ["injectedFailure", "failureEscaped", "observedFailure"].includes(n.text))
    )
  )
    return;
  const errors = all.filter(ts.isNewExpression).filter((e) => e.expression.getText() === "Error");
  if (errors.length !== 1) return;
  const error = errors[0]!,
    mock = injection(error, body, fixture);
  if (
    !mock ||
    !all.some((n) => ts.isAwaitExpression(n) && n.pos > error.end) ||
    !all.some((n) => ts.isCallExpression(n) && n.expression.getText() === "expect" && n.pos > error.end)
  )
    return;
  const from = body.getStart() + 1,
    to = body.end - 1;
  const preserved = tests.slice(from, error.getStart()) + "injectedFailure" + tests.slice(error.end, to);
  const guarded = [
    "",
    "  const injectedFailure = " + error.getText() + ";",
    "  let failureEscaped = false;",
    "  try {" + preserved + "  } catch (observedFailure) {",
    "    if (observedFailure !== injectedFailure) throw observedFailure;",
    "    failureEscaped = true;",
    "  }",
    "  expect(failureEscaped).toBe(false);",
    "",
  ].join("\n");
  return { mock, tests: tests.slice(0, from) + guarded + tests.slice(to) };
}
