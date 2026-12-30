import { scopedClock } from "./clock-contract.js";
import { directMockReader } from "./call-count.js";
import { firstArguments } from "./read-observation.js";
import { calibrationCleanup } from "./fixture-calibration.js";
import { countObservation } from "./call-count.js";
import { flowTestCapabilities } from "@client-agent-os/core-types";
import { timerAdvance, timerConstants, timerObservation } from "./timer-contract.js";
import { isDeepStrictEqual } from "node:util";
import { posix } from "node:path";
import ts from "typescript";
import { localModuleNames } from "./semantics.js";
import { sha256 } from "./evidence.js";

export type Fixture = { suite: string; original: string; tests: string };
export type Draft = {
  source: string; tests: string;
  meta: { source: string; test: string; suites: string[]; chain: string };
};
export class DraftScopeError extends Error {
  constructor(readonly reasons: string[]) {
    super("草稿未通过范围检查");
  }
}
export type Target = { path: string; original: string };
export type FixedInputs = {
  target: Target;
  reference: string;
  fixture: string;
  independent: string;
  published?: string;
  locked?: Draft;
  // Only the host may supply separately pinned infrastructure for real callers.
  callers?: (Fixture & { digest: string })[];
};

const selectors = new Set(["fit", "xit", "fdescribe", "xdescribe", "xtest", "ftest"]);
const modifiers = new Set([...selectors, "skip", "only", "todo"]);
const globals = new Set(["it", "test", "describe", "jest", "expect"]);
const setup = new Set(["beforeAll", "afterAll", "beforeEach", "afterEach", "setTimeout"]);
const forbidden = new Set(["process", "eval", "fetch", "child_process", "globalThis", "global", "require",
  "Function", "readFile", "writeFile", "execSync", "__dirname", "__filename", "module",
  "toMatchSnapshot", "toMatchInlineSnapshot", "addSnapshotSerializer"]);
const mockFactories = new Set<string>(flowTestCapabilities.mockResponses);
const file = (path: string, bytes: string) => ts.createSourceFile(path, bytes, ts.ScriptTarget.Latest, true);
const parseFailed = (tree: ts.SourceFile) =>
  (tree as ts.SourceFile & { parseDiagnostics: readonly ts.Diagnostic[] }).parseDiagnostics.length > 0;
function nodes(tree: ts.Node) {
  const all: ts.Node[] = [];
  function visit(n: ts.Node) { all.push(n); ts.forEachChild(n, visit); }
  visit(tree);
  return all;
}

function unwrap(n: ts.Expression) {
  while (ts.isParenthesizedExpression(n) || ts.isAsExpression(n) || ts.isNonNullExpression(n) ||
      ts.isTypeAssertionExpression(n) || ts.isSatisfiesExpression(n)) n = n.expression;
  return n;
}
function literal(n: ts.Expression): string | undefined {
  n = unwrap(n);
  if (ts.isStringLiteralLike(n)) return n.text;
  if (ts.isBinaryExpression(n) && n.operatorToken.kind === ts.SyntaxKind.PlusToken) {
    const left = literal(n.left), right = literal(n.right);
    if (left != null && right != null) return left + right;
  }
}
function root(n: ts.Expression) {
  n = unwrap(n);
  while (ts.isPropertyAccessExpression(n) || ts.isElementAccessExpression(n) || ts.isCallExpression(n))
    n = unwrap(n.expression);
  return ts.isIdentifier(n) ? n.text : "";
}
const direct = (n: ts.Node, name: string): n is ts.CallExpression => ts.isCallExpression(n) &&
  ts.isPropertyAccessExpression(n.expression) && ts.isIdentifier(n.expression.expression) &&
  n.expression.expression.text === "jest" && n.expression.name.text === name;

