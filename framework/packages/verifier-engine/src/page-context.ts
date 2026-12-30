import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import type { Node, SourceFile, FunctionDeclaration } from "typescript";
import { EntryTraceSchema, type AutoEntryMission } from "@client-agent-os/core-types";
import { git, regularFile } from "./project-snapshot.js";
import { sha256 } from "./manifest.js";

const require = createRequire(import.meta.url);
export const parser = () => require("typescript") as typeof import("typescript");
export function select<T extends Node>(root: Node, guard: (node: Node) => node is T) {
  const ts = parser(), matches: T[] = [];
  function visit(n: Node) {
    if (guard(n)) matches.push(n);
    ts.forEachChild(n, visit);
  }
  visit(root);
  return matches;
}
export function one<T>(items: readonly T[], what: string): T {
  if (items.length !== 1) throw Error("需要唯一的" + what);
  return items[0]!;
}

export function namedImports(file: SourceFile) {
  const ts = parser();
  return file.statements.filter(ts.isImportDeclaration).flatMap(stmt => {
    const bindings = stmt.importClause?.namedBindings;
    if (!ts.isStringLiteral(stmt.moduleSpecifier) || !stmt.moduleSpecifier.text.startsWith(".") ||
        !bindings || !ts.isNamedImports(bindings)) return [];
    const spec = stmt.moduleSpecifier.text;
    return bindings.elements.flatMap(e => e.propertyName ? [] : [{
      spec, path: join(dirname(file.fileName), spec) + ".ts",
      name: e.name.text, type: !!stmt.importClause?.isTypeOnly || e.isTypeOnly,
    }]);
  });
}

const line = (n: Node) => n.getSourceFile().getLineAndCharacterOfPosition(n.getStart()).line + 1;
function calls(root: Node, name: string) {
  const ts = parser();
  return select(root, ts.isCallExpression).filter(c => ts.isIdentifier(c.expression) && c.expression.text === name);
}

function exported(file: SourceFile, name: string) {
  const ts = parser();
  return file.statements.filter(ts.isFunctionDeclaration).filter(f => f.name?.text === name && f.body &&
    f.modifiers?.some(m => m.kind === ts.SyntaxKind.ExportKeyword));
}

