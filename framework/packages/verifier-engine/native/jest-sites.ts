import ts from "typescript";
import { registered } from "./call-count.js";

type Origin = { testPath: string; testSource: string };
export type Site = { call: ts.CallExpression; block: ts.Block; file: ts.SourceFile };

// Jest 29 can omit the matcher name and values. For these cases require a
// direct assertion in the named, top-level test at the exact reported site.
function locate(
  origin: Origin,
  title: unknown,
  frame: string | undefined,
  matcher: string,
  modifier?: "rejects" | "not",
  atExpect = false
): Site | undefined {
  const loc = /^    at Object\.(\w+) \((.+):([1-9]\d*):([1-9]\d*)\)$/.exec(frame ?? "");
  if (!loc || loc[1] !== (atExpect ? "expect" : matcher) || loc[2] !== origin.testPath || typeof title !== "string")
    return;
  const file = ts.createSourceFile(origin.testPath, origin.testSource, ts.ScriptTarget.Latest, true);
  for (const stmt of file.statements) {
    if (
      !ts.isExpressionStatement(stmt) ||
      !ts.isCallExpression(stmt.expression) ||
      stmt.expression.expression.getText(file) !== "it"
    )
      continue;
    const [key, fn] = stmt.expression.arguments;
    if (
      !key ||
      !ts.isStringLiteral(key) ||
      key.text !== title ||
      !fn ||
      !ts.isArrowFunction(fn) ||
      !ts.isBlock(fn.body)
    )
      continue;
    for (const s of fn.body.statements) {
      if (!ts.isExpressionStatement(s)) continue;
      if (modifier === "rejects" && !ts.isAwaitExpression(s.expression)) continue;
      const call = ts.isAwaitExpression(s.expression) ? s.expression.expression : s.expression;
      if (
        !ts.isCallExpression(call) ||
        !ts.isPropertyAccessExpression(call.expression) ||
        call.expression.name.text !== matcher ||
        !call.arguments.length
      )
        continue;
      let chain = call.expression.expression;
      if (modifier) {
        if (!ts.isPropertyAccessExpression(chain) || chain.name.text !== modifier) continue;
        chain = chain.expression;
      }
      if (!ts.isCallExpression(chain) || chain.expression.getText(file) !== "expect" || chain.arguments.length !== 1)
        continue;
      const pos = file.getLineAndCharacterOfPosition((atExpect ? chain : call.expression.name).getStart(file));
      if (pos.line + 1 === Number(loc[3]) && pos.character + 1 === Number(loc[4]))
        return { call, block: fn.body, file };
    }
  }
}

export function callDifference(origin: Origin, title: unknown, msg: string, trace: string) {
  const heading = /^expect\(jest\.fn\(\)\)\.(toHaveBeenCalledWith|toHaveBeenLastCalledWith)\(\.\.\.expected\)\n\n/.exec(
    msg
  );
  const footer = /\n\nNumber of calls: ([1-9]\d*)$/.exec(msg);
  if (!heading || !footer) return;
  const count = Number(footer[1]),
    name = heading[1]!;
  const diff = msg.slice(heading[0].length, footer.index);
  if (
    !Number.isSafeInteger(count) ||
    !(diff.startsWith("- Expected\n+ Received\n\n") || /^Expected: .+\nReceived\n/.test(diff))
  )
    return;
  if (count > 1 && name === "toHaveBeenLastCalledWith" && Number(/^-> +([1-9]\d*)(?:\n|:)/m.exec(diff)?.[1]) !== count)
    return;
  // Ignore the header itself. Require a nonempty two-sided data diff.
  const lines = diff.split("\n").slice(2);
  const values = (sign: string) =>
    lines
      .map((l) => l.trimStart())
      .filter((l) => l.startsWith(sign + " "))
      .map((l) => l.slice(2).trim())
      .filter(Boolean);
  const left = values("-"),
    right = values("+");
  if (!left.length || !right.length || JSON.stringify(left) === JSON.stringify(right)) return;
  return locate(origin, title, trace.split("\n")[1], name) ? name : undefined;
}

export function missingPropertyExpectation(origin: Origin, title: unknown, msg: string, trace: string) {
  const m =
    /^expect\(received\)\.not\.toHaveProperty\(path\)\n\nExpected path: not "(\w+)"\n\nReceived value: (\S[^\n]*)$/.exec(
      msg
    );
  if (!m) return false;
  const call = locate(origin, title, trace.split("\n")[1], "toHaveProperty", "not")?.call;
  const arg = call?.arguments[0];
  return call?.arguments.length === 1 && !!arg && ts.isStringLiteral(arg) && arg.text === m[1];
}

