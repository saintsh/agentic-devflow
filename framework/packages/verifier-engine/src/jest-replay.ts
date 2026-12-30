import { createRequire } from "node:module";
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { ReplayReportSchema, type ProjectReplayProfile, type ReplayReport } from "@client-agent-os/core-types";
import { sha256, unique } from "./manifest.js";

// Keep the original filename and Babel configuration. Both versions go through this
// transformer, with the same tests, imports and runtime. No checkout or source writes.
const transformer = String.raw`
const fs = require("node:fs");
const { createHash } = require("node:crypto");
const options = JSON.parse(fs.readFileSync(__dirname + "/input.json", "utf8"));
const babel = require(options.babel).createTransformer(options.babelOptions);
module.exports = {
  process(source, filename, args) {
    if (filename === options.suite?.target) {
      const sha = text => createHash("sha256").update(text).digest("hex");
      if (sha(source) !== options.suite.expected) throw Error("Test changed");
      source = fs.readFileSync(__dirname + "/suite.txt", "utf8");
      fs.writeFileSync(__dirname + "/suite.loaded", sha(source));
    }
    if (filename === options.target) {
      const sha = text => createHash("sha256").update(text).digest("hex");
      if (sha(source) !== options.expected) throw Error("Subject changed");
      source = fs.readFileSync(__dirname + "/subject.txt", "utf8");
      fs.writeFileSync(__dirname + "/" + options.stage + ".loaded", sha(source));
    }
    return babel.process(source, filename, args);
  }
};
`;

type JestOutput = {
  success: boolean; numTotalTests: number; numPassedTests: number; numFailedTests: number;
  numRuntimeErrorTestSuites: number; numPendingTests: number; numTodoTests: number;
  testResults: Array<{
    name: string; status: string; assertionResults: Array<{
      location?: { line: number; column: number } | null;
      fullName: string; status: string; failureDetails: Array<{ matcherResult?: { name?: string; pass?: boolean; expected?: unknown; actual?: unknown } }>;
    }>;
  }>;
};

// Keep numeric and boolean assertion evidence only. Messages, strings, stack traces and logs stay local.
function sample(value: unknown) {
  const scalar = (v: unknown) => typeof v === "boolean" || Number.isFinite(v);
  return scalar(value) || (Array.isArray(value) && value.length <= 24 && value.every(scalar)) ? value : undefined;
}

// Only disambiguate a complete static test.each table in a frozen regression suite.
export function identifyTableRows(rows: JestOutput["testResults"][number]["assertionResults"], source: string) {
  const ts = createRequire(import.meta.url)("typescript") as typeof import("typescript");
  const file = ts.createSourceFile("suite.tsx", source, ts.ScriptTarget.Latest, true);
  function visit(node: import("typescript").Node) {
    if (ts.isCallExpression(node) && ts.isCallExpression(node.expression) &&
        /^(test|it)\.each$/.test(node.expression.expression.getText(file))) {
      const data = node.expression.arguments[0];
      const loc = file.getLineAndCharacterOfPosition(node.expression.end);
      const group = rows.filter(r => r.location?.line === loc.line + 1 && r.location.column === loc.character + 1);
      if (new Set(group.map(t => t.fullName)).size !== group.length && data && ts.isArrayLiteralExpression(data) &&
          !data.elements.some(ts.isSpreadElement) && data.elements.length === group.length) {
        group.forEach((r, i) => {
          r.fullName += " [L" + (loc.line + 1) + " row " + (i + 1) +
            " " + sha256(data.elements[i]!.getText(file)).slice(0, 12) + "]";
        });
      }
    }
    ts.forEachChild(node, visit);
  }
  visit(file);
}

// Still an error for every delivery gate. A measurement can retain a fully
// enumerated but inconclusive mutation without treating it as a detection.
export class NonAssertionFailure extends Error {
  constructor(readonly report: ReplayReport) {
    super("跳过、运行错误或非断言失败不能作为复现结果");
  }
}

