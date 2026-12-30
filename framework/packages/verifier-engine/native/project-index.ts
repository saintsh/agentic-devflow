import ts from "typescript";
import { execFileSync } from "node:child_process";
import { readFileSync, realpathSync } from "node:fs";
import { join, posix } from "node:path";
import { DraftScopeError, sha256 } from "./index.js";
import type { ProjectRule } from "./project-capabilities.js";

// All tracked, clean RN service modules with adjacent tests participate.
// Only export coordinates are visible to the CLI. No ranking or rule labels.
export function indexExports(path: string, source: string) {
  const file = ts.createSourceFile(path, source, ts.ScriptTarget.Latest, true);
  const names: string[] = [];
  for (const n of file.statements) {
    if (
      !ts.canHaveModifiers(n) ||
      !ts.getModifiers(n)?.some((m) => m.kind === ts.SyntaxKind.ExportKeyword) ||
      ts.getModifiers(n)?.some((m) => m.kind === ts.SyntaxKind.DefaultKeyword)
    )
      continue;
    if (ts.isFunctionDeclaration(n) && n.name && n.body) names.push(n.name.text);
    if (ts.isVariableStatement(n))
      for (const v of n.declarationList.declarations)
        if (
          ts.isIdentifier(v.name) &&
          v.initializer &&
          (ts.isArrowFunction(v.initializer) || ts.isFunctionExpression(v.initializer))
        )
          names.push(v.name.text);
  }
  return names.filter((n) => /^[\w$]+$/.test(n) && names.indexOf(n) === names.lastIndexOf(n)).sort();
}
type Inventory = { content: string; digest: string; modules: number; exports: number; groups: number };
const cached = new Map<string, { key: string; result: Inventory }>();
export function projectIndex(repo: string): Inventory {
  const prefix = "apps/reference/RN/",
    scope = prefix + "services";
  const git = (...args: string[]) =>
    execFileSync("git", [...args, "--", scope], { cwd: repo, encoding: "utf8", maxBuffer: 16 * 1024 * 1024 });
  const entries = git("ls-files", "--stage", "-z"),
    changed = git("diff", "HEAD", "--no-ext-diff", "--name-only", "-z");
  const key = sha256(entries + "\0" + changed);
  const old = cached.get(repo);
  if (old?.key === key) return old.result;
  const dirty = new Set(changed.split("\0"));
  const files = new Set(
    entries.split("\0").flatMap((row) => {
      const m = /^100(?:644|755) [0-9a-f]+ 0\t(.+)$/.exec(row);
      return m && !dirty.has(m[1]!) ? [m[1]!.slice(prefix.length)] : [];
    })
  );
  const groups = new Set<string>(),
    lines: string[] = [];
  let modules = 0;
  for (const file of [...files].sort()) {
    if (!/^services\/[\w-]+\/(?:[\w-]+\/)*[\w-]+\.ts$/.test(file) || file.includes("/__tests__/")) continue;
    const dir = posix.dirname(file),
      stem = posix.basename(file, ".ts");
    if (!files.has(dir + "/__tests__/" + stem + ".test.ts")) continue;
    const absolute = join(repo, prefix, file);
    if (realpathSync(absolute) !== absolute) throw new DraftScopeError(["indexed-path"]);
    const names = indexExports(file, readFileSync(absolute, "utf8"));
    if (!names.length) continue;
    groups.add(file.split("/")[1]!);
    modules++;
    for (const name of names) lines.push(name + "\t" + file);
  }
  const content = lines.sort().join("\n") + "\n";
  const result = Object.freeze({
    content,
    digest: sha256(content),
    modules,
    exports: lines.length,
    groups: groups.size,
  });
  if (cached.size >= 4) cached.clear();
  cached.set(repo, { key, result });
  return result;
}
export function requireIndexed(repo: string, pin: string, rule: ProjectRule) {
  const index = projectIndex(repo);
  if (pin !== index.digest || !index.content.split("\n").includes(rule.symbol + "\t" + rule.path))
    throw new DraftScopeError(["index-drift"]);
  return index;
}
