import ts from "typescript";
import { posix } from "node:path";
import type { Site } from "./jest-sites.js";

export type Origin = { testPath: string; testSource: string; load: (path: string) => string | undefined };

// Restricted to local immutable bindings. Never follow reassignment, destructuring,
// helper calls or properties when attributing a rejected promise.
function binding(site: Site, id: ts.Identifier) {
  const candidates = site.block.statements
    .filter(ts.isVariableStatement)
    .filter((s) => s.declarationList.flags & ts.NodeFlags.Const && s.declarationList.declarations.length === 1)
    .flatMap((s) => [...s.declarationList.declarations])
    .filter((d) => d.end <= id.getStart(site.file) && ts.isIdentifier(d.name) && d.name.text === id.text);
  return candidates.length === 1 ? candidates[0]?.initializer : undefined;
}
export function relativeImport(file: ts.SourceFile, name: string, base: string) {
  for (const statement of file.statements) {
    if (
      !ts.isImportDeclaration(statement) ||
      !ts.isStringLiteral(statement.moduleSpecifier) ||
      statement.importClause?.isTypeOnly
    )
      continue;
    const names = statement.importClause?.namedBindings;
    const path = statement.moduleSpecifier.text;
    if (!names || !ts.isNamedImports(names) || !/^\.{1,2}\/[\w./-]+$/.test(path)) continue;
    if (names.elements.some((e) => !e.isTypeOnly && !e.propertyName && e.name.text === name))
      return posix.join(posix.dirname(base), path) + ".ts";
  }
  return;
}
function service(site: Site, origin: Origin) {
  const assertion = site.call.expression;
  if (!ts.isPropertyAccessExpression(assertion) || !ts.isPropertyAccessExpression(assertion.expression)) return;
  const expect = assertion.expression.expression;
  if (!ts.isCallExpression(expect)) return;
  const given = expect.arguments[0];
  const call = given && ts.isIdentifier(given) ? binding(site, given) : given;
  if (!call || !ts.isCallExpression(call) || !ts.isIdentifier(call.expression) || binding(site, call.expression))
    return;
  const from = origin.testPath.split("/RN/").at(-1)!;
  const path = relativeImport(site.file, call.expression.text, from);
  if (
    !path ||
    !/^services\/[\w/-]+\.ts$/.test(path) ||
    path.includes("/__") ||
    path !== from.replace("/__tests__/", "/").replace(".test.ts", ".ts")
  )
    return;
  const bytes = origin.load(path);
  if (!bytes) return;
  const file = ts.createSourceFile(path, bytes, ts.ScriptTarget.Latest, true);
  const name = call.expression.text;
  const fn = file.statements.find(
    (s): s is ts.FunctionDeclaration =>
      ts.isFunctionDeclaration(s) &&
      s.name?.text === name &&
      !!s.body &&
      s.modifiers?.some((m) => m.kind === ts.SyntaxKind.ExportKeyword) === true &&
      s.modifiers.some((m) => m.kind === ts.SyntaxKind.AsyncKeyword)
  );
  if (fn?.body) return { path, call, fn, body: fn.body, file };
  return;
}

