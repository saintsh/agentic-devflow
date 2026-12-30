import ts from "typescript";

// Only a host-authored profile may choose these policies. No paths, node selectors
// or expressions are interpreted from requirement text.
const policies = {
  "detail-description": {
    module: "reference/detail-bio",
    source: "services/api/profileClient.ts",
    hint: "仅修改 detailFromDto 和 characterDetailFromPreloadedValue 返回值的 description 表达式。可新增一个不导出的纯函数，用参数、字符串清理和返回语句处理简介。其他代码保持原样。",
  },
  "group-labels": {
    module: "reference/group-tag-labels",
    source: "services/room/groupTagLabels.ts",
    hint: "仅修改 groupTagLabels 函数体，保留签名、别名表、分类和翻译资源。",
  },
  "character-labels": {
    module: "reference/character-tags",
    source: "services/labels/tagDisplay.ts",
    hint: "仅修改 uniqueCharacterTags 函数体，保留签名、分类翻译和原有过滤配置。",
  },
} as const;
export type SourceScope = keyof typeof policies;
type Profile = { source: string; module?: string; sourceScope?: SourceScope };

export function sourceConstraint(profile: Profile) {
  const id = profile.sourceScope;
  if (id === undefined) return;
  if (
    typeof id !== "string" ||
    !Object.hasOwn(policies, id) ||
    policies[id].source !== profile.source ||
    policies[id].module !== profile.module
  )
    throw Error("源码约束与目标模块不一致");
  return policies[id].hint;
}

function parse(source: string) {
  const file = ts.createSourceFile("source.ts", source, ts.ScriptTarget.Latest, true);
  if ((file as ts.SourceFile & { parseDiagnostics: readonly ts.Diagnostic[] }).parseDiagnostics.length)
    throw Error("源码语法不完整");
  return file;
}

function bodyOf(file: ts.SourceFile, name: string) {
  const matches = file.statements.filter(ts.isFunctionDeclaration).filter((x) => x.name?.text === name);
  if (matches.length !== 1 || !matches[0]?.body) throw Error("未找到唯一的目标函数");
  return matches[0].body;
}

const operators = new Set([
  ts.SyntaxKind.QuestionQuestionToken,
  ts.SyntaxKind.BarBarToken,
  ts.SyntaxKind.AmpersandAmpersandToken,
  ts.SyntaxKind.EqualsEqualsEqualsToken,
  ts.SyntaxKind.ExclamationEqualsEqualsToken,
]);

// Restrict the two writable value expressions to data reads and pure string
// operations. Comparing the surrounding source by itself misses assignments,
// cache writes or arbitrary calls smuggled into an initializer.
function pure(expr: ts.Expression, names: Set<string>, owner?: string, helper?: string): boolean {
  const valid = (child: ts.Expression) => pure(child, names, owner, helper);
  if (ts.isStringLiteral(expr) || expr.kind === ts.SyntaxKind.NullKeyword) return true;
  if (ts.isIdentifier(expr)) return names.has(expr.text) || expr.text === "undefined";
  if (ts.isParenthesizedExpression(expr) || ts.isTypeOfExpression(expr)) return valid(expr.expression);
  if (ts.isPrefixUnaryExpression(expr)) return expr.operator === ts.SyntaxKind.ExclamationToken && valid(expr.operand);
  if (ts.isBinaryExpression(expr))
    return operators.has(expr.operatorToken.kind) && valid(expr.left) && valid(expr.right);
  if (ts.isConditionalExpression(expr)) return valid(expr.condition) && valid(expr.whenTrue) && valid(expr.whenFalse);
  if (ts.isPropertyAccessExpression(expr))
    return (
      ts.isIdentifier(expr.expression) &&
      expr.expression.text === owner &&
      ["description", "bio"].includes(expr.name.text)
    );
  if (!ts.isCallExpression(expr)) return false;
  const fn = expr.expression,
    args = expr.arguments;
  if (ts.isIdentifier(fn)) return (fn.text === "nonEmpty" || fn.text === helper) && args.every(valid);
  if (!ts.isPropertyAccessExpression(fn) || !valid(fn.expression)) return false;
  if (fn.name.text === "trim") return args.length === 0;
  return (
    ["replace", "replaceAll"].includes(fn.name.text) &&
    args.length === 2 &&
    (ts.isRegularExpressionLiteral(args[0]!) || ts.isStringLiteral(args[0]!)) &&
    ts.isStringLiteral(args[1]!)
  );
}