// Only hooks registered in the outer fixture apply to tests appended at the end.
function hasHook(fixture: ts.Node[], method: string, owners: string[]) {
  return fixture.some(n => {
    if (!direct(n, method)) return false;
    let statement: ts.Node = n;
    // Also recognize a direct chain such as useFakeTimers().setSystemTime(...).
    while (ts.isPropertyAccessExpression(statement.parent) && ts.isCallExpression(statement.parent.parent))
      statement = statement.parent.parent;
    let body = statement;
    if (ts.isExpressionStatement(statement.parent) && ts.isBlock(statement.parent.parent))
      body = statement.parent.parent;
    const callback = body.parent;
    if (!(ts.isArrowFunction(callback) || ts.isFunctionExpression(callback)) || callback.body !== body) return false;
    const hook = callback.parent;
    return ts.isCallExpression(hook) && hook.arguments[0] === callback && ts.isIdentifier(hook.expression) &&
      owners.includes(hook.expression.text) && ts.isExpressionStatement(hook.parent) && ts.isSourceFile(hook.parent.parent);
  });
}

function observer(call: ts.CallExpression, all: ts.Node[], fixture: ts.Node[]) {
  const d = call.parent;
  const [subject, key] = call.arguments;
  if (!ts.isVariableDeclaration(d) || !ts.isIdentifier(d.name) || d.initializer !== call ||
      !(d.parent.flags & ts.NodeFlags.Const) || call.arguments.length !== 2 ||
      !subject || !ts.isIdentifier(subject) || !key || !ts.isStringLiteral(key) ||
      !hasHook(fixture, "restoreAllMocks", ["beforeEach", "afterEach"])) return false;
  if (!fixture.some(n => direct(n, "spyOn") && n.arguments.length === 2 &&
      n.arguments[0]!.getText() === subject.text && ts.isStringLiteral(n.arguments[1]!) &&
      n.arguments[1].text === key.text)) return false;
  const name = d.name;
  const uses = all.filter(n => n !== name && ts.isIdentifier(n) && n.text === name.text);
  return uses.length > 0 && uses.every(n => {
    const expect = n.parent, prop = expect.parent, check = prop.parent;
    return ts.isCallExpression(expect) && expect.arguments.length === 1 && expect.arguments[0] === n &&
      ts.isIdentifier(expect.expression) && expect.expression.text === "expect" &&
      ts.isPropertyAccessExpression(prop) && prop.expression === expect &&
      ["toHaveBeenCalledTimes", "toHaveBeenCalled", "toHaveBeenCalledWith"].includes(prop.name.text) &&
      ts.isCallExpression(check) && ts.isExpressionStatement(check.parent);
  });
}

// A literal it.each(table)(name, callback) registers the callback on the outer call.
// Permit only fixture-backed response factories directly inside that callback.
function tableResponse(call: ts.CallExpression, fixture: ts.Node[]) {
  const subject = call.arguments[0];
  if (!direct(call, "mocked") || call.arguments.length !== 1 || !subject || !ts.isIdentifier(subject) ||
      !fixture.some(n => direct(n, "mocked") && n.arguments[0]?.getText() === subject.text)) return false;
  let last = call;
  while (ts.isPropertyAccessExpression(last.parent) && mockFactories.has(last.parent.name.text) &&
         ts.isCallExpression(last.parent.parent) && last.parent.parent.expression === last.parent) last = last.parent.parent;
  const statement = last.parent;
  if (last === call || !ts.isExpressionStatement(statement) || !ts.isBlock(statement.parent)) return false;
  const fn = statement.parent.parent;
  if (!ts.isArrowFunction(fn) && !ts.isFunctionExpression(fn)) return false;
  const registration = fn.parent;
  if (!ts.isCallExpression(registration) || registration.arguments[1] !== fn || !ts.isCallExpression(registration.expression) ||
      !ts.isExpressionStatement(registration.parent) || !ts.isSourceFile(registration.parent.parent)) return false;
  const table = registration.expression.arguments[0];
  return /^(test|it)\.each$/.test(registration.expression.expression.getText()) &&
    registration.expression.arguments.length === 1 && !!table && ts.isArrayLiteralExpression(table) &&
    table.elements.length > 0 && !table.elements.some(ts.isSpreadElement);
}

