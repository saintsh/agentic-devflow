import { spawnSync } from "node:child_process";
import { createRequire } from "node:module";
import { join, resolve } from "node:path";
import { readFileSync, realpathSync } from "node:fs";

// The compiler and linter read the same candidate bytes that the Jest adapter loads.
export function checkStatic(repo: string, pair: [string, string][]) {
  const app = join(repo, "apps/reference");
  const files = new Map(pair.map(([f, bytes]) => [join(app, "RN", f), bytes]));
  const ts = createRequire(join(app, "package.json"))("typescript") as typeof import("typescript");
  const path = join(app, "tsconfig.json");
  const config = ts.readConfigFile(path, ts.sys.readFile);
  const parsed = ts.parseJsonConfigFileContent(config.config, ts.sys, app, { noEmit: true }, path);
  if (config.error || parsed.errors.length) throw Error("TypeScript 配置不可用");
  const host = ts.createCompilerHost(parsed.options), read = host.readFile;
  host.readFile = f => files.get(resolve(f)) ?? read(f);
  const program = ts.createProgram([...new Set([...parsed.fileNames, ...files.keys()])], parsed.options, host);
  const codes: string[] = [];
  const lint = (name: string, input: string) => {
    const bin = join(app, "node_modules/.bin/eslint");
    if (!realpathSync(bin).startsWith(repo + "/")) throw Error("ESLint 工具不在工程内");
    const r = spawnSync(bin, ["--stdin", "--stdin-filename", name, "--format", "json"],
      { cwd: app, input, encoding: "utf8", timeout: 50_000 });
    if (![0, 1].includes(r.status ?? -1)) throw Error("ESLint 运行异常");
    type Message = { severity: number; ruleId?: string; message: string; line: number };
    return (JSON.parse(r.stdout)[0].messages as Message[]).filter(m => m.severity === 2);
  };
  for (const [name, bytes] of files) {
    const source = program.getSourceFile(name);
    if (source?.text !== bytes) throw Error("未加载待检查的源码");
    for (const error of [...program.getSyntacticDiagnostics(source), ...program.getSemanticDiagnostics(source)]) {
      codes.push(name.slice(app.length + 1) + ":" + (source.getLineAndCharacterOfPosition(error.start ?? 0).line + 1) +
        ":TS" + error.code);
    }
    const errors = lint(name, bytes);
    if (!errors.length) continue;
    const baseline = lint(name, readFileSync(name, "utf8"));
    for (const e of errors) {
      const i = baseline.findIndex(m => m.ruleId === e.ruleId && m.message === e.message);
      if (i !== -1) baseline.splice(i, 1);
      else codes.push(name.slice(app.length + 1) + ":" + e.line + ":" + (e.ruleId ?? "syntax"));
    }
  }
  return codes;
}
