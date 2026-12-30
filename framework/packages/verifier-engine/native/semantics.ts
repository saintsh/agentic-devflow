import ts from "typescript";
import {clockCleanups} from "./clock-contract.js";
import type { NativeFlow } from "@client-agent-os/core-types";
import { testReaders } from "./call-count.js";

type Hints = NonNullable<NativeFlow["units"][number]["semantics"]>;
const parse = (text: string) => ts.createSourceFile("/unit.ts", text, ts.ScriptTarget.Latest, true);
const list = (names: Set<string>) =>
  [...names]
    .filter((n) => /^[A-Za-z_$][\w$]{0,119}$/.test(n))
    .sort()
    .slice(0, 64);

function arrayKind(t: ts.TypeNode | undefined) {
  if (!t) return;
  let item = ts.isArrayTypeNode(t)
    ? t.elementType
    : ts.isTypeReferenceNode(t) && ["Array", "ReadonlyArray"].includes(t.typeName.getText())
    ? t.typeArguments?.[0]
    : undefined;
  while (item && ts.isParenthesizedTypeNode(item)) item = item.type;
  if (!item) return;
  if (ts.isFunctionTypeNode(item)) return "callbacks";
  if (
    ts.isTypeLiteralNode(item) &&
    item.members.some(
      (m) =>
        m.name?.getText() === "run" &&
        (ts.isMethodSignature(m) || (ts.isPropertySignature(m) && m.type && ts.isFunctionTypeNode(m.type)))
    )
  )
    return "jobs";
}

// Extract identifiers, never error text, fixture contents or arbitrary expressions.
// These are review hints. They do not grant any new test reader privileges.
export function semanticHints(source: string, suite: string): Hints {
  const sync = new Set<string>(),
    queues = { callbacks: new Set<string>(), jobs: new Set<string>() };
  function visit(node: ts.Node) {
    if (ts.isThrowStatement(node)) {
      let fn: ts.Node | undefined = node.parent;
      while (fn && !ts.isFunctionLike(fn)) fn = fn.parent;
      if (
        fn &&
        (ts.isMethodDeclaration(fn) ||
          ts.isFunctionDeclaration(fn) ||
          ts.isArrowFunction(fn) ||
          ts.isFunctionExpression(fn)) &&
        !fn.asteriskToken &&
        !ts.getModifiers(fn)?.some((m) => m.kind === ts.SyntaxKind.AsyncKeyword)
      ) {
        const name = fn.name ?? (ts.isVariableDeclaration(fn.parent) ? fn.parent.name : undefined);
        if (name && ts.isIdentifier(name)) sync.add(name.text);
      }
    }
    ts.forEachChild(node, visit);
  }
  function find(node: ts.Node) {
    if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name)) {
      const kind = arrayKind(node.type);
      if (kind) queues[kind].add(node.name.text);
    }
    ts.forEachChild(node, find);
  }
  visit(parse(source));
  find(parse(suite));
  // Separate test blocks can use the same name for incompatible shapes.
  for (const n of queues.jobs)
    if (queues.callbacks.has(n)) {
      queues.jobs.delete(n);
      queues.callbacks.delete(n);
    }
  const eligible = new Set(testReaders(suite).callCounters);
  const setupAliases = eligible.size ? parse(suite).statements.flatMap(s => {
    if (!ts.isVariableStatement(s) || !(s.declarationList.flags & ts.NodeFlags.Const)) return [];
    return s.declarationList.declarations.flatMap(d => {
      const init = d.initializer;
      if (!ts.isIdentifier(d.name) || !/^[A-Za-z_$][\w$]{0,119}$/.test(d.name.text) ||
          !init || !ts.isAsExpression(init) || !ts.isIdentifier(init.expression) ||
          !eligible.has(init.expression.text) || !ts.isTypeReferenceNode(init.type) ||
          init.type.typeName.getText() !== "jest.MockedFunction" || init.type.typeArguments?.length !== 1) return [];
      const arg = init.type.typeArguments[0]!;
      return ts.isTypeQueryNode(arg) && ts.isIdentifier(arg.exprName) && arg.exprName.text === init.expression.text
        ? [{subject: init.expression.text, alias: d.name.text}] : [];
    });
  }).slice(0,64) : [];
  const cleanups = clockCleanups(parse(suite));
  return { ...(cleanups.length ? {clockCleanups:cleanups} : {}), syncThrows: list(sync), callbacks: list(queues.callbacks), jobs: list(queues.jobs),
    ...(setupAliases.length ? {setupAliases} : {}) };
}