// A mock reference captured in an appended test can observe calls relative
// to its starting count. Neither the mock nor its mutable array can escape.
function callHistoryReader(call: ts.CallExpression, fixture: ts.Node[]) {
  const decl = call.parent,
    subject = call.arguments[0];
  if (
    !subject ||
    !ts.isIdentifier(subject) ||
    !fixture.some((n) => direct(n, "mocked") && n.arguments[0]?.getText() === subject.text) ||
    !ts.isVariableDeclaration(decl) ||
    !ts.isIdentifier(decl.name) ||
    decl.initializer !== call ||
    !(decl.parent.flags & ts.NodeFlags.Const)
  )
    return false;
  const statement = decl.parent.parent;
  if (!ts.isVariableStatement(statement) || !ts.isBlock(statement.parent)) return false;
  const block = statement.parent,
    fn = block.parent;
  if (
    !(ts.isFunctionExpression(fn) || ts.isArrowFunction(fn)) ||
    !ts.isCallExpression(fn.parent) ||
    !ts.isIdentifier(fn.parent.expression) ||
    !["test", "it"].includes(fn.parent.expression.text)
  )
    return false;
  const name = decl.name;
  const uses = nodes(block).filter((n) => n !== name && ts.isIdentifier(n) && n.text === name.text);
  const expected = (n: ts.Node) => {
    const p = n.parent;
    return (
      ts.isCallExpression(p) &&
      ts.isIdentifier(p.expression) &&
      p.expression.text === "expect" &&
      p.arguments.length === 1 &&
      p.arguments[0] === n
    );
  };
  return (
    uses.length > 0 &&
    uses.every((id) => {
      const mock = id.parent,
        calls = mock.parent,
        read = calls.parent;
      if (
        !ts.isPropertyAccessExpression(mock) ||
        mock.expression !== id ||
        mock.name.text !== "mock" ||
        !ts.isPropertyAccessExpression(calls) ||
        calls.name.text !== "calls" ||
        !ts.isPropertyAccessExpression(read)
      )
        return false;
      const outer = read.parent;
      if (read.name.text === "length")
        return (
          expected(read) ||
          (ts.isVariableDeclaration(outer) &&
            ts.isIdentifier(outer.name) &&
            outer.initializer === read &&
            !!(outer.parent.flags & ts.NodeFlags.Const)) ||
          (ts.isBinaryExpression(outer) &&
            outer.operatorToken.kind === ts.SyntaxKind.MinusToken &&
            outer.left === read &&
            ts.isIdentifier(outer.right) &&
            expected(outer))
        );
      return (
        read.name.text === "slice" &&
        ts.isCallExpression(outer) &&
        outer.expression === read &&
        outer.arguments.length <= 2 &&
        outer.arguments.every((a) => ts.isIdentifier(a) || ts.isNumericLiteral(a)) &&
        expected(outer)
      );
    })
  );
}

