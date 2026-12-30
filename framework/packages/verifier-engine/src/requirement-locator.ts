import { basename, dirname, join } from "node:path";
import type { CallExpression, FunctionDeclaration, SourceFile } from "typescript";
import {
  DeliveryRequestSchema, DiscoverySchema, EntryTraceSchema, LookupSchema, SelectionSchema,
  type AutoEntryMission, type Discovery,
} from "@client-agent-os/core-types";
import { digest, sha256 } from "./manifest.js";
import { namedImports, parser, select } from "./page-context.js";
import { git, regularFile } from "./project-snapshot.js";

const appDir = "apps/reference";
const testRoot = "RN";
const testPattern = /\/__tests__\/[^/]+\.test\.[jt]sx?$/;
const line = (n: import("typescript").Node) => n.getSourceFile().getLineAndCharacterOfPosition(n.getStart()).line + 1;

export function rankPaths(paths: string[], terms: string[], limit: number) {
  const score = (s: string) => terms.filter(t => s.toLowerCase().includes(t)).length;
  return paths.map(path => ({ path, weight: score(path) + 2 * score(basename(path)) }))
    .filter(c => c.weight > 0).sort((a, b) => b.weight - a.weight || a.path.localeCompare(b.path, "en"))
    .slice(0, limit).map(c => c.path);
}