export function normalizeJest(raw: unknown, exit: number | null, suites: Map<string, string>, durationMs: number,
  tableSources?: Map<string, string>) {
  const data = raw as JestOutput;
  if (!Array.isArray(data.testResults) || data.testResults.length !== suites.size ||
      data.numRuntimeErrorTestSuites !== 0 || data.numPendingTests !== 0 || data.numTodoTests !== 0)
    throw Error("Jest 未完整执行所有指定套件");
  unique(data.testResults.map(s => s.name), "套件");
  const tests = data.testResults.flatMap(s => {
    const suite = suites.get(s.name);
    const failed = s.assertionResults.some(t => t.status === "failed");
    if (!suite || !s.assertionResults.length || s.status !== (failed ? "failed" : "passed"))
      throw Error("Jest 套件来源错误或初始化、清理失败");
    const source = tableSources?.get(s.name);
    if (source && new Set(s.assertionResults.map(t => t.fullName)).size !== s.assertionResults.length)
      identifyTableRows(s.assertionResults, source);
    return s.assertionResults.map(t => {
      const details = t.failureDetails;
      const matcher = details[0]?.matcherResult;
      if (t.status === "failed" ? details.length !== 1 || !!matcher && (!matcher.name || matcher.pass !== false) :
        t.status !== "passed" || details.length) throw Error("跳过、运行错误或非断言失败不能作为复现结果");
      if (typeof t.fullName !== "string" || !t.fullName || t.fullName.includes("\0")) throw Error("缺少有效的 Jest 方法名");
      // Jest expands %o parameters into a multiline name. Keep distinct identities without exposing the object.
      const method = /[\r\n]/.test(t.fullName) || t.fullName.length > 400
        ? t.fullName.split(/[\r\n]/, 1)[0]!.slice(0, 180) + " [sha256=" + sha256(t.fullName) + "]" : t.fullName;
      return { suite, method, status: t.status, matcher: matcher?.name, expected: sample(matcher?.expected), actual: sample(matcher?.actual) };
    });
  });
  const failures = tests.filter(t => t.status === "failed").length;
  if (data.numTotalTests !== tests.length || data.numFailedTests !== failures ||
      data.numPassedTests !== tests.length - failures || data.success !== !failures || exit !== (failures ? 1 : 0))
    throw Error("Jest 退出状态与用例结果不一致");
  const report = ReplayReportSchema.parse({ tests, durationMs });
  if (tests.some(t => t.status === "failed" && !t.matcher)) throw new NonAssertionFailure(report);
  return report;
}

export class JestTimeout extends Error {}
export class JestEnvironmentFailure extends Error {}

type JestInputs = Pick<ProjectReplayProfile, "appDir" | "testRoot" | "pnpmHoisted">;

function jestRunner(repo: string, p: JestInputs, app: string, work: string) {
  const jest = realpathSync(join(app, "node_modules/jest/bin/jest.js"));
  if (!jest.startsWith(repo + "/")) throw Error("请使用工程内的 Jest");
  const roots = ["--roots", join(app, p.testRoot)];
  const dependencies = ["--modulePaths", join(app, "node_modules")];
  if (p.pnpmHoisted) dependencies.push(join(repo, "node_modules/.pnpm/node_modules"));
  const invoke = (args: string[]) => {
    const result = spawnSync(process.execPath, [jest, "--ci", "--no-cache", "--watch=false", "--watchman=false",
      "--runInBand", "--silent", "--json", "--cacheDirectory", join(work, "cache"), ...args], {
      cwd: app, timeout: 120_000, maxBuffer: 8 * 1024 * 1024, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"],
      env: { PATH: process.env.PATH, NODE_ENV: "test", CI: "true", HOME: work, TMPDIR: work, TZ: "UTC" },
    });
    if ((result.error as NodeJS.ErrnoException | undefined)?.code === "ETIMEDOUT") throw new JestTimeout("Jest 超时");
    if (result.error || result.signal || result.status === null) throw new JestEnvironmentFailure("Jest 执行未完成");
    return result;
  };
  const shown = invoke([...roots, "--showConfig"]);
  if (shown.status) throw new JestEnvironmentFailure("无法读取 Jest 配置");
  const { configs, version } = JSON.parse(shown.stdout);
  if (configs.length !== 1 || configs[0].rootDir !== app || !/^29\./.test(version))
    throw Error("当前执行器要求 Jest 29 单工程配置");
  return { roots, dependencies, invoke, configs, version };
}

