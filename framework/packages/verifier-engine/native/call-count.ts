import ts from "typescript";
import { scopedClock } from "./clock-contract.js";
import { flowTestCapabilities } from "@client-agent-os/core-types";

// An existing no-op async fixture has no parameters or reachable body.
function emptyAsync(initializer: ts.CallExpression) {
  const [fn] = initializer.arguments;
  return initializer.arguments.length === 1 && !!fn && ts.isArrowFunction(fn) &&
    fn.modifiers?.length === 1 && fn.modifiers[0]?.kind === ts.SyntaxKind.AsyncKeyword &&
    !fn.parameters.length && ts.isBlock(fn.body) && !fn.body.statements.length;
}

// Resolve a named import only when the original test registers its export as
// a literal jest.fn() in a module factory. Never execute that factory here.
export function registered(fixture: ts.Node[], id: string, empty = false, blockReturn = false, partial = false, allowEmptyAsync = false) {
  for (const stmt of fixture) {
    if (!ts.isImportDeclaration(stmt) || !ts.isStringLiteral(stmt.moduleSpecifier) || stmt.importClause?.isTypeOnly)
      continue;
    const moduleName = stmt.moduleSpecifier.text,
      bindings = stmt.importClause?.namedBindings;
    if (!bindings || !ts.isNamedImports(bindings)) continue;
    const imported = bindings.elements.find((e) => !e.isTypeOnly && e.name.text === id);
    if (!imported) continue;
    const key = (imported.propertyName ?? imported.name).text;
    if (partial) {
      const registrations = fixture.filter((n) =>
        ts.isCallExpression(n) && n.expression.getText() === "jest.mock" &&
        !!n.arguments[0] && ts.isStringLiteral(n.arguments[0]) && n.arguments[0].text === moduleName);
      if (registrations.length !== 1) return false;
    }
    return fixture.some((n) => {
      if (
        !ts.isCallExpression(n) ||
        n.expression.getText() !== "jest.mock" ||
        !ts.isExpressionStatement(n.parent) ||
        !ts.isSourceFile(n.parent.parent)
      )
        return false;
      const [path, factory] = n.arguments;
      if (!path || !ts.isStringLiteral(path) || path.text !== moduleName || !factory || !ts.isArrowFunction(factory))
        return false;
      if (allowEmptyAsync && (factory.parameters.length || factory.modifiers?.length ||
          n.arguments.length !== 2 || n.questionDotToken)) return false;
      let body: ts.ConciseBody = ts.isParenthesizedExpression(factory.body) ? factory.body.expression : factory.body;
      if (blockReturn && ts.isBlock(body)) {
        // Read the syntax only. No branches, factory parameters, alternate
        // returns, or local bindings shadowing the Jest global.
        const last = body.statements.at(-1);
        if (
          factory.parameters.length ||
          factory.modifiers?.length ||
          !last ||
          !ts.isReturnStatement(last) ||
          !last.expression ||
          !ts.isObjectLiteralExpression(last.expression) ||
          !body.statements.slice(0, -1).every((s) => ts.isClassDeclaration(s) && s.name && s.name.text !== "jest")
        )
          return false;
        body = last.expression;
      }
      // A partial mock is countable only if its first and only spread reads
      // the same module and later literal keys explicitly override the export.
      // Never infer that an export inherited through a spread is a mock.
      if (partial && ts.isObjectLiteralExpression(body) && body.properties.some(ts.isSpreadAssignment)) {
        const [first, ...rest] = body.properties;
        if (!first || !ts.isSpreadAssignment(first) || factory.parameters.length || factory.modifiers?.length ||
            n.arguments.length !== 2 || !ts.isCallExpression(first.expression)) return false;
        const actual = first.expression, source = actual.arguments[0];
        if (actual.expression.getText() !== "jest.requireActual" || actual.questionDotToken ||
            actual.arguments.length !== 1 || !source || !ts.isStringLiteral(source) || source.text !== moduleName ||
            !rest.every((p): p is ts.PropertyAssignment => ts.isPropertyAssignment(p) && ts.isIdentifier(p.name))) return false;
        const keys = rest.map((p) => p.name.getText());
        const override = rest.find((p) => p.name.getText() === key)?.initializer;
        return new Set(keys).size === keys.length && !keys.includes("__proto__") &&
          !!override && ts.isCallExpression(override) && !override.questionDotToken &&
          override.expression.getText() === "jest.fn" && !override.arguments.length;
      }
      if (blockReturn && ts.isObjectLiteralExpression(body)) {
        const keys = body.properties.map((p) =>
          ts.isPropertyAssignment(p) && ts.isIdentifier(p.name) ? p.name.text : null
        );
        if ((allowEmptyAsync && keys.includes("__proto__")) || keys.includes(null) || new Set(keys).size !== keys.length) return false;
      }
      return (
        ts.isObjectLiteralExpression(body) &&
        body.properties.every((p) => ts.isPropertyAssignment(p)) &&
        body.properties.some(
          (p) =>
            ts.isPropertyAssignment(p) &&
            ts.isIdentifier(p.name) &&
            p.name.text === key &&
            ts.isCallExpression(p.initializer) &&
            p.initializer.expression.getText() === "jest.fn" &&
            (!allowEmptyAsync || !p.initializer.questionDotToken) &&
            (!empty || !p.initializer.arguments.length || (allowEmptyAsync && emptyAsync(p.initializer)))
        )
      );
    });
  }
  return false;
}