function permittedJest(n: ts.PropertyAccessExpression, all: ts.Node[], fixture: ts.Node[], flow:boolean, timers: ReadonlyMap<string, number>, observations: boolean | "jest-read-v5" | "jest-read-v6" | "jest-read-v7" = false) {
  const call = n.parent;
  if (!ts.isCallExpression(call) || call.expression !== n) return false;
  if (n.name.text === "fn") return true;
  if (!ts.findAncestor(call, p => ts.isCallExpression(p) && ts.isIdentifier(p.expression) &&
      ["test", "it"].includes(p.expression.text))) return tableResponse(call, fixture);
  const { timer } = flowTestCapabilities;
  if (n.name.text === timer.advance || (flow && n.name.text === timer.pending)) {
    if (n.questionDotToken || !["Each", "All"].some(frequency =>
        hasHook(fixture, "useFakeTimers", ["before" + frequency]) &&
        hasHook(fixture, "useRealTimers", ["after" + frequency]))) return false;
    return n.name.text === timer.pending ? timerObservation(call, observations==="jest-read-v7") : timerAdvance(call, all, timers);
  }
  if (n.name.text === "spyOn") return observer(call, all, fixture) || (flow && scopedClock(call, fixture, observations === "jest-read-v7"));
  if (n.name.text !== "mocked" || call.arguments.length !== 1) return false;
  const scoped = observations === "jest-read-v6" || observations === "jest-read-v7";
  if (flow && ((!scoped && callHistoryReader(call, fixture)) ||
      countObservation(call, fixture, all, observations === "jest-read-v7" ? "jest-read-v6" : observations, observations === "jest-read-v7") ||
      (observations && firstArguments(call, fixture, all, scoped, observations === "jest-read-v7")))) return true;
  const member = call.parent;
  if (!ts.isPropertyAccessExpression(member)) return false;
  if (flow && member.name.text === "mockReset") return calibrationCleanup(call, fixture);
  if (mockFactories.has(member.name.text)) return ts.isCallExpression(member.parent);
  if (scoped) return false;
  const calls = member.parent;
  if (member.name.text !== "mock" || !ts.isPropertyAccessExpression(calls) ||
      !["calls", "results", "instances"].includes(calls.name.text)) return false;
  const read = ts.isPropertyAccessExpression(calls.parent) && calls.parent.name.text === "length" ? calls.parent : calls;
  const expect = read.parent;
  return ts.isCallExpression(expect) && ts.isIdentifier(expect.expression) && expect.expression.text === "expect" &&
    expect.arguments.length === 1 && expect.arguments[0] === read;
}

// M4 appended tests may check a callback argument of an existing mock. Keep
// Function forbidden as a value everywhere else, including an escaped matcher.
function callbackArgument(id: ts.Identifier, all: ts.Node[], fixture: ts.Node[]) {
  const any = id.parent;
  if (!ts.isCallExpression(any) || any.questionDotToken || any.arguments.length !== 1 ||
      any.arguments[0] !== id || !ts.isPropertyAccessExpression(any.expression) ||
      any.expression.questionDotToken || any.expression.name.text !== "any" ||
      !ts.isIdentifier(any.expression.expression) || any.expression.expression.text !== "expect") return false;
  const check = any.parent;
  if (!ts.isCallExpression(check) || check.questionDotToken || !check.arguments.includes(any) ||
      !ts.isExpressionStatement(check.parent) || !ts.isPropertyAccessExpression(check.expression) ||
      check.expression.questionDotToken || check.expression.name.text !== "toHaveBeenCalledWith") return false;
  const assertion = check.expression.expression;
  if (!ts.isCallExpression(assertion) || assertion.questionDotToken || !ts.isIdentifier(assertion.expression) ||
      assertion.expression.text !== "expect" || assertion.arguments.length !== 1) return false;
  const mock = assertion.arguments[0]!;
  if (!ts.isIdentifier(mock) || !fixture.some(n => direct(n, "mocked") &&
      n.arguments[0]?.getText() === mock.text)) return false;
  const block = check.parent.parent;
  if (!ts.isBlock(block) || !(ts.isArrowFunction(block.parent) || ts.isFunctionExpression(block.parent))) return false;
  const fn = block.parent, test = fn.parent;
  if (!ts.isCallExpression(test) || !ts.isIdentifier(test.expression) ||
      !["it", "test"].includes(test.expression.text) || test.arguments[1] !== fn ||
      !ts.isExpressionStatement(test.parent) || !ts.isSourceFile(test.parent.parent)) return false;

  // Refuse local bindings, aliases and writes even if they precede the appended test.
  return [...fixture, ...all].every(n => {
    if (!ts.isIdentifier(n)) return true;
    const p = n.parent;
    if (n.text === "Function") return ts.isCallExpression(p) && p.arguments[0] === n &&
      ts.isPropertyAccessExpression(p.expression) && p.expression.getText() === "expect.any";
    if (n.text !== "expect") return true;
    if (ts.isCallExpression(p) && p.expression === n) return true;
    return ts.isPropertyAccessExpression(p) && p.expression === n &&
      ts.isCallExpression(p.parent) && p.parent.expression === p;
  });
}

