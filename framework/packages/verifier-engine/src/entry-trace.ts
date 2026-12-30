import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import type { Node, SourceFile, JsxAttribute } from "typescript";
import { EntryTraceSchema, type ChangePlan, type EntryBinding, type EntryTrace } from "@client-agent-os/core-types";
import { select } from "./page-context.js";
import { git, regularFile } from "./project-snapshot.js";
import { sha256 } from "./manifest.js";

const require = createRequire(import.meta.url);
type Target = Pick<ChangePlan, "appDir" | "testRoot" | "source" | "symbol">;

function ancestors(n: Node) {
  const parents: Node[] = [];
  for (let p = n.parent; p; p = p.parent) parents.push(p);
  return parents;
}

// Parse only tracked TSX candidates. Confirm the relative import, local alias and JSX event in the AST.
export function traceEntryRoutes(repo: string, target: Target, binding?: EntryBinding): EntryTrace {
  const ts = require("typescript") as typeof import("typescript");
  const files = git(repo, "ls-files", "-z", "--", join(target.appDir, target.testRoot))
    .toString().split("\0").filter(f => f.endsWith(".tsx") && !/\/__(tests|mocks)__\/|\.(spec|test)\./.test(f));
  const trace: EntryTrace = { routes: [], hosts: [] };
  const app = join(repo, target.appDir);
  const cache = new Map<string, SourceFile>();
  function candidates(name: string, visit: (file: SourceFile) => void) {
    for (const path of files) {
      const source = path.slice(target.appDir.length + 1);
      let file = cache.get(source);
      if (!file) {
        const text = regularFile(app, source, 2 * 1024 * 1024).toString();
        if (!text.includes(name)) continue;
        file = ts.createSourceFile(source, text, ts.ScriptTarget.Latest, true);
        cache.set(source, file);
      }
      if (file.text.includes(name)) visit(file);
    }
  }
  function imports(file: SourceFile, source: string, name: string) {
    const names = new Set<string>();
    for (const stmt of file.statements) {
      if (!ts.isImportDeclaration(stmt) || !ts.isStringLiteral(stmt.moduleSpecifier) || stmt.importClause?.isTypeOnly ||
          !stmt.moduleSpecifier.text.startsWith(".") ||
          join(dirname(file.fileName), stmt.moduleSpecifier.text) !== source.replace(/\.tsx?$/, "")) continue;
      const bindings = stmt.importClause?.namedBindings;
      if (bindings && ts.isNamedImports(bindings)) for (const item of bindings.elements)
        if (!item.isTypeOnly && (item.propertyName ?? item.name).text === name) names.add(item.name.text);
    }
    return names;
  }
  const line = (file: SourceFile, n: Node) => file.getLineAndCharacterOfPosition(n.getStart(file)).line + 1;
  const component = (n: Node) => ancestors(n).find(ts.isFunctionDeclaration);
  function visitAll(root: Node, fn: (node: Node) => void) {
    const walk = (n: Node) => { fn(n); ts.forEachChild(n, walk); };
    walk(root);
  }
  function eventOwner(attr: JsxAttribute) {
    const parent = attr.parent.parent;
    const control = attr.parent.properties.find(p => ts.isJsxAttribute(p) && p.name.getText() === "testID") ??
      attr.parent.properties.find(p => ts.isJsxAttribute(p) && p.name.getText() === "accessibilityLabel");
    if (!control) throw Error("入口控件缺少可定位属性");
    return parent.tagName.getText() + " " + control.getText().replace(/\s+/g, " ");
  }
  // A different path from callbacks: a memoized value feeds a specific prop of a default import.
  if (binding) {
    const { via, prop, component: destination } = binding;
    const read = (source: string) => {
      if (!source.startsWith(target.testRoot + "/") || !/\.tsx?$/.test(source) ||
          !git(repo, "ls-files", "-z", "--", join(target.appDir, source)).length)
        throw Error("属性链路必须位于已跟踪的业务源码中");
      return regularFile(app, source, 2 * 1024 * 1024).toString();
    };
    const view = ts.createSourceFile(destination, read(destination), ts.ScriptTarget.Latest, true);
    const child = view.statements.find(n => ts.isFunctionDeclaration(n) && n.modifiers?.some(
      m => m.kind === ts.SyntaxKind.DefaultKeyword));
    if (!child || !ts.isFunctionDeclaration(child) || !child.name) throw Error("属性目标必须是具名默认组件");
    trace.hosts.push({ source: destination, component: child.name.text, line: line(view, child), sha256: sha256(view.text) });
    if (via) {
      const bridge = ts.createSourceFile(via.source, read(via.source), ts.ScriptTarget.Latest, true);
      const inner = imports(bridge, target.source, target.symbol);
      const links: Node[] = [];
      visitAll(bridge, n => {
        if (!ts.isCallExpression(n) || !ts.isIdentifier(n.expression) || !inner.has(n.expression.text)) return;
        const fn = component(n);
        if (fn?.name?.text === via.symbol && fn.modifiers?.some(m => m.kind === ts.SyntaxKind.ExportKeyword) &&
            n.arguments.length && ancestors(n).some(ts.isReturnStatement)) links.push(n);
      });
      if (links.length !== 1) throw Error("中间函数未唯一关联到业务调用");
      trace.hosts.push({ source: via.source, component: via.symbol, line: line(bridge, links[0]!), sha256: sha256(bridge.text) });
    }
    for (const factory of [target, ...(via ? [via] : [])]) {
      const start = trace.routes.length;
      candidates(factory.symbol, file => {
        const methods = imports(file, factory.source, factory.symbol);
        const views = new Set<string>();
        for (const n of file.statements) if (ts.isImportDeclaration(n) && ts.isStringLiteral(n.moduleSpecifier) &&
            n.importClause?.name && !n.importClause.isTypeOnly &&
            join(dirname(file.fileName), n.moduleSpecifier.text) === destination.replace(/\.tsx$/, ""))
          views.add(n.importClause.name.text);
        if (!methods.size || !views.size) return;
        visitAll(file, call => {
          if (!ts.isCallExpression(call) || !ts.isIdentifier(call.expression) || !methods.has(call.expression.text) ||
              !call.arguments.length) return;
          const fn = component(call);
          const memo = call.parent.parent;
          const decl = memo.parent;
          if (!fn?.name || !ts.isArrowFunction(call.parent) || call.parent.body !== call ||
              !ts.isCallExpression(memo) || memo.expression.getText() !== "useMemo" || memo.arguments[0] !== call.parent ||
              !ts.isVariableDeclaration(decl) || !ts.isIdentifier(decl.name)) throw Error("无法确认属性值的来源");
          const matched: JsxAttribute[] = [];
          visitAll(fn, n => {
            if (!ts.isJsxAttribute(n) || n.name.getText() !== prop || component(n) !== fn ||
                !views.has(n.parent.parent.tagName.getText())) return;
            const init = n.initializer;
            if (init && ts.isJsxExpression(init) && init.expression && ts.isIdentifier(init.expression) &&
                init.expression.text === decl.name.getText()) matched.push(n);
          });
          if (matched.length !== 1) throw Error("无法唯一定位目标组件属性");
          const attr = matched[0]!;
          trace.routes.push({ source: file.fileName, component: fn.name.text, line: line(file, call),
            handler: factory.symbol, control: attr.getText(), event: "render" + fn.name.text,
            eventLine: line(file, attr), sha256: sha256(file.text) });
        });
      });
      if (trace.routes.length === start) throw Error("未发现可验证的属性入口");
    }
    if (new Set(trace.routes.map(r => r.event)).size !== trace.routes.length) throw Error("存在同名属性入口");
    return EntryTraceSchema.parse(trace);
  }
  candidates(target.symbol, file => {
    const names = imports(file, target.source, target.symbol);
    if (!names.size) return;
    visitAll(file, call => {
      if (!ts.isCallExpression(call) || !ts.isIdentifier(call.expression) || !names.has(call.expression.text)) return;
      const owner = component(call);
      if (!owner?.name) throw Error("调用点缺少可识别的组件");
      const base = { component: owner.name.text, source: file.fileName, line: line(file, call), sha256: sha256(file.text) };
      const parents = ancestors(call);
      const cleanup = parents.find(n => ts.isCallExpression(n) && n.expression.getText() === "useEffect" &&
        n.arguments[0] && ts.isArrowFunction(n.arguments[0]) && ts.isArrowFunction(n.arguments[0].body) &&
        parents.includes(n.arguments[0].body));
      if (cleanup) {
        trace.routes.push({ ...base, handler: "useEffect", event: "unmount", control: "cleanup", eventLine: line(file, cleanup) });
        return;
      }
      const handler = parents.find(n => ts.isVariableDeclaration(n) && n.initializer && ts.isArrowFunction(n.initializer));
      const name = handler && ts.isVariableDeclaration(handler) ? handler.name.getText() : undefined;
      const count = trace.routes.length;
      visitAll(owner, attr => {
        if (!ts.isJsxAttribute(attr) || component(attr) !== owner || !/^on[A-Z]/.test(attr.name.getText())) return;
        const init = attr.initializer;
        if (!init || !ts.isJsxExpression(init) || !init.expression) return;
        let linked = parents.includes(attr) || !!name && ts.isIdentifier(init.expression) && init.expression.text === name;
        if (name) visitAll(init.expression, n => {
          if (ts.isCallExpression(n) && ts.isIdentifier(n.expression) && n.expression.text === name) linked = true;
        });
        if (linked) trace.routes.push({ ...base, handler: name ?? "inline", event: attr.name.getText(),
          eventLine: line(file, attr), control: eventOwner(attr) });
      });
      if (trace.routes.length === count) throw Error("无法将直接调用关联到入口事件 · " + base.source);
    });
  });
  const components = new Map(trace.routes.map(r => [r.component, r.source]));
  for (const [name, path] of components) candidates(name, file => {
    const names = imports(file, path, name);
    if (file.fileName === path) names.add(name);
    if (names.size) visitAll(file, n => {
      if ((ts.isJsxOpeningElement(n) || ts.isJsxSelfClosingElement(n)) && names.has(n.tagName.getText()))
        trace.hosts.push({ component: name, source: file.fileName, line: line(file, n), sha256: sha256(file.text) });
    });
  });
  if (!trace.routes.length || new Set(trace.routes.map(r => r.event)).size !== trace.routes.length)
    throw Error("缺少可追踪的入口或存在同名事件，需要细分场景");
  return EntryTraceSchema.parse(trace);
}

