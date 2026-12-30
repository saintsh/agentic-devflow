import { targetSetup, urlMarker, boundUrlDifferences } from "./target-runtime.js";
import {randomUUID} from "node:crypto";
import {isDeepStrictEqual} from "node:util";
import {methodKey,type EvidenceRow} from "./evidence.js";
import type {RejectionSite} from "./inline-rejection.js";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, lstatSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { appendTests, jestVersion, sha256, summarizeJest, type VersionEvidence } from "./index.js";
import { fileURLToPath } from "node:url";
const platform = fileURLToPath(new URL("../../../..", import.meta.url));
export function checkout(repo: string, path: string) {
  assert(/^[\w-][\w./-]*\.[jt]sx?$/.test(path) && !path.includes("..") && !path.includes("//"));
  const name = join("apps/reference/RN", path), full = join(repo, name);
  const stat = lstatSync(full);
  assert(realpathSync(full) === full && stat.isFile() && stat.nlink === 1 && stat.size < 1024 * 1024);
  execFileSync("git", ["ls-files", "--error-unmatch", "--", name], { cwd: repo, stdio: "pipe" });
  return get(full);
}

// Mark module evaluation, not just Babel transformation. Use fresh processes for
// each caller pair so a different suite cannot supply a missing load marker.
const transformer = `
const fs = require("node:fs");
const sha = data => require("node:crypto").createHash("sha256").update(data).digest("hex");
const { babel, options, files } = JSON.parse(fs.readFileSync(__dirname + "/input.json", "utf8"));
const engine = require(babel).createTransformer(options);
module.exports = { process(source, filename, args) {
  const spec = files[filename];
  if (!spec) return engine.process(source, filename, args);
  if (sha(source) !== spec.before) throw Error("Checkout drift");
  const result = engine.process(spec.bytes, filename, args);
  const path = JSON.stringify(__dirname + "/" + spec.key + ".loaded");
  result.code += '\\n;require("node:fs").writeFileSync(' + path + ',"' + sha(spec.bytes) + '");\\n';
  return result;
} };
`;
const get = (p: string) => readFileSync(p, "utf8");

function sandbox(dir: string, privatePaths: string[]) {
  const blocked = [platform, ...privatePaths, ...[".ssh", ".codex", ".aws", ".config", ".npmrc"].map(p => join(homedir(), p))];
  return "(version 1)(allow default)(deny network*)(deny file-write*)" +
    blocked.map(p => "(deny file-read* (subpath " + JSON.stringify(p) + "))").join("") +
    "(allow file-write* (subpath " + JSON.stringify(dir) + ') (literal "/dev/null"))';
}