// Same-module business errors can carry quota or retry metadata after a
// literal code. Bind to the called async service and its own class, never a
// nested function, a shadowed name or a constructor selected by a property.
export function localCodeThrow(site:Site, origin:Origin, file:ts.SourceFile, expr:ts.NewExpression) {
 const owner=service(site,origin);
 if(!owner || file.fileName!==owner.path || !ts.isIdentifier(expr.expression) ||
    !/^[A-Za-z_$][\w$]*Error$/.test(expr.expression.text) || expr.arguments?.length!==2)return;
 const name=expr.expression.text, options=expr.arguments[1]!;
 if(!ts.isObjectLiteralExpression(options)||!options.properties.length||
    !options.properties.every(p=>ts.isPropertyAssignment(p)&&ts.isIdentifier(p.name)&&
      !["message","stack","__proto__","constructor"].includes(p.name.text)))return;
 const fn=ts.findAncestor(expr,ts.isFunctionLike);
 if(!fn||!ts.isFunctionDeclaration(fn)||fn.pos!==owner.fn.pos||fn.end!==owner.fn.end)return;
 function shadows(n:ts.Node):boolean{
   if(ts.isIdentifier(n)&&n.text===name&&!(ts.isNewExpression(n.parent)&&n.parent.expression===n))return true;
   return ts.forEachChild(n, shadows)===true;
 }
 if(shadows(fn))return;
 const cls=file.statements.filter((n):n is ts.ClassDeclaration=>ts.isClassDeclaration(n)&&n.name?.text===name);
 if(cls.length!==1||cls[0]!.name!.getStart(file)>fn.getStart(file))return;
 const ctor=cls[0]!.members.find(ts.isConstructorDeclaration);
 if(!ctor||ctor.parameters.length!==2||!ctor.parameters.every(a=>ts.isIdentifier(a.name)&&!a.initializer&&!a.dotDotDotToken))return;
 const [code,metadata]=ctor.parameters.map(p=>p.name.getText(file));
 if(!code||!metadata||code===metadata)return;
 // Only plain field copies and optional field reads with literal defaults.
 for(const statement of ctor.body?.statements.slice(1)??[]){
   if(!ts.isExpressionStatement(statement)||!ts.isBinaryExpression(statement.expression))return;
   const {left,right}=statement.expression;
   if(!ts.isPropertyAccessExpression(left)||["message","stack","__proto__","constructor"].includes(left.name.text))return;
   if(ts.isStringLiteral(right)||ts.isIdentifier(right)&&right.text===code)continue;
   const field=ts.isBinaryExpression(right)&&right.operatorToken.kind===ts.SyntaxKind.QuestionQuestionToken&&
      (ts.isNumericLiteral(right.right)||ts.isStringLiteral(right.right))?right.left:right;
   if(!ts.isPropertyAccessExpression(field)||!ts.isIdentifier(field.expression)||field.expression.text!==metadata)return;
 }
 return name;
}

export function importedThrow(site: Site, origin: Origin, file: ts.SourceFile, expression: ts.NewExpression) {
  const owner = service(site, origin);
  if (
    !owner ||
    owner.path !== file.fileName ||
    expression.pos < owner.body.pos ||
    expression.end > owner.body.end ||
    !ts.isIdentifier(expression.expression)
  )
    return;
  const name = expression.expression.text;
  const path = relativeImport(file, name, file.fileName);
  if (!path || !/^services\/[\w/-]+\.ts$/.test(path) || path.includes("/__")) return;
  const bytes = origin.load(path);
  return bytes ? { name, file: ts.createSourceFile(path, bytes, ts.ScriptTarget.Latest, true) } : undefined;
}

function rejects(node: ts.Node, id: string, file: ts.SourceFile) {
  return (
    ts.isCallExpression(node) &&
    node.expression.getText(file) === "Promise.reject" &&
    node.arguments.length === 1 &&
    node.arguments[0]?.getText(file) === id
  );
}
// An indexed loader may fail one slot of a concurrent page load. Only
// attribute a literal rejection when the other arm resolves inert data.
function indexedFailure(loader: ts.ArrowFunction, id: string, site: Site): boolean {
  const [parameter] = loader.parameters;
  if (!parameter || loader.parameters.length !== 1 || parameter.initializer || parameter.dotDotDotToken ||
      !ts.isIdentifier(parameter.name) || [id, "Promise"].includes(parameter.name.text) ||
      !ts.isConditionalExpression(loader.body)) return false;
  const { condition, whenTrue, whenFalse } = loader.body;
  if (!ts.isBinaryExpression(condition) || condition.operatorToken.kind !== ts.SyntaxKind.EqualsEqualsEqualsToken ||
      !ts.isIdentifier(condition.left) || condition.left.text !== parameter.name.text ||
      !ts.isNumericLiteral(condition.right) || !Number.isSafeInteger(Number(condition.right.text)) ||
      !rejects(whenTrue, id, site.file) || !ts.isCallExpression(whenFalse) ||
      whenFalse.expression.getText(site.file) !== "Promise.resolve") return false;
  const inert = (v: ts.Expression): boolean =>
    ts.isStringLiteral(v) || ts.isNumericLiteral(v) || v.kind === ts.SyntaxKind.TrueKeyword ||
    v.kind === ts.SyntaxKind.FalseKeyword || v.kind === ts.SyntaxKind.NullKeyword ||
    (ts.isArrayLiteralExpression(v) && v.elements.every(inert)) ||
    (ts.isObjectLiteralExpression(v) && v.properties.every(p => ts.isPropertyAssignment(p) &&
      !ts.isComputedPropertyName(p.name) && inert(p.initializer)));
  return whenFalse.arguments.length <= 1 && whenFalse.arguments.every(inert);
}