export function fulfilledObjectExpectation(origin: Origin, title: unknown, trace: string) {
  const lines = trace.split("\n");
  if (!/^    at expect \(.+\/node_modules\/expect\/build\/index\.js:\d+:\d+\)$/.test(lines[1] ?? "")) return false;
  const call = locate(origin, title, lines[2], "toMatchObject", "rejects", true)?.call;
  const arg = call?.arguments[0];
  return call?.arguments.length === 1 && !!arg && ts.isObjectLiteralExpression(arg) && arg.properties.length > 0;
}

export function throwSite(origin: Origin, title: unknown, frame: string | undefined, expected: string) {
  const site = locate(origin, title, frame, "toThrow", "rejects");
  const arg = site?.call.arguments[0];
  return site && site.call.arguments.length === 1 && arg && ts.isStringLiteral(arg) && arg.text === expected
    ? site
    : undefined;
}

// A fixture rejection can be the expected old failure only when the exact
// constructor site supplies an existing mock in the same test. Other thrown
// exceptions, same-message errors from helpers and unrelated mocks are excluded.
export function injectedRejection(site: Site, origin: Origin, stack: string, received: string) {
  const loc =
    /^\s*at Object\.<anonymous> \(RN\/(services\/[\w/-]+\.test\.ts):([1-9]\d*):([1-9]\d*)\)(?:\n      at |$)/.exec(
      stack
    );
  if (!loc || !origin.testPath.endsWith("/RN/" + loc[1])) return false;
  const { block, call, file } = site;
  const fixture: ts.Node[] = [];
  function visit(n: ts.Node) {
    fixture.push(n);
    ts.forEachChild(n, visit);
  }
  visit(file);
  let binding: string | undefined;
  for (const stmt of block.statements) {
    if (stmt.pos >= call.pos) break;
    if (ts.isVariableStatement(stmt) && stmt.declarationList.flags & ts.NodeFlags.Const) {
      const decl = stmt.declarationList.declarations[0],
        init = decl?.initializer;
      if (
        !decl ||
        !ts.isIdentifier(decl.name) ||
        !init ||
        !ts.isNewExpression(init) ||
        init.expression.getText(file) !== "Error"
      )
        continue;
      const pos = file.getLineAndCharacterOfPosition(init.getStart(file)),
        arg = init.arguments?.[0];
      if (
        pos.line + 1 === Number(loc[2]) &&
        pos.character + 1 === Number(loc[3]) &&
        init.arguments?.length === 1 &&
        arg &&
        ts.isStringLiteral(arg) &&
        arg.text === received
      )
        binding = decl.name.text;
    }
    if (!binding || !ts.isExpressionStatement(stmt) || !ts.isCallExpression(stmt.expression)) continue;
    const setter = stmt.expression,
      member = setter.expression;
    if (
      !ts.isPropertyAccessExpression(member) ||
      !["mockRejectedValue", "mockRejectedValueOnce"].includes(member.name.text) ||
      setter.arguments.length !== 1 ||
      setter.arguments[0]?.getText(file) !== binding
    )
      continue;
    const mock = member.expression;
    if (!ts.isCallExpression(mock) || mock.expression.getText(file) !== "jest.mocked" || mock.arguments.length !== 1)
      continue;
    const id = mock.arguments[0]!;
    if (!ts.isIdentifier(id)) continue;
    return (
      registered(fixture, id.text) ||
      file.statements.some(
        (s) =>
          ts.isVariableStatement(s) &&
          !!(s.declarationList.flags & ts.NodeFlags.Const) &&
          s.declarationList.declarations.some(
            (d) => ts.isIdentifier(d.name) && d.name.text === id.text && d.initializer?.getText(file) === "jest.fn()"
          )
      )
    );
  }
  return false;
}

// A resolved value can contain literal newlines in Jest 29's printed strings.
// Match a concrete, awaited assertion and its paired stack. Never treat an
// arbitrary multiline failure, another matcher or a second frame as evidence.
export function fulfilledMultiline(origin: Origin, title: unknown, message: string, trace: string) {
  const prefix =
    "expect(received).rejects.toThrow()\n\nReceived promise resolved instead of rejected\nResolved to value: ";
  if (!message.startsWith(prefix) || message.length > 32768) return false;
  const printed = message.slice(prefix.length);
  if (!printed.includes("\n") || !/^[\[{]/.test(printed) || /\n\s*at\s|\n\s*Error:/.test(printed)) return false;
  try {
    const result: unknown = JSON.parse(printed.replaceAll("\n", "\\n").replaceAll("\t", "\\t"));
    if (!result || typeof result !== "object") return false;
  } catch {
    return false;
  }
  const lines = trace.split("\n");
  if (lines[0] !== "" || !/^    at expect \(.+\/node_modules\/expect\/build\/index\.js:\d+:\d+\)$/.test(lines[1] ?? ""))
    return false;
  const call = locate(origin, title, lines[2], "toThrow", "rejects", true)?.call;
  const arg = call?.arguments[0];
  return call?.arguments.length === 1 && !!arg && ts.isStringLiteral(arg) && !!arg.text;
}