// The test co-located with a hook must import it directly. Read only tracked inputs;
// the subject always comes from HEAD, including after the candidate is applied.
export function discoverPage(repo: string, m: AutoEntryMission) {
  const ts = parser();
  const path = (f: string) => join(m.appDir, f);
  if (!m.test.endsWith(".test.tsx") || !m.requirement.endsWith(".md") ||
      m.source.includes("/__") || /\.(test|spec|d)\./.test(m.source)) throw Error("自动分页适配需要业务源码及同目录 TSX 测试");
  const tracked = new Set(git(repo, "ls-files", "-z", "--", path(m.testRoot)).toString().split("\0"));
  function read(name: string) {
    if (!tracked.has(path(name))) throw Error("未跟踪的适配输入");
    const bytes = regularFile(repo, path(name), 512 * 1024);
    if (!git(repo, "show", m.head + ":" + path(name)).equals(bytes)) throw Error("适配输入偏离 HEAD");
    return ts.createSourceFile(name, bytes.toString(), ts.ScriptTarget.Latest, true);
  }
  if (!tracked.has(path(m.source)) || !git(repo, "show", m.head + ":" + path(m.requirement))
      .equals(regularFile(repo, path(m.requirement), 512 * 1024))) throw Error("缺少已跟踪的需求依据或目标函数");
  const base = git(repo, "show", m.head + ":" + path(m.source)).toString();
  const fn = one(exported(ts.createSourceFile(m.source, base, ts.ScriptTarget.Latest, true), m.symbol), "合并函数");
  const args = fn.parameters.map(p => p.name.getText());
  if (args.length !== 2 || args[0] === args[1] || !fn.type || !ts.isArrayTypeNode(fn.type) ||
      fn.parameters.some(p => !ts.isIdentifier(p.name) || p.initializer || p.dotDotDotToken ||
        p.type?.getText() !== fn.type!.getText()) || fn.getWidth() > 9000)
    throw Error("需要同类型双数组合并函数");
  const options = m.suites.filter(f => tracked.has(path(f)) && f.endsWith(".test.tsx") && dirname(f) === dirname(m.test)).flatMap(test => {
    const fixture = read(test);
    return namedImports(fixture).flatMap(imp => {
      if (imp.type || !/^use[A-Z]/.test(imp.name) || !tracked.has(path(imp.path))) return [];
      const file = read(imp.path);
      if (!namedImports(file).some(i => !i.type && i.name === m.symbol && i.path === m.source)) return [];
      return exported(file, imp.name).flatMap(hook => calls(hook, m.symbol).map(call => ({ fixture, file, hook, call, imp })));
    });
  });
  const found = one(options, "可追踪的分页 Hook 和参考测试");
  const { file, fixture, hook, call, imp } = found;
  const decl = one(select(hook, ts.isVariableDeclaration).filter(v => v.initializer &&
    ts.isCallExpression(v.initializer) && v.initializer.expression.getText() === "useCallback" &&
    v.initializer.pos < call.pos && v.end >= call.end), "分页回调");
  const action = decl.name.getText();
  const api = namedImports(file).filter(i => !i.type && calls(decl, i.name).length &&
    namedImports(fixture).some(f => !f.type && f.path === i.path && f.name === i.name));
  const list = one(api, "被参考测试模拟的分页接口");
  if (!tracked.has(path(list.path)) || list.path === m.source || list.path === file.fileName ||
      /\/__|\.(test|spec|d)\./.test(list.path)) throw Error("缺少可模拟的独立业务接口");
  const event = "action" + action[0]!.toUpperCase() + action.slice(1);
  const trace = EntryTraceSchema.parse({
    routes: [{ component: imp.name, handler: action, source: file.fileName, sha256: sha256(file.text),
      event, control: "actions." + action, line: line(call), eventLine: line(decl) }],
    hosts: hosts(repo, m, hook, read),
  });
  const result = hook.body!.statements.at(-1);
  if (!result || !ts.isReturnStatement(result) || !result.expression || !ts.isObjectLiteralExpression(result.expression))
    throw Error("需要直接导出状态与操作的查询 Hook");
  const hookResult = result.expression;
  const reference = { path: fixture.fileName, sha256: sha256(fixture.text) };
  const properties = new Set(select(fn, ts.isPropertyAccessExpression).map(p => p.name.text));
  if (decl.getWidth() > 9000 || result.getWidth() > 4000) throw Error("分页上下文超限");
  const context = { title: m.title, scenario: m.scenario, original: fn.getText(),
    hook: imp.name, action, list: list.name, callback: decl.getText(), result: result.getText(),
    reference: fixture.text.slice(0, 5500) };
  const variant = (body: string) => base.slice(0, fn.body!.getStart()) + "{ " + body + " }" + base.slice(fn.end);
  return { fixture, imp, list, properties, hookResult, event, reference, context, trace, base,
    dropPage: variant("return " + args[0] + ";"),
    appendAll: variant("return [..." + args[0] + ", ..." + args[1] + "];") };
}
export type PageContext = ReturnType<typeof discoverPage>;

// These are direct static callers only. They are never counted as rendered screens.
function hosts(repo: string, m: AutoEntryMission, root: FunctionDeclaration, read: (name: string) => SourceFile) {
  const ts = parser();
  const rows: { component: string; source: string; line: number; sha256: string }[] = [];
  function walk(fn: FunctionDeclaration, depth: number) {
    const name = fn.name!.text;
    const hits = git(repo, "grep", "-lz", "-F", "-e", name, "--", join(m.appDir, m.testRoot)).toString().split("\0");
    for (const path of hits.filter(p => /\.tsx?$/.test(p) && !/\/__|\.(spec|test|d)\./.test(p))) {
      const file = read(path.slice(m.appDir.length + 1));
      if (!namedImports(file).some(i => !i.type && i.path === fn.getSourceFile().fileName && i.name === name)) continue;
      for (const call of calls(file, name)) {
        rows.push({ source: file.fileName, line: line(call), component: name, sha256: sha256(file.text) });
        if (!depth) for (const owner of file.statements.filter(ts.isFunctionDeclaration)) {
          if (owner.name && /^use[A-Z]/.test(owner.name.text) && owner.pos < call.pos && owner.end >= call.end)
            walk(owner, depth + 1);
        }
      }
    }
  }
  walk(root, 0);
  return rows;
}