// A diagnostic may replay the same draft in other process time zones. Keep
// the original UTC proof identity for all existing engineering receipts.
const replayZones = ["UTC", "Asia/Kathmandu", "America/Los_Angeles"] as const;
export function replayJest(
  repo: string,
  privatePaths: string[],
  observations: boolean | "jest-read-v4" | "jest-read-v7" = false,
  targetBindings = false,
  timeZone: (typeof replayZones)[number] = "UTC"
) {
  assert(replayZones.includes(timeZone), "Unsupported replay time zone");
  const app = join(repo, "apps/reference"), rn = join(app, "RN");
  const runner = realpathSync(join(app, "node_modules/jest/bin/jest.js"));
  assert(runner.startsWith(repo + "/"));
  type Rule = [string, string, Record<string, unknown>];
  let config: { configs: { rootDir: string; transform: Rule[]; setupFilesAfterEnv: string[] }[]; version: string } | undefined;
  const prepare=(target: string, suites: string[], tests: string | ReadonlyMap<string,string> = "", requiredLoads: string[] = [], fixtures: ReadonlyMap<string,string> = new Map(), witness?: (sites:RejectionSite[],rows:EvidenceRow[])=>boolean) => {
    assert(suites.length > 0 && new Set(suites).size === suites.length && (typeof tests === "string" ? !tests || suites.length === 1 : [...tests.keys()].every(s=>suites.includes(s))));
    const original = checkout(repo, target);
    const paths = new Map(suites.map(suite => {
      const originalSuite = checkout(repo, suite);
      const base=fixtures.get(suite) ?? originalSuite;
      const extra = typeof tests === "string" ? tests : tests.get(suite);
      return [join(rn, suite), { suite, source: extra ? appendTests(base, extra) : base, before: sha256(originalSuite) }];
    }));
    const identity = [...paths.values()].map(p => [p.suite, sha256(p.source)]);
    const fixture = sha256(JSON.stringify(timeZone === "UTC" ? identity : { timeZone, identity }));
    function run(bytes: string, overlays: ReadonlyMap<string,string> = new Map()): VersionEvidence {
      const work = realpathSync(mkdtempSync(join(tmpdir(), "native-jest-")));
      const issue = (status: VersionEvidence["status"]): VersionEvidence => ({ status, rows: [], fixture: null, implementation: null });
      try {
        const invoke = (args: string[]) => spawnSync("/usr/bin/sandbox-exec",
          ["-p", sandbox(work, privatePaths), process.execPath, runner, "--ci", "--runInBand", "--no-cache",
            "--watchman=false", "--watch=false", "--silent", "--cacheDirectory", join(work, "cache"), "--roots", rn,
            "--modulePaths", join(app, "node_modules"), join(repo, "node_modules/.pnpm/node_modules"), ...args],
          { cwd: app, env: { PATH: process.env.PATH, HOME: work, TMPDIR: work, NODE_ENV: "test", CI: "true", TZ: timeZone },
            timeout: 120_000, encoding: "utf8", maxBuffer: 16 * 1024 * 1024 });
        if (!config) {
          const out = invoke(["--showConfig"]);
          if (out.status !== 0) return issue("environment");
          config = JSON.parse(out.stdout);
        }
        const { configs, version } = config!;
        if (version !== jestVersion || configs.length !== 1 || configs[0]!.rootDir !== app) return issue("unsupported");
        const rules = configs[0]!.transform;
        const match = (path: string) => rules.find(([pattern]) => new RegExp(pattern).test(path));
        const subject = join(rn, target), entry = match(subject);
        if (!entry?.[1].includes("babel-jest")) return issue("unsupported");
        const files: Record<string, {before: string; bytes: string; key: string}> = { [subject]: { before: sha256(original), bytes, key: "target" } };
        if ([...overlays.keys()].some(k=>!requiredLoads.includes(k))) throw Error("跨模块替换未登记");
        const traced = requiredLoads.map((other, i) => {
          const src = checkout(repo, other), path = join(rn, other);
          if (files[path] || paths.has(path) || match(path) !== entry) throw Error("组合探针路径无效");
          return files[path] = {before:sha256(src),bytes:overlays.get(other) ?? src,key:"caller-" + i};
        });
        let index = 0;
        for (const [path, p] of paths) {
          if (match(path) !== entry) return issue("unsupported");
          files[path] = { before: p.before, bytes: p.source, key: "suite-" + index++ };
        }
        const adapter = join(work, "adapter.cjs");
        writeFileSync(adapter, transformer);
        writeFileSync(join(work, "input.json"), JSON.stringify({ babel: entry[1], options: entry[2], files }));
        const transforms = Object.fromEntries(rules.map(r => [r[0], r === entry ? adapter : [r[1], r[2]]]));
        const out = join(work, "report.json");
        const extra: string[]=[];
        if(targetBindings) {
          const env=join(work,"rn-bindings.cjs");
          const suites=JSON.stringify(Object.fromEntries([...paths.keys()].map(path=>[path,files[path]!.key])));
          writeFileSync(env,targetSetup(repo)+'\nrequire("node:fs").writeFileSync(__dirname+"/"+('+suites+')[expect.getState().testPath]+".bound",'+urlMarker()+');');
          extra.push("--setupFilesAfterEnv",...configs[0]!.setupFilesAfterEnv,env);
        }
        const result = invoke(["--transform", JSON.stringify(transforms), ...extra, "--testLocationInResults", "--json",
          "--outputFile", out, "--runTestsByPath", ...paths.keys()]);
        if (result.error || ![0, 1].includes(result.status ?? -1)) return issue("environment");
        let raw;
        try { raw = JSON.parse(get(out)); } catch { return issue("missing"); }
        const load = (name: string) => {
          try { return files[join(rn, name)]?.bytes ?? checkout(repo, name); }
          catch { return undefined; }
        };
        // Only a baseline with appended tests may request a paired control.
        // Keep original source bytes, assertions, test identities and exit code.
        const confirm=(sites:RejectionSite[],rows:EvidenceRow[]):boolean=>{
          if(witness)return witness(sites,rows);
          if(bytes!==original||overlays.size||fixtures.size||typeof tests==="string"||targetBindings)return false;
          const replacements=new Map<string,string>(), expected=new Map<string,string>();
          for(const site of [...sites].sort((a,b)=>b.start-a.start)){
            const entry=paths.get(site.path);
            if(!entry||!tests.has(entry.suite)||site.start<checkout(repo,entry.suite).length)return false;
            const id=JSON.stringify([site.path,site.method,site.expected]);
            if(expected.has(id))return false;
            const token=randomUUID(),src=replacements.get(entry.suite)??entry.source;
            expected.set(id,token);
            replacements.set(entry.suite,src.slice(0,site.start)+JSON.stringify(token)+src.slice(site.end));
          }
          for(const entry of paths.values())if(!replacements.has(entry.suite))replacements.set(entry.suite,entry.source);
          const order=(r:EvidenceRow[])=>[...r].sort((a,b)=>methodKey(a).localeCompare(methodKey(b)));
          let matched=false;
          const challenge=prepare(target,suites,new Map(),requiredLoads,replacements,(actual,second)=>{
            const seen=new Map(actual.map(s=>[JSON.stringify([s.path,s.method,s.expected]),s.received]));
            matched=actual.length===sites.length&&isDeepStrictEqual(expected,seen)&&isDeepStrictEqual(order(rows),order(second));
            return matched;
          });
          const second=challenge.run(original);
          return matched&&second.status==="complete"&&second.fixture===challenge.fixture&&second.implementation===sha256(original);
        };
        const report = summarizeJest(raw, result.status, version, paths, typeof tests !== "string", load, observations,
          observations==="jest-read-v7" && !targetBindings && bytes===original && !overlays.size ? confirm : undefined);
        const mark = (key: string) => {
          const path = join(work, key + ".loaded");
          return existsSync(path) ? get(path) : null;
        };
        const observationsBySuite = targetBindings ? [...paths.keys()].map(path=>{
          const file=join(work,files[path]!.key+".bound");
          return existsSync(file)?get(file):null;
        }):[];
        const marker=observationsBySuite[0];
        const delta=marker && observationsBySuite.every(value=>value===marker) ? boundUrlDifferences(marker) : undefined;
        const installed = !targetBindings || delta !== undefined;
        const loaded = installed && traced.every(f=>mark(f.key)===sha256(f.bytes)) && [...paths].every(([path, p]) => mark(files[path]!.key) === sha256(p.source));
        const implementation = mark("target");
        const status = report.status === "complete" && (!loaded || implementation !== sha256(bytes))
          ? "missing" : report.status;
        // Never surface raw Jest messages, paths or submitted code to the operator.
        const message = report.status === "runtime" && suites.length === 1 && raw.testResults?.length === 1
          ? String(raw.testResults[0]?.message ?? "").replace(/\u001b\[[\d;]*m/g, "") : "";
        const missingBinding:VersionEvidence["missingBinding"] =
          /TypeError: \(0 , _storage\.getString\) is not a function/.test(message) ? "storage.getString" :
          /TypeError: \(0 , _languagePreference\.getEffectiveLanguage\) is not a function/.test(message) ? "languagePreference.getEffectiveLanguage" : undefined;
        return { status, rows: report.rows, ...(delta?{urlDifferences:delta}:{}), fixture: loaded ? fixture : null, implementation, ...(missingBinding?{missingBinding}:{}) };
      } finally {
        rmSync(work, { recursive: true, force: true });
      }
    }
    return { run, fixture };
  };
  return (target:string,suites:string[],tests:string|ReadonlyMap<string,string>="",requiredLoads:string[]=[],fixtures:ReadonlyMap<string,string>=new Map())=>prepare(target,suites,tests,requiredLoads,fixtures);
}