// Only an unconditional try/finally used for cleanup. No catch, aliasing,
// extra control flow, callback or suppressed failure in the cleanup path.
function cleanupScope(statement:ts.Statement, block:ts.Block) {
  const inner=statement.parent;
  if(!ts.isBlock(inner))return false;
  const owner=inner.parent;
  return ts.isTryStatement(owner) && owner.parent===block && owner.tryBlock===inner &&
    !owner.catchClause && !!owner.finallyBlock && owner.finallyBlock.statements.length>0 &&
    owner.finallyBlock.statements.every(s=>ts.isExpressionStatement(s) && ts.isCallExpression(s.expression) &&
      ts.isIdentifier(s.expression.expression) && s.expression.arguments.every(v=>v.kind===ts.SyntaxKind.NullKeyword || v.kind===ts.SyntaxKind.FalseKeyword)) &&
    inner.statements.every(s=>ts.isExpressionStatement(s)||ts.isVariableStatement(s));
}

// A clock scope is transparent only when the spy and unconditional
// restoration are both validated. Do not authorize any other try/finally.
function clockScope(block: ts.Block, fixture: ts.Node[]) {
  const guard = block.parent;
  if (!ts.isTryStatement(guard) || guard.tryBlock !== block || !ts.isBlock(guard.parent)) return;
  const outer = guard.parent;
  const prior = outer.statements[outer.statements.indexOf(guard) - 1];
  if (!prior || !ts.isVariableStatement(prior)) return;
  const call = prior.declarationList.declarations[0]?.initializer;
  if (!call || !ts.isCallExpression(call) || !scopedClock(call, fixture, true)) return;
  if (block.statements.every((s) => ts.isExpressionStatement(s) || ts.isVariableStatement(s))) return outer;
}

// Match the receiver structurally. A formatter may wrap after "jest".
// Do not accept a computed method, optional chain or indirect receiver.
export function directMockReader(call: ts.CallExpression) {
  const f = call.expression;
  return ts.isPropertyAccessExpression(f) && !f.questionDotToken && !call.questionDotToken &&
    ts.isIdentifier(f.expression) && f.expression.text === "jest" && f.name.text === "mocked" &&
    !call.typeArguments?.length && call.arguments.length === 1;
}