function checkHelper(fn: ts.FunctionDeclaration | ts.ArrowFunction) {
  if (fn.modifiers?.length || fn.asteriskToken || !fn.body || fn.parameters.length < 1 || fn.parameters.length > 2)
    throw Error("仅允许新增本地纯函数");
  const names = new Set<string>();
  for (const p of fn.parameters) {
    if (!ts.isIdentifier(p.name) || p.initializer || p.modifiers || p.dotDotDotToken || p.name.text === "nonEmpty")
      throw Error("简介辅助函数参数不受支持");
    names.add(p.name.text);
  }
  if (!ts.isBlock(fn.body)) {
    if (!pure(fn.body, names)) throw Error("简介辅助函数含额外操作");
    return;
  }
  const returned = (node: ts.Statement) =>
    ts.isReturnStatement(node) && !!node.expression && pure(node.expression, names);
  for (const node of fn.body.statements) {
    if (returned(node)) continue;
    if (ts.isVariableStatement(node) && node.declarationList.flags & ts.NodeFlags.Const) {
      for (const d of node.declarationList.declarations) {
        if (!ts.isIdentifier(d.name) || !d.initializer || !pure(d.initializer, names) || d.name.text === "nonEmpty")
          throw Error("简介辅助函数含额外操作");
        names.add(d.name.text);
      }
      continue;
    }
    if (ts.isIfStatement(node) && !node.elseStatement && pure(node.expression, names)) {
      const branch = node.thenStatement;
      if (returned(branch) || (ts.isBlock(branch) && branch.statements.length === 1 && returned(branch.statements[0]!)))
        continue;
    }
    throw Error("简介辅助函数含额外操作");
  }
}

function descriptionShape(file: ts.SourceFile, base: ts.SourceFile) {
  const edits: { start: number; end: number; value: string }[] = [];
  const existing = new Set<string>();
  function collect(node: ts.Node) {
    if (ts.isIdentifier(node)) existing.add(node.text);
    ts.forEachChild(node, collect);
  }
  collect(base);
  let helper: string | undefined;
  for (const statement of file.statements) {
    const fn = ts.isFunctionDeclaration(statement) ? statement : undefined;
    const variable =
      ts.isVariableStatement(statement) &&
      !statement.modifiers?.length &&
      statement.declarationList.flags & ts.NodeFlags.Const &&
      statement.declarationList.declarations.length === 1
        ? statement.declarationList.declarations[0]
        : undefined;
    const arrow = variable?.initializer && ts.isArrowFunction(variable.initializer) ? variable.initializer : undefined;
    const name = fn?.name ?? variable?.name;
    const callable = fn ?? arrow;
    if (!callable || !name || !ts.isIdentifier(name) || existing.has(name.text)) continue;
    if (helper) throw Error("只能新增一个简介辅助函数");
    checkHelper(callable);
    helper = name.text;
    edits.push({ start: statement.getFullStart(), end: statement.end, value: "" });
  }
  for (const [name, owner] of [
    ["detailFromDto", "dto"],
    ["characterDetailFromPreloadedValue", "record"],
  ] as const) {
    const values = bodyOf(file, name)
      .statements.filter(ts.isReturnStatement)
      .flatMap((r) => (r.expression && ts.isObjectLiteralExpression(r.expression) ? [...r.expression.properties] : []))
      .filter(ts.isPropertyAssignment)
      .filter((p) => ts.isIdentifier(p.name) && p.name.text === "description");
    const value = values[0]?.initializer;
    if (values.length !== 1 || !value || !pure(value, new Set(), owner, helper))
      throw Error("简介字段缺失或表达式越界");
    edits.push({ start: value.getFullStart(), end: value.end, value: "<description>" });
  }
  return edits
    .sort((a, b) => b.start - a.start)
    .reduce((text, e) => text.slice(0, e.start) + e.value + text.slice(e.end), file.text);
}

function displayShape(file: ts.SourceFile, scope: SourceScope) {
  const group = scope === "group-labels";
  const body = bodyOf(file, group ? "groupTagLabels" : "uniqueCharacterTags");
  const readOnly = new Set(group ? ["keys", "aliases"] : ["HIDDEN_CHARACTER_TAGS"]);
  function check(node: ts.Node) {
    if (ts.isIdentifier(node) && readOnly.has(node.text)) {
      const member = node.parent;
      if (
        !ts.isPropertyAccessExpression(member) ||
        member.expression !== node ||
        member.name.text !== (group ? "get" : "has") ||
        !ts.isCallExpression(member.parent) ||
        member.parent.expression !== member
      )
        throw Error("共享标签配置只允许查询");
    }
    ts.forEachChild(node, check);
  }
  check(body);
  return file.text.slice(0, body.getStart()) + "<display>" + file.text.slice(body.end);
}

// Validate anchors even at plan time. Reapply before accepting any draft,
// including repair proposals, independent rebuilds and release assembly.
export function verifySourceScope(profile: Profile, original: string, candidate?: string) {
  if (sourceConstraint(profile) === undefined) return;
  const base = parse(original);
  const shape = (file: ts.SourceFile) =>
    profile.sourceScope === "detail-description"
      ? descriptionShape(file, base)
      : displayShape(file, profile.sourceScope!);
  const frozen = shape(base);
  if (candidate !== undefined && shape(parse(candidate)) !== frozen) throw Error("改动超出已登记范围");
}