// Resolve lexical bindings in a closed, single-file program. Do not load a
// tsconfig, ambient types, libraries or dependencies from the host filesystem.
function checkerFor(tree: ts.SourceFile) {
  const options: ts.CompilerOptions = { noLib: true, noResolve: true, types: [], noEmit: true };
  const host: ts.CompilerHost = {
    ...ts.createCompilerHost(options),
    getSourceFile: (path) => (path === tree.fileName ? tree : undefined),
    fileExists: (path) => path === tree.fileName,
    readFile: (path) => (path === tree.fileName ? tree.text : undefined),
  };
  return ts.createProgram([tree.fileName], options, host).getTypeChecker();
}
export function localModuleNames(tree: ts.SourceFile) {
  const local = new Set<ts.Identifier>();
  if (!tree.text.includes("module") && !tree.text.includes("\\u")) return local;
  const checker = checkerFor(tree);
  function visit(node: ts.Node) {
    if (ts.isIdentifier(node) && node.text === "module") {
      const declarations = checker.getSymbolAtLocation(node)?.declarations;
      if (declarations?.length === 1) {
        const d = declarations[0]!;
        if (
          (ts.isParameter(d) || ts.isVariableDeclaration(d)) &&
          ts.isIdentifier(d.name) &&
          d.getSourceFile() === tree &&
          !(ts.getCombinedModifierFlags(d) & ts.ModifierFlags.Ambient) &&
          !(ts.isVariableDeclaration(d) && !d.initializer) &&
          !(ts.isShorthandPropertyAssignment(node.parent) || ts.isExportSpecifier(node.parent))
        )
          local.add(node);
      }
    }
    ts.forEachChild(node, visit);
  }
  visit(tree);
  return local;
}

// Localize a failed generated assertion to its actual unit and signature.
// This refines the existing error report without accepting an invalid draft.
export function submissionHints(
  units: NativeFlow["units"],
  files: { tests: string }[],
  check: {
    staticChecks?: string[];
    original?: { suite: string; method: string; kind: string }[];
  }
) {
  const messages = new Set<string>();
  for (const [i, u] of units.entries()) {
    if (!u.semantics) continue;
    const errors = check.staticChecks?.filter((s) => s.startsWith("RN/" + u.test + ":")) ?? [];
    const runtime = check.original?.filter((r) => r.suite === u.test && r.kind === "runtime") ?? [];
    if (!errors.length && !runtime.length) continue;
    const tree = parse(files[i]!.tests);
    for (const s of errors) if (/:TS(?:2339|2349|2551)$/.test(s)) messages.add(u.test + ":test-call-shape");
    function visit(n: ts.Node) {
      if (
        ts.isCallExpression(n) &&
        ts.isIdentifier(n.expression) &&
        u.semantics!.syncThrows.includes(n.expression.text)
      ) {
        let anchor: ts.Node | undefined = n.parent;
        while (anchor && !ts.isSourceFile(anchor)) {
          if (
            ts.isCallExpression(anchor) &&
            ts.isIdentifier(anchor.expression) &&
            ["it", "test"].includes(anchor.expression.text)
          ) {
            const title = anchor.arguments[0];
            if (title && ts.isStringLiteralLike(title) && runtime.some((r) => r.method === title.text))
              messages.add(u.test + ":check-sync-throw:" + n.expression.text);
            break;
          }
          anchor = anchor.parent;
        }
      }
      ts.forEachChild(n, visit);
    }
    visit(tree);
  }
  return [...messages].sort();
}