function carries(arg: ts.Expression, id: string, site: Site) {
  const value = ts.isIdentifier(arg) ? binding(site, arg) : arg;
  if (!value) return false;
  if (ts.isArrayLiteralExpression(value))
    return value.elements.length === 1 && rejects(value.elements[0]!, id, site.file);
  if (!ts.isArrowFunction(value)) return false;
  if (value.parameters.length) return indexedFailure(value, id, site);
  if (!ts.isBlock(value.body)) return rejects(value.body, id, site.file);
  const end = value.body.statements.at(-1);
  if (
    !end ||
    !value.body.statements
      .slice(0, -1)
      .every(
        (s) =>
          ts.isExpressionStatement(s) &&
          ((ts.isPostfixUnaryExpression(s.expression) &&
            ts.isIdentifier(s.expression.operand) &&
            s.expression.operand.text !== id) ||
            (ts.isBinaryExpression(s.expression) &&
              s.expression.operatorToken.kind === ts.SyntaxKind.EqualsToken &&
              ts.isIdentifier(s.expression.left) &&
              s.expression.left.text !== id &&
              s.expression.right.kind === ts.SyntaxKind.FalseKeyword))
      )
  )
    return false;
  return ts.isThrowStatement(end)
    ? end.expression.getText(site.file) === id
    : ts.isReturnStatement(end) && !!end.expression && rejects(end.expression, id, site.file);
}

// The same Error instance must originate at the reported constructor and be
// carried into the asserted service, not merely occur somewhere in this test.
export function loaderRejection(site: Site, origin: Origin, stack: string, received: string) {
  const loc =
    /^\s*at Object\.<anonymous> \(RN\/(services\/[\w/-]+\.test\.ts):([1-9]\d*):([1-9]\d*)\)(?:\n      at |$)/.exec(
      stack
    );
  if (!loc || !origin.testPath.endsWith("/RN/" + loc[1])) return false;
  const target = service(site, origin);
  if (!target) return false;
  for (const stmt of site.block.statements) {
    if (
      !ts.isVariableStatement(stmt) ||
      !(stmt.declarationList.flags & ts.NodeFlags.Const) ||
      stmt.end > target.call.getStart(site.file) ||
      stmt.declarationList.declarations.length !== 1
    )
      continue;
    const decl = stmt.declarationList.declarations[0]!,
      init = decl.initializer;
    if (
      !ts.isIdentifier(decl.name) ||
      !init ||
      !ts.isNewExpression(init) ||
      init.expression.getText(site.file) !== "Error" ||
      init.arguments?.length !== 1
    )
      continue;
    const text = init.arguments[0]!,
      position = site.file.getLineAndCharacterOfPosition(init.getStart(site.file));
    if (
      !ts.isStringLiteral(text) ||
      text.text !== received ||
      position.line + 1 !== Number(loc[2]) ||
      position.character + 1 !== Number(loc[3])
    )
      continue;
    const id = decl.name.text;
    return target.call.arguments.some((arg, i) => {
      const param = target.fn.parameters[i];
      if (!param || !ts.isIdentifier(param.name) || !carries(arg, id, site)) return false;
      const name = param.name.text;
      const consumes = (n: ts.Node): boolean => {
        if (
          (ts.isCallExpression(n) || ts.isElementAccessExpression(n)) &&
          ts.isIdentifier(n.expression) &&
          n.expression.text === name
        )
          return true;
        return ts.forEachChild(n, (child) => consumes(child) || undefined) === true;
      };
      return consumes(target.body);
    });
  }
  return false;
}
