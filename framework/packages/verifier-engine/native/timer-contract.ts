import { posix } from "node:path";
import ts from "typescript";
import { flowTestCapabilities } from "@client-agent-os/core-types";
const { timer } = flowTestCapabilities;

function literal(n?: ts.Node) {
  if (!n || !ts.isNumericLiteral(n)) return;
  const value = Number(n.text);
  if (Number.isSafeInteger(value) && value >= 0) return value;
}

function exported(file: ts.SourceFile, name: string) {
  for (const s of file.statements) {
    if (
      !ts.isVariableStatement(s) ||
      !(s.declarationList.flags & ts.NodeFlags.Const) ||
      !s.modifiers?.some((m) => m.kind === ts.SyntaxKind.ExportKeyword)
    )
      continue;
    for (const d of s.declarationList.declarations) {
      if (ts.isIdentifier(d.name) && d.name.text === name) return literal(d.initializer);
    }
  }
}

// Resolve only direct named imports from the unit under test. Never evaluate
// code, follow re-exports or let a proposal choose its own timer budget.
export function timerConstants(fixture: ts.SourceFile, original: ts.SourceFile, candidate: ts.SourceFile) {
  const allowed = new Map<string, number>();
  for (const s of fixture.statements) {
    if (
      !ts.isImportDeclaration(s) ||
      !ts.isStringLiteral(s.moduleSpecifier) ||
      !s.moduleSpecifier.text.startsWith(".") ||
      !s.importClause ||
      s.importClause.isTypeOnly
    )
      continue;
    const bindings = s.importClause.namedBindings;
    const path = posix.join(posix.dirname(fixture.fileName), s.moduleSpecifier.text);
    if (!bindings || !ts.isNamedImports(bindings) || path !== original.fileName.replace(/\.[jt]sx?$/, "")) continue;
    for (const k of bindings.elements) {
      if (k.isTypeOnly) continue;
      const key = (k.propertyName ?? k.name).text;
      const value = exported(original, key);
      if (value !== undefined && value <= timer.maxMs && exported(candidate, key) === value)
        allowed.set(k.name.text, value);
    }
  }
  return allowed;
}
function standalone(expr: ts.Node) {
  const statement = expr.parent;
  if (!ts.isExpressionStatement(statement) || !ts.isBlock(statement.parent)) return false;
  const fn = statement.parent.parent;
  if (!ts.isFunctionExpression(fn) && !ts.isArrowFunction(fn)) return false;
  const hook = fn.parent;
  return (
    ts.isCallExpression(hook) &&
    ts.isIdentifier(hook.expression) &&
    ["it", "test"].includes(hook.expression.text) &&
    hook.arguments[1] === fn &&
    ts.isExpressionStatement(hook.parent) &&
    ts.isSourceFile(hook.parent.parent)
  );
}
// A pending timer must be read before the asynchronous operation settles.
// Allow only a direct try/finally around this read, with no catch, branch,
// return or additional cleanup that could hide a failed assertion.
function pendingRead(expr:ts.CallExpression) {
 const stmt=expr.parent;
 if(!ts.isExpressionStatement(stmt)||!ts.isBlock(stmt.parent))return false;
 const guard=stmt.parent.parent;
 if(!ts.isTryStatement(guard)||guard.tryBlock!==stmt.parent||guard.catchClause||
    guard.tryBlock.statements.length!==1||guard.finallyBlock?.statements.length!==1||
    !ts.isBlock(guard.parent))return false;
 const cleanup=guard.finallyBlock.statements[0]!;
 if(!ts.isExpressionStatement(cleanup)||!ts.isAwaitExpression(cleanup.expression)||
    !ts.isIdentifier(cleanup.expression.expression))return false;
 const name=cleanup.expression.expression.text;
 const previous=guard.parent.statements[guard.parent.statements.indexOf(guard)-1];
 if(!previous||!ts.isVariableStatement(previous)||!(previous.declarationList.flags & ts.NodeFlags.Const)||
    previous.declarationList.declarations.length!==1)return false;
 const binding=previous.declarationList.declarations[0]!;
 const fn=guard.parent.parent;
 if(!ts.isIdentifier(binding.name)||binding.name.text!==name||!binding.initializer||!ts.isCallExpression(binding.initializer)||
    !(ts.isArrowFunction(fn)||ts.isFunctionExpression(fn))||!fn.modifiers?.some(m=>m.kind===ts.SyntaxKind.AsyncKeyword))return false;
 const hook=fn.parent;
 return ts.isCallExpression(hook)&&ts.isIdentifier(hook.expression)&&["it","test"].includes(hook.expression.text)&&
    hook.arguments[1]===fn&&ts.isExpressionStatement(hook.parent)&&ts.isSourceFile(hook.parent.parent);
}
export function timerObservation(call: ts.CallExpression, guarded=false) {
  const assertion = call.parent;
  if (
    call.arguments.length ||
    call.questionDotToken ||
    !ts.isCallExpression(assertion) ||
    assertion.questionDotToken ||
    assertion.arguments.length !== 1 ||
    assertion.arguments[0] !== call ||
    !ts.isIdentifier(assertion.expression) ||
    assertion.expression.text !== "expect"
  )
    return false;
  const m = assertion.parent;
  if (!ts.isPropertyAccessExpression(m) || m.questionDotToken || m.name.text !== timer.assertion) return false;
  const check = m.parent;
  return (
    ts.isCallExpression(check) &&
    !check.questionDotToken &&
    check.expression === m &&
    (standalone(check) || (guarded && pendingRead(check))) &&
    check.arguments.length === 1 &&
    literal(check.arguments[0]) !== undefined
  );
}
export function timerAdvance(call: ts.CallExpression, all: ts.Node[], constants: ReadonlyMap<string, number>) {
  const [arg] = call.arguments;
  if (call.questionDotToken || !arg || call.arguments.length !== 1 || !ts.isExpressionStatement(call.parent))
    return false;
  const value = literal(arg);
  if (value !== undefined) return value <= timer.maxMs;
  if (
    !standalone(call) ||
    !ts.isBinaryExpression(arg) ||
    arg.operatorToken.kind !== ts.SyntaxKind.MinusToken ||
    !ts.isIdentifier(arg.left)
  )
    return false;
  const name = arg.left.text,
    duration = constants.get(name),
    offset = literal(arg.right);
  if (duration === undefined || offset === undefined || offset > duration) return false;
  // A shadowing declaration, an alias or any write also uses the imported name.
  return all.every(
    (n) =>
      !ts.isIdentifier(n) ||
      n.text !== name ||
      (ts.isBinaryExpression(n.parent) &&
        n.parent.left === n &&
        n.parent.operatorToken.kind === ts.SyntaxKind.MinusToken)
  );
}
