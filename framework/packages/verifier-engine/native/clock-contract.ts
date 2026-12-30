import ts from "typescript";

// Export only helpers already invoked directly by a hook in the original
// suite. A generated name, alias or a locally shadowed binding is not authority.
function bare(statement: ts.Statement) {
  if (!ts.isExpressionStatement(statement) || !ts.isCallExpression(statement.expression)) return;
  const c = statement.expression;
  if (!c.questionDotToken && !c.typeArguments && !c.arguments.length && ts.isIdentifier(c.expression))
    return c.expression.text;
}
function unshadowed(root: ts.Node, name: string) {
  function hit(n: ts.Node): boolean {
    if (ts.isIdentifier(n) && n.text === name) {
      const p = n.parent;
      if (
        ts.isVariableDeclaration(p) ||
        ts.isBindingElement(p) ||
        ts.isParameter(p) ||
        ts.isClassDeclaration(p) ||
        ts.isFunctionDeclaration(p) ||
        ts.isFunctionExpression(p)
      )
        return true;
      if (!(ts.isImportSpecifier(p) || (ts.isCallExpression(p) && p.expression === n))) return true;
    }
    return ts.forEachChild(n, hit) === true;
  }
  return !hit(root);
}
export function clockCleanups(file: ts.SourceFile) {
  const candidates = new Set<string>();
  for (const stmt of file.statements) {
    if (
      !ts.isImportDeclaration(stmt) ||
      !ts.isStringLiteral(stmt.moduleSpecifier) ||
      !stmt.moduleSpecifier.text.startsWith(".") ||
      stmt.importClause?.isTypeOnly
    )
      continue;
    const named = stmt.importClause?.namedBindings;
    if (!named || !ts.isNamedImports(named)) continue;
    for (const entry of named.elements) {
      if (
        !entry.propertyName &&
        !entry.isTypeOnly &&
        /^(clear|reset)[A-Z]\w*ForTests$/.test(entry.name.text) &&
        entry.name.text.length <= 120
      )
        candidates.add(entry.name.text);
    }
  }
  const names = new Set<string>();
  function visit(n: ts.Node) {
    if (
      ts.isCallExpression(n) &&
      !n.questionDotToken &&
      ts.isIdentifier(n.expression) &&
      ["beforeEach", "afterEach"].includes(n.expression.text) &&
      n.arguments.length === 1 &&
      ts.isExpressionStatement(n.parent)
    ) {
      const f = n.arguments[0]!;
      if ((ts.isArrowFunction(f) || ts.isFunctionExpression(f)) && !f.parameters.length && ts.isBlock(f.body)) {
        for (const statement of f.body.statements) {
          const key = bare(statement);
          if (key && candidates.has(key) && unshadowed(file, key)) names.add(key);
        }
      }
    }
    ts.forEachChild(n, visit);
  }
  if (candidates.size) visit(file);
  return [...names].sort().slice(0, 64);
}

// Only a suite which already controls wall time may borrow Date.now. Every
// permitted reference is a direct literal write or unconditional cleanup.
export function scopedClock(call: ts.CallExpression, fixture: ts.Node[], allowCleanup = false) {
  function clockSpy(node: ts.CallExpression) {
    const [subject, member] = node.arguments;
    return (
      node.expression.getText() === "jest.spyOn" &&
      !node.questionDotToken &&
      node.arguments.length === 2 &&
      subject &&
      ts.isIdentifier(subject) &&
      subject.text === "Date" &&
      member &&
      ts.isStringLiteral(member) &&
      member.text === "now"
    );
  }
  const decl = call.parent;
  if (
    !clockSpy(call) ||
    !fixture.some((n) => ts.isCallExpression(n) && (clockSpy(n) || n.expression.getText() === "jest.useFakeTimers"))
  )
    return false;
  if (
    !ts.isVariableDeclaration(decl) ||
    !ts.isIdentifier(decl.name) ||
    decl.initializer !== call ||
    !ts.isVariableDeclarationList(decl.parent) ||
    !(decl.parent.flags & ts.NodeFlags.Const) ||
    decl.parent.declarations.length !== 1
  )
    return false;
  const statement = decl.parent.parent;
  if (!ts.isVariableStatement(statement) || !ts.isBlock(statement.parent)) return false;
  const body = statement.parent,
    callback = body.parent;
  if (
    !ts.isArrowFunction(callback) ||
    callback.parameters.length ||
    !ts.isCallExpression(callback.parent) ||
    callback.parent.expression.getText() !== "it" ||
    callback.parent.arguments[1] !== callback ||
    !ts.isExpressionStatement(callback.parent.parent) ||
    !ts.isSourceFile(callback.parent.parent.parent)
  )
    return false;
  const guard = body.statements[body.statements.indexOf(statement) + 1];
  if (
    !guard ||
    !ts.isTryStatement(guard) ||
    guard.catchClause ||
    !guard.finallyBlock ||
    ![1, 2].includes(guard.finallyBlock.statements.length)
  )
    return false;
  if (guard.finallyBlock.statements.length === 2) {
    const key = bare(guard.finallyBlock.statements[1]!);
    const original = fixture[0]?.getSourceFile();
    if (
      !allowCleanup ||
      !original ||
      !key ||
      !clockCleanups(original).includes(key) ||
      !unshadowed(call.getSourceFile(), key)
    )
      return false;
  }
  const name = decl.name.text;
  const allowed = new Set<ts.Identifier>([decl.name]);
  function member(statement: ts.Statement, method: string) {
    if (!ts.isExpressionStatement(statement)) return;
    const op = statement.expression;
    if (
      !ts.isCallExpression(op) ||
      op.questionDotToken ||
      !ts.isPropertyAccessExpression(op.expression) ||
      op.expression.questionDotToken ||
      op.expression.name.text !== method
    )
      return;
    const target = op.expression.expression;
    if (!ts.isIdentifier(target) || target.text !== name) return;
    allowed.add(target);
    return op;
  }
  if (member(guard.finallyBlock.statements[0]!, "mockRestore")?.arguments.length !== 0) return false;
  let writes = 0;
  for (const s of guard.tryBlock.statements) {
    const set = member(s, "mockReturnValue");
    if (!set) continue;
    const [value] = set.arguments;
    if (
      set.arguments.length !== 1 ||
      !value ||
      !ts.isNumericLiteral(value) ||
      !Number.isSafeInteger(Number(value.text))
    )
      return false;
    writes++;
  }
  function invalid(n: ts.Node): boolean {
    if (ts.isIdentifier(n) && ((n.text === name && !allowed.has(n)) || (n.text === "Date" && n !== call.arguments[0])))
      return true;
    return ts.forEachChild(n, invalid) === true;
  }
  return writes > 0 && !invalid(body);
}