function inspect(tree: ts.SourceFile, mode: "production" | "addition" | "caller", fixture: ts.Node[] = [], flow=false, timers=new Map<string, number>(), observations: boolean | "jest-read-v5" | "jest-read-v6" | "jest-read-v7" = false) {
  const issues: { code: string; text: string }[] = [], imports: string[] = [];
  const flag = (n: ts.Node, code: string) => issues.push({ code, text: n.getText(tree) });
  const all = nodes(tree);
  const locals = mode === "production" && observations === "jest-read-v7" ? localModuleNames(tree) : undefined;
  let cases = 0, assertions = 0;
  if (parseFailed(tree)) flag(tree, "syntax");
  for (const n of all) {
    if (ts.isImportDeclaration(n) || ts.isImportEqualsDeclaration(n) ||
        (ts.isExportDeclaration(n) && n.moduleSpecifier)) {
      imports.push(n.getText(tree));
      if (mode !== "production") flag(n, "module");
    }
    if (n.kind === ts.SyntaxKind.ImportKeyword) flag(n, "dynamic-import");
    if (ts.isIdentifier(n)) {
      const name = n.text, p = n.parent;
      const property = (ts.isPropertyAccessExpression(p) || ts.isPropertyAssignment(p)) && p.name === n;
      if (selectors.has(name) && !property) flag(n, "selection");
      if (forbidden.has(name) && !locals?.has(n) && !(mode === "caller" && name === "require") &&
          !(flow && mode === "addition" && name === "Function" && callbackArgument(n, all, fixture)))
        flag(n, "capability");
      if (mode !== "production" && !property && setup.has(name)) flag(n, "setup");
      if (!property && globals.has(name)) {
        if (!((ts.isCallExpression(p) || ts.isPropertyAccessExpression(p) || ts.isElementAccessExpression(p)) &&
            p.expression === n)) flag(n, "indirect-global");
      }
    }
    if (ts.isPropertyAccessExpression(n) || ts.isElementAccessExpression(n)) {
      const name = ts.isPropertyAccessExpression(n) ? n.name.text : literal(n.argumentExpression);
      const base = root(n.expression);
      if (mode === "addition" && observations === "jest-read-v7" && name === "mock" &&
          ts.isCallExpression(n.expression) && ts.isPropertyAccessExpression(n.expression.expression) &&
          n.expression.expression.name.text === "mocked" && !directMockReader(n.expression))
        flag(n, "jest-setup");
      if (name && modifiers.has(name)) flag(n, "selection");
      if (name && forbidden.has(name)) flag(n, "capability");
      if (globals.has(base) && name == null) flag(n, "dynamic-member");
      if (base === "jest" && ts.isIdentifier(n.expression) && mode !== "caller" &&
          !(mode === "addition" && ts.isPropertyAccessExpression(n) && permittedJest(n, all, fixture, flow, timers, observations)))
        flag(n, "jest-setup");
      if (base === "expect" && name && ["extend", "setState", "addEqualityTesters"].includes(name))
        flag(n, "expect-setup");
    }
    if (ts.isCallExpression(n)) {
      const fn = n.expression;
      if (["it", "test"].includes(root(fn)) && (ts.isIdentifier(fn) || ts.isCallExpression(fn))) cases++;
      if (ts.isIdentifier(fn) && fn.text === "expect") assertions++;
    }
  }
  if (mode !== "production" && (!cases || !assertions)) flag(tree, "no-behavioral-cases");
  return { issues, imports };
}

export function appendTests(original: string, tests: string) {
  return original + (original.endsWith("\n") ? "\n" : "\n\n") + tests.replace(/^(?:[ \t]*\r?\n)+/, "").trimEnd() + "\n";
}

export function checkFixture({ suite, original, tests }: Fixture, trustedCaller = false, flow=false, unit?: [ts.SourceFile, ts.SourceFile], observations: boolean | "jest-read-v5" | "jest-read-v6" | "jest-read-v7" = false) {
  const tree = file(suite, original);
  const timers = flow && unit ? timerConstants(tree, ...unit) : undefined;
  const issues = inspect(file(suite, tests), trustedCaller ? "caller" : "addition", nodes(tree), flow, timers, observations).issues.map(i => i.code);
  if (!original.trim() || parseFailed(tree) || parseFailed(file(suite, appendTests(original, tests)))) issues.push("fixture");
  if (/@ts-(?:ignore|nocheck|expect-error)|eslint-disable/.test(tests)) issues.push("suppression");
  return [...new Set(issues)];
}