function graph(root: string, head: string) {
  const ts = parser();
  const files = git(root, "ls-tree", "-r", "--name-only", "-z", head, "--", appDir + "/RN", appDir + "/docs")
    .toString().split("\0").filter(Boolean).map(s => s.slice(appDir.length + 1));
  const tracked = new Set(files);
  const parsed = new Map<string, SourceFile>();
  function read(name: string) {
    if (!tracked.has(name)) throw Error("入口必须属于当前工程版本");
    const known = parsed.get(name);
    if (known) return known;
    const text = git(root, "show", head + ":" + join(appDir, name));
    if (text.length > 512 * 1024) throw Error("入口上下文超限");
    const file = ts.createSourceFile(name, text.toString(), ts.ScriptTarget.Latest, true);
    parsed.set(name, file);
    return file;
  }
  function exported(file: SourceFile, symbol: string) {
    const rows = file.statements.filter(ts.isFunctionDeclaration).filter(f => f.name?.text === symbol &&
      f.body && f.modifiers?.some(m => m.kind === ts.SyntaxKind.ExportKeyword));
    if (rows.length === 1) return rows[0];
  }
  const hook = (s: string) => /^use[A-Z]/.test(s);
  const imports = (file: SourceFile) => namedImports(file).filter(i => !i.type && tracked.has(i.path) &&
    i.path.startsWith("RN/") && !/\/__|\.(spec|test|d)\./.test(i.path));
  function calls(fn: FunctionDeclaration, symbol: string) {
    return select(fn, ts.isCallExpression).filter(n => ts.isIdentifier(n.expression) && n.expression.text === symbol);
  }
  function routes(reference: string) {
    const fixture = read(reference);
    const found: Array<{
      reference: string; hook: string; links: Discovery["links"]; owner: string; handler: string;
      eventLine: number; line: number; source: string; symbol: string; callSites: number;
      start: number; end: number; original: string; callback: string;
    }> = [];
    function follow(file: SourceFile, fn: FunctionDeclaration, links: Discovery["links"]) {
      if (links.length > 3 || !fn.body) return;
      const declarations = select(fn, ts.isVariableDeclaration);
      const returned = fn.body.statements.at(-1);
      if (!returned || !ts.isReturnStatement(returned)) return;
      const linksByName = imports(file);
      function resolve(call: CallExpression) {
        const matches = declarations.filter(d => d.initializer && ts.isCallExpression(d.initializer) &&
          d.initializer.expression.getText() === "useCallback" && d.pos < call.pos && d.end >= call.end);
        return matches.length === 1 ? matches[0] : undefined;
      }
      for (const imp of linksByName) {
        const usages = calls(fn, imp.name);
        if (!usages.length) continue;
        if (hook(imp.name)) {
          if (links.length >= 3 || links.some(l => l.source === imp.path) || usages.length !== 1) continue;
          const sub = read(imp.path), child = exported(sub, imp.name);
          if (child) follow(sub, child, [...links, {
            source: imp.path, symbol: imp.name, sha256: sha256(sub.text), line: line(usages[0]!),
          }]);
          continue;
        }
        if (/\/(api|native|storage|analytics)\//.test(imp.path)) continue;
        for (const call of usages) {
          const action = resolve(call);
          if (!action || !ts.isIdentifier(action.name) || !/^[a-z]\w*$/.test(action.name.text) ||
              usages.filter(c => resolve(c) === action).length !== 1) continue;
          const handler = action.name.text;
          if (!select(returned, ts.isIdentifier).some(n => n.text === handler) ||
              !select(fixture, ts.isPropertyAccessExpression).some(n => n.name.text === handler)) continue;
          const subject = exported(read(imp.path), imp.name);
          if (!subject?.body || subject.getWidth() > 7800 || !subject.type || subject.modifiers?.some(m => m.kind === ts.SyntaxKind.AsyncKeyword)) continue;
          found.push({ reference, hook: links[0]!.symbol, owner: fn.name!.text, links, handler, eventLine: line(action),
            source: imp.path, symbol: imp.name, callSites: usages.length, line: line(call),
            start: subject.body.getStart(), end: subject.end, original: subject.getText(), callback: action.getText() });
        }
      }
    }
    for (const imp of imports(fixture).filter(i => hook(i.name))) {
      const file = read(imp.path), fn = exported(file, imp.name);
      const invoked = select(fixture, ts.isCallExpression).find(c => c.expression.getText() === imp.name);
      if (fn && invoked) follow(file, fn, [{ symbol: imp.name, source: imp.path, sha256: sha256(file.text), line: line(invoked) }]);
    }
    return found;
  }
  return { files, read, routes };
}

// Use only the immutable tree for ranking. Rebuild the catalog from the signed
// search terms during verification, even if an applied candidate is present.
export function routeCatalog(repo: string, input: unknown, search: unknown) {
  const request = DeliveryRequestSchema.parse(input), lookup = LookupSchema.parse(search);
  const head = git(repo, "rev-parse", "HEAD").toString().trim();
  const tree = graph(repo, head);
  const tests = tree.files.filter(s => testPattern.test(s));
  const refs = rankPaths(tests.filter(s => /\/use[A-Z]\w*\.test\.tsx$/.test(s)), lookup.terms, 14);
  const documents = rankPaths(tree.files.filter(p => /^docs\/.+\.md$/.test(p)), lookup.terms, 14);
  function weight(s: string) { return lookup.terms.filter(t => s.toLowerCase().includes(t)).length; }
  const choices = refs.flatMap(path => tree.routes(path)).map(r => ({ r,
    score: weight(r.hook) + weight(r.source) + weight(r.handler) + weight(r.symbol) * 2 + weight(r.original),
  })).sort((a,b) => b.score - a.score).slice(0, 24).map(x => x.r);
  const catalog = { documents, routes: choices.map((r, route) => ({
    route, hook: r.hook, via: r.owner, action: r.handler, target: r.symbol, from: r.source,
    callSites: r.callSites, excerpt: r.original.slice(0, 570),
  })) };
  if (!documents.length || !choices.length) throw Error("未能定位有依据的业务入口，未写入工程");
  function resolve(selection: Discovery["selection"]) {
    const pick = SelectionSchema.parse(selection);
    const r = choices[pick.route], requirement = documents[pick.document];
    if (!r || !requirement) throw Error("选择了清单以外的入口或文档");
    const ts = parser();
    const fixture = tree.read(r.reference);
    const hosts = git(repo, "grep", "-lz", "-F", "-e", r.hook, head, "--", appDir + "/RN").toString()
      .split("\0").filter(s => s.endsWith(".tsx") && !s.includes("/__")).flatMap(s => {
        const f = tree.read(s.slice(head.length + 1 + appDir.length + 1));
        if (!namedImports(f).some(i => !i.type && i.name === r.hook && i.path === r.links[0]!.source)) return [];
        return select(f, ts.isCallExpression).filter(c => c.expression.getText() === r.hook).map(c =>
          ({ source: f.fileName, component: r.hook, line: line(c), sha256: sha256(f.text) }));
      });
    const own = dirname(r.source);
    const related = tests.filter(f => f.startsWith(own + "/__tests__/") ||
      hosts.some(h => f.startsWith(dirname(h.source) + "/__tests__/") && basename(f).startsWith(basename(h.source, ".tsx").replace(/Screen$/, ""))));
    const regression = [...new Set([r.reference, ...related])];
    // Read-only location is still useful when the full local suite is too big
    // for automatic delivery. Never approve a truncated regression list.
    const overflow = regression.length > 8;
    const affected = overflow ? [r.reference] : regression;
    const discovery = DiscoverySchema.parse({
      request, requestSha256: digest(request), lookup, selection: pick, catalogSha256: digest(catalog),
      routeCount: choices.length, documentCount: documents.length, reference: r.reference, referenceSha256: sha256(fixture.text),
      links: r.links, handler: r.handler, callSites: r.callSites, hook: r.hook, affected,
    });
    const test = join(dirname(r.reference), r.hook + "." + request.reqId + ".test.tsx");
    const { project, reqId, title, scenario } = request;
    const mission: AutoEntryMission = { project, reqId, title, scenario, head, appDir, pnpmHoisted: true, testRoot,
      requirement, source: r.source, symbol: r.symbol, test, suites: affected };
    const owner = r.links.at(-1)!;
    const trace = EntryTraceSchema.parse({ routes: [{
      source: owner.source, component: r.owner, handler: r.handler, control: r.hook + ".actions." + r.handler,
      line: r.line, eventLine: r.eventLine, sha256: owner.sha256, event: "action" + r.handler[0]!.toUpperCase() + r.handler.slice(1),
    }], hosts });
    for (const file of [r.reference, ...r.links.map(l => l.source), ...hosts.map(h => h.source)]) {
      if (sha256(regularFile(repo, join(appDir, file), 512 * 1024)) !== sha256(tree.read(file).text))
        throw Error("入口或参考测试偏离 HEAD");
    }
    return { discovery, mission, trace, regression, overflow, fixture, route: r, base: tree.read(r.source).text };
  }
  return { catalog, resolve };
}
export type LocatedEntry = ReturnType<ReturnType<typeof routeCatalog>["resolve"]>;
