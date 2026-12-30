import type { CallExpression, Node } from "typescript";
import type { ReuseSeries, ReuseTarget } from "@client-agent-os/core-types";
import { parser, select } from "./page-context.js";
import { sha256 } from "./manifest.js";

// Only clone a passing loadMore scenario from the tracked reference. Keep
// the same ordered ID expectation. Never guess between multiple matches.
export function amplifyPageTest(target: ReuseTarget, reference: Buffer, identity: string) {
  const ts = parser(), text = reference.toString();
  const file = ts.createSourceFile(target.reference, text, ts.ScriptTarget.Latest, true);
  const calls = (node: Node, name: string) => select(node, ts.isCallExpression).filter(c =>
    ts.isPropertyAccessExpression(c.expression) && c.expression.name.text === name);
  function match(test: CallExpression) {
    const [title, fn] = test.arguments;
    if (!ts.isIdentifier(test.expression) || !["it", "test"].includes(test.expression.text) ||
        !title || !ts.isStringLiteral(title) || !fn || !ts.isArrowFunction(fn) || !ts.isBlock(fn.body) ||
        !ts.isExpressionStatement(test.parent) || !ts.isBlock(test.parent.parent)) return;
    const describe = test.parent.parent.parent;
    if (!ts.isArrowFunction(describe) || !ts.isCallExpression(describe.parent) ||
        describe.parent.expression.getText() !== "describe") return;
    const load = calls(fn, "loadMore");
    if (load.length !== 1 || !fn.body.statements.some(s => ts.isExpressionStatement(s) &&
        ts.isAwaitExpression(s.expression) && s.pos <= load[0]!.pos && s.end >= load[0]!.end)) return;
    // The next statement(s) can assert metadata but cannot mutate the list.
    const after = fn.body.statements.filter(s => s.getStart() > load[0]!.end);
    const assertion = calls(fn, "toEqual");
    if (assertion.length !== 1) return;
    const check = assertion[0]!, expected = check.arguments[0];
    const index = after.findIndex(s => s === check.parent);
    if (index < 0 || after.slice(0, index).some(s => !s.getText().startsWith("expect(")) ||
        !ts.isPropertyAccessExpression(check.expression) || !expected || !ts.isArrayLiteralExpression(expected) ||
        !expected.elements.every(ts.isStringLiteral)) return;
    const expect = check.expression.expression;
    if (!ts.isCallExpression(expect) || expect.expression.getText() !== "expect" || expect.arguments.length !== 1) return;
    const observed = expect.arguments[0]!;
    if (!ts.isCallExpression(observed) || !ts.isPropertyAccessExpression(observed.expression) ||
        observed.expression.name.text !== "map") return;
    const project = observed.arguments[0];
    if (!project || !ts.isArrowFunction(project) || !ts.isPropertyAccessExpression(project.body) ||
        project.body.name.text !== identity || project.body.expression.getText() !== project.parameters[0]?.name.getText()) return;
    const pages = calls(fn, "mockResolvedValueOnce").filter(c => c.end < load[0]!.getStart()).sort((a, b) => b.end - a.end);
    const page = pages[0]?.arguments[0];
    if (!page || !ts.isObjectLiteralExpression(page)) return;
    const items = page.properties.find(p => p.name?.getText() === "items");
    if (!items || !ts.isPropertyAssignment(items) || !ts.isArrayLiteralExpression(items.initializer)) return;
    const last = items.initializer.elements.at(-1);
    if (!last || !ts.isCallExpression(last) || !ts.isIdentifier(last.expression) ||
        last.arguments.length !== 1 || !ts.isStringLiteral(last.arguments[0]!)) return;
    if (last.end >= check.getStart()) return;
    const id = last.arguments[0].text;
    const tail = expected.elements.at(-1);
    if (!tail || !ts.isStringLiteral(tail) || tail.text !== id || select(items.initializer, ts.isStringLiteral).filter(s => s.text === id).length !== 1)
      return;
    // Compare ordered string IDs via a single boolean so the M2.4 replay
    // checker can distinguish the exact negative assertion from other failures.
    const marker = "m26-duplicate-page-id";
    const clone = text.slice(test.getStart(), title.getStart()) + JSON.stringify(marker) +
      text.slice(title.end, last.end) + ", " + last.getText() + text.slice(last.end, check.getStart()) +
      "expect(JSON.stringify(" + observed.getText() + ") === JSON.stringify(" + expected.getText() + ")).toBe(true)" +
      text.slice(check.end, test.end);
    const anchor = test.parent.end;
    const bytes = Buffer.from(text.slice(0, anchor) + "\n  " + clone + ";\n" + text.slice(anchor));
    return { bytes, title: title.text, marker, line: file.getLineAndCharacterOfPosition(test.getStart()).line + 1 };
  }
  const candidates = select(file, ts.isCallExpression).map(match).filter(c => c !== undefined);
  if (candidates.length === 1) return candidates[0];
}

export function planPageRepair(target: ReuseTarget, reference: Buffer, identity: string,
  existing: ReuseSeries, targetSha256?: string) {
  const original = existing.withinPage;
  if (!targetSha256 || target.policy !== "first" || !original || original.problem ||
      !original.tests.every(t => t.status === "passed")) return;
  const extra = amplifyPageTest(target, reference, identity);
  if (!extra) return;
  const matches = existing.base.tests.filter(t => t.method === extra.title || t.method.endsWith(" " + extra.title));
  if (matches.length !== 1) return;
  const origin = matches[0]!.method;
  const method = origin.slice(0, -extra.title.length) + extra.marker;
  if (existing.base.tests.some(t => t.method === method)) return;
  return { bytes: extra.bytes, stamp: { origin, method, testSha256: sha256(extra.bytes), targetSha256, line: extra.line } };
}