// Permit only the scalar length, captured as an immutable local in a top-level
// test. Every use must count calls to that same function, never pass on a mock.
export function countObservation(call: ts.CallExpression, fixture: ts.Node[], nodes: ts.Node[], blockReturn: boolean | "jest-read-v5" | "jest-read-v6" = false, clock = false) {
  const subject = call.arguments[0];
  if (
    !subject ||
    !ts.isIdentifier(subject) ||
    call.questionDotToken ||
    !(clock ? directMockReader(call) : call.expression.getText() === "jest.mocked") ||
    !registered(fixture, subject.text, false, !!blockReturn, blockReturn === "jest-read-v5" || blockReturn === "jest-read-v6", blockReturn === "jest-read-v6")
  )
    return false;
  let node: ts.Node = call;
  for (const name of ["mock", "calls", "length"]) {
    const next: ts.Node = node.parent;
    if (
      !ts.isPropertyAccessExpression(next) ||
      next.questionDotToken ||
      next.expression !== node ||
      next.name.text !== name
    )
      return false;
    node = next;
  }
  const decl = node.parent;
  if (
    !ts.isVariableDeclaration(decl) ||
    decl.initializer !== node ||
    !ts.isIdentifier(decl.name) ||
    !(decl.parent.flags & ts.NodeFlags.Const)
  )
    return false;
  const statement = decl.parent.parent;
  if (!ts.isVariableStatement(statement) || !ts.isBlock(statement.parent)) return false;
  const block = statement.parent;
  const testBlock = (clock && clockScope(block, fixture)) || block;
  const fn = testBlock.parent;
  if (!ts.isArrowFunction(fn) && !ts.isFunctionExpression(fn)) return false;
  const test = fn.parent;
  if (
    !ts.isCallExpression(test) ||
    !ts.isIdentifier(test.expression) ||
    !["it", "test"].includes(test.expression.text) ||
    test.arguments[1] !== fn ||
    !ts.isExpressionStatement(test.parent) ||
    !ts.isSourceFile(test.parent.parent)
  )
    return false;
  const name = decl.name;
  let reads = 0;
  for (const n of nodes) {
    if (!ts.isIdentifier(n) || n.pos < block.pos || n.end > block.end) continue;
    if (n.text === subject.text) {
      // TypeScript erases a type query. Runtime typeof, aliases and calls remain restricted.
      if (ts.isTypeQueryNode(n.parent) && n.parent.exprName === n) continue;
      if (
        !ts.isCallExpression(n.parent) ||
        n.parent.arguments[0] !== n ||
        !(clock ? directMockReader(n.parent) ||
          (ts.isIdentifier(n.parent.expression) && n.parent.expression.text === "expect" &&
            n.parent.arguments.length === 1 && !n.parent.questionDotToken) :
          ["jest.mocked", "expect"].includes(n.parent.expression.getText()))
      )
        return false;
    }
    if (n === name || n.text !== name.text) continue;
    // A non-computed property key, as in const calls = ...mock.calls.length,
    // is not a read of the local. Computed keys and shorthand remain reads.
    if (ts.isPropertyAccessExpression(n.parent) && n.parent.name === n) continue;
    if (n.pos < statement.end) return false;
    let value: ts.Expression = n;
    if (ts.isBinaryExpression(n.parent)) {
      const sum = n.parent;
      if (
        sum.left !== n ||
        sum.operatorToken.kind !== ts.SyntaxKind.PlusToken ||
        !ts.isNumericLiteral(sum.right) ||
        !Number.isSafeInteger(Number(sum.right.text))
      )
        return false;
      value = sum;
    }
    const assertion = value.parent;
    if (
      !ts.isCallExpression(assertion) ||
      assertion.arguments.length !== 1 ||
      assertion.arguments[0] !== value ||
      assertion.questionDotToken ||
      !ts.isExpressionStatement(assertion.parent) ||
      (assertion.parent.parent !== block &&
        !(testBlock === block && blockReturn === "jest-read-v6" && cleanupScope(assertion.parent,block)) &&
        !(clock && testBlock === block && ts.isBlock(assertion.parent.parent) &&
          clockScope(assertion.parent.parent, fixture) === block)) ||
      !ts.isPropertyAccessExpression(assertion.expression) ||
      assertion.expression.questionDotToken ||
      assertion.expression.name.text !== flowTestCapabilities.callCount
    )
      return false;
    const expect = assertion.expression.expression;
    if (
      !ts.isCallExpression(expect) ||
      expect.questionDotToken ||
      expect.expression.getText() !== "expect" ||
      expect.arguments.length !== 1 ||
      expect.arguments[0]?.getText() !== subject.text
    )
      return false;
    reads++;
  }
  return reads > 0;
}

export function testReaders(source: string, strict = true) {
  const file = ts.createSourceFile("suite.test.ts", source, ts.ScriptTarget.Latest, true);
  const nodes: ts.Node[] = [];
  function walk(node: ts.Node) {
    nodes.push(node);
    ts.forEachChild(node, walk);
  }
  walk(file);
  const callCounters = [...new Set(nodes.filter(ts.isImportSpecifier)
    .map((n) => n.name.text)
    .filter((id) => /^[A-Za-z_$][\w$]{0,119}$/.test(id) && registered(nodes, id, false, true, true, strict)))].sort().slice(0,strict ? undefined : 64);
  return { callCounters, firstArguments: callCounters.filter(id => registered(nodes, id, true, true, true, strict)) };
}

export function counterNames(source: string) {
  return testReaders(source, false).callCounters;
}