// M4 alone can import a named API from another declared unit. Existing
// declarations may be removed if unused. Other new dependencies are refused.
function outsideUnits(path: string, imports: string[], peers: string[]) {
  if (!peers.length) return imports;
  return imports.filter(code => {
    const stmt=file(path,code).statements[0];
    if (!stmt || !ts.isImportDeclaration(stmt) || !ts.isStringLiteral(stmt.moduleSpecifier) ||
        !stmt.importClause?.namedBindings || !ts.isNamedImports(stmt.importClause.namedBindings) ||
        stmt.importClause.name || !stmt.moduleSpecifier.text.startsWith(".")) return true;
    const key=posix.join(posix.dirname(path),stmt.moduleSpecifier.text);
    return !peers.some(p=>p.replace(/\.[jt]sx?$/,"") === key);
  });
}

export function checkNativeDraft(target: Target, fixture: Fixture, source: string, peers: string[] = [], observations: boolean | "jest-read-v5" | "jest-read-v6" | "jest-read-v7" = false) {
  const original = file(target.path, target.original), candidate = file(target.path, source);
  const issues = checkFixture(fixture, false, peers.length > 0, [original, candidate], observations);
  return [...new Set([...issues, ...productionIssues(target, source, peers, original, candidate, observations === "jest-read-v7")])];
}

export function productionIssues(target: Target, source: string, peers: string[], original = file(target.path, target.original), candidate = file(target.path, source), semantic = false) {
  const issues: string[] = [];
  const scan = (tree: ts.SourceFile) => inspect(tree, "production", [], false, undefined, semantic ? "jest-read-v7" : false);
  const before = scan(original);
  const after = scan(candidate);
  const allowed = outsideUnits(target.path, before.imports, peers);
  const requested = outsideUnits(target.path, after.imports, peers);
  if (peers.length ? requested.some(code=>!allowed.includes(code)) : !isDeepStrictEqual(allowed, requested))
    issues.push("imports-changed");
  if (!source.trim() || source === target.original) issues.push("unchanged");
  for (const hit of after.issues) {
    const i = before.issues.findIndex(h => h.code === hit.code && h.text === hit.text);
    if (i < 0 || hit.code === "syntax") issues.push(hit.code);
    else before.issues.splice(i, 1);
  }
  return [...new Set(issues)];
}

// Host-owned inputs only. No candidate or generated feedback is required here.
export function preflightNativeInputs(input: FixedInputs) {
  const issues: string[] = [];
  const { target, reference: suite, fixture: original, independent, published, locked } = input;
  if (!target.path.trim() || !target.original.trim() || !suite.trim() || target.path === suite ||
      parseFailed(file(target.path, target.original))) issues.push("target/invalid");
  const add = (role: string, errors: string[]) => issues.push(...errors.map(e => role + "/" + e));
  add("independent", checkFixture({ suite, original, tests: independent }));
  if (published !== undefined) {
    add("public", checkFixture({ suite, original, tests: published }));
    if (published.trim() === independent.trim()) issues.push("public/shared-probe");
  }
  if (locked) {
    if (!published || published !== locked.tests || locked.meta.source !== target.path ||
        locked.meta.test !== suite || !isDeepStrictEqual(locked.meta.suites, [suite]) || !locked.meta.chain.trim())
      issues.push("locked/identity");
    add("locked", checkNativeDraft(target, { suite, original, tests: locked.tests }, locked.source));
  }
  for (const caller of input.callers ?? []) {
    if (sha256(caller.tests) !== caller.digest) issues.push("caller/digest");
    else add("caller", checkFixture(caller, true));
  }
  return { ready: issues.length === 0, issues };
}