// Supply bounded context from the traced locations instead of just the changed function.
export function entryContext(repo: string, p: Target & Pick<ChangePlan, "entry">, trace: EntryTrace) {
  const seen = new Set<string>();
  const result = trace.routes.flatMap(r => [r.line, r.eventLine].flatMap(line => {
    const key = r.source + "#" + line;
    if (seen.has(key)) return [];
    seen.add(key);
    const bytes = regularFile(join(repo, p.appDir), r.source, 2 * 1024 * 1024);
    if (sha256(bytes) !== r.sha256) throw Error("调用链源码已变化");
    return [{ source: r.source, line, excerpt: bytes.toString().split("\n").slice(Math.max(0, line - 7), line + 10)
      .join("\n").slice(0, 1600) }];
  }));
  if (p.entry?.discovered) {
    // Include direct local helpers from the frozen source so the reviewer can
    // inspect ordering and deduplication independently of the proposed edit.
    const ts = require("typescript") as typeof import("typescript");
    const bytes = regularFile(join(repo, p.appDir), p.source, 512 * 1024);
    const file = ts.createSourceFile(p.source, bytes.toString(), ts.ScriptTarget.Latest, true);
    const declarations = file.statements.filter(ts.isFunctionDeclaration);
    const subject = declarations.find(f => f.name?.text === p.symbol);
    const calls = new Set(subject ? select(subject, ts.isCallExpression).map(n => n.expression.getText()) : []);
    for (const helper of declarations.filter(f => f !== subject && f.name && calls.has(f.name.text)).slice(0, 3)) {
      if (helper.getWidth() <= 1600)
        result.push({ source: p.source, line: file.getLineAndCharacterOfPosition(helper.getStart()).line + 1, excerpt: helper.getText() });
    }
  }
  return result;
}