export function runJestReplay(repo: string, p: ProjectReplayProfile, probe: Buffer, before: Buffer, after: Buffer,
  checkSnapshot: () => void) {
  const app = join(repo, p.appDir);
  const work = realpathSync(mkdtempSync(join(tmpdir(), "aos-replay-")));
  try {
    const { roots, dependencies, invoke, configs, version } = jestRunner(repo, p, app, work);
    const transforms: Array<[string, string, object]> = configs[0].transform;
    const target = join(app, p.source);
    const entry = transforms.find(([pattern]) => new RegExp(pattern).test(target));
    if (!entry || !entry[1].includes("/babel-jest/")) throw Error("待回放文件必须由 babel-jest 编译");
    const adapter = join(work, "adapter.cjs");
    const probePath = join(work, "probe.test.js");
    writeFileSync(adapter, transformer);
    writeFileSync(probePath, probe);
    const transform = Object.fromEntries(transforms.map(t => [t[0], t === entry ? adapter : [t[1], t[2]]]));
    function execute(stage: string, files: Map<string, string>, source?: Buffer): ReplayReport {
      checkSnapshot();
      if (sha256(readFileSync(probePath)) !== p.probeSha256) throw Error("探针已变化");
      const output = join(work, stage + ".json");
      const extra: string[] = [];
      if (source) {
        writeFileSync(join(work, "subject.txt"), source);
        writeFileSync(join(work, "input.json"), JSON.stringify({
          stage, target, babel: entry![1], babelOptions: entry![2], expected: sha256(after),
        }));
        extra.push(work, "--transform", JSON.stringify(transform));
      }
      const start = Date.now();
      const result = invoke([...roots, ...extra, ...dependencies, "--outputFile", output, "--runTestsByPath", ...files.keys()]);
      const durationMs = Date.now() - start;
      checkSnapshot();
      const trace = join(work, stage + ".loaded");
      if (!existsSync(output)) throw Error("Jest 未输出 " + stage + " 报告，请核对配置与依赖");
      if (source && (!existsSync(trace) || readFileSync(trace, "utf8") !== sha256(source)))
        throw Error("Jest 未加载指定版本的业务文件，请核对探针引用与测试依赖");
      return normalizeJest(JSON.parse(readFileSync(output, "utf8")), result.status, files, durationMs);
    }
    const probes = new Map([[probePath, "probe.test.js"]]);
    return {
      jestVersion: version as string,
      before: execute("before", probes, before),
      after: execute("after", probes, after),
      regression: execute("regression", new Map(p.suites.map(s => [resolve(app, s), s]))),
    };
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}

// Preview candidates without writing production code. Final verification never uses an overlay.
export function runChangeTests(repo: string, p: JestInputs & { entry?: unknown; test?: string }, suites: string[], preview?: {
  target: string; baseSha256: string; source: string;
  suite?: { expected: string; bytes: Buffer };
}) {
  const app = join(repo, p.appDir);
  const work = realpathSync(mkdtempSync(join(tmpdir(), "aos-change-")));
  try {
    const { roots, dependencies, invoke, configs } = jestRunner(repo, p, app, work);
    const extra: string[] = [];
    if (preview) {
      const transforms: Array<[string, string, object]> = configs[0].transform;
      const target = join(app, preview.target);
      const entry = transforms.find(([pattern]) => new RegExp(pattern).test(target));
      if (!entry || !entry[1].includes("/babel-jest/")) throw Error("候选预检需要工程的 babel-jest");
      const adapter = join(work, "adapter.cjs");
      writeFileSync(adapter, transformer);
      writeFileSync(join(work, "subject.txt"), preview.source);
      const suite = preview.suite && p.test && join(app, p.test);
      if (preview.suite) {
        if (!suite || suites.length !== 1 || suites[0] !== p.test ||
            transforms.find(([pattern]) => new RegExp(pattern).test(suite)) !== entry)
          throw Error("反例与业务文件必须通过同一工程转换器加载");
        writeFileSync(join(work, "suite.txt"), preview.suite.bytes);
      }
      writeFileSync(join(work, "input.json"), JSON.stringify({
        suite: suite && { target: suite, expected: preview.suite?.expected },
        stage: "preview", target, babel: entry[1], babelOptions: entry[2], expected: preview.baseSha256,
      }));
      const transform = Object.fromEntries(transforms.map(t => [t[0], t === entry ? adapter : [t[1], t[2]]]));
      extra.push("--transform", JSON.stringify(transform));
    }
    const files = new Map(suites.map(f => [join(app, f), f]));
    const output = join(work, "result.json");
    const start = Date.now();
    const tables = new Map<string, string>();
    if (p.entry && p.test && !suites.includes(p.test)) {
      extra.push("--testLocationInResults");
      for (const path of files.keys()) tables.set(path, readFileSync(path, "utf8"));
    }
    const result = invoke([...roots, ...extra, ...dependencies, "--outputFile", output, "--runTestsByPath", ...files.keys()]);
    const trace = join(work, "preview.loaded");
    if (preview && (!existsSync(trace) || readFileSync(trace, "utf8") !== sha256(preview.source)))
      throw Error("预检没有加载预期的候选版本");
    const suiteTrace = join(work, "suite.loaded");
    if (preview?.suite && (!existsSync(suiteTrace) || readFileSync(suiteTrace, "utf8") !== sha256(preview.suite.bytes)))
      throw Error("未加载预期的反例测试");
    if (!existsSync(output)) throw Error("Jest 未生成报告，请在业务工程核对测试依赖");
    return normalizeJest(JSON.parse(readFileSync(output, "utf8")), result.status, files, Date.now() - start, tables);
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}
