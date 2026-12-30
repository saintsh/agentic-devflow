import { runEngineeringCommand, type EngineeringRecord, type EngineeringStage } from "./engineering-command.js";
import {bundleQueue} from "./bundle-scheduler.js";
import { execFile, execFileSync } from "node:child_process";
import { promisify } from "node:util";
import { homedir, tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { linkSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { git, regularFile } from "./project-snapshot.js";
import { bundlePaths, referenceFingerprint } from "./reference-checks.js";
import { digest, sha256 } from "./manifest.js";
import type { NativeManifest, NativeSubject } from "@client-agent-os/core-types";

const exec = promisify(execFile);
const app = "apps/reference";
const outputs = bundlePaths.map(p => join(app, p));
const read = (root: string, file: string) => regularFile(root, file, 128 * 1024 * 1024);
type Delta = { path: string; sha256: string; status: string; mode: number };
type Tree = { head: string; changes: Delta[] };
const log = (s: string) => process.stderr.write("[rn] " + s + "\n");

const allowedDelta = (path: string, status: string) => [" M", "??"].includes(status) &&
  !path.includes("..") && !path.includes("\\") &&
  (outputs.includes(path) || /^apps\/reference\/RN\/[\w./-]+\.[jt]sx?$/.test(path)) &&
  (status !== "??" || path.includes("/__tests__/"));

// The immutable Git object plus all non-ignored deltas reconstructs the input.
// Only RN source, added tests and the two previous embedded outputs are in scope.
function deltas(root: string): Delta[] {
  const rows = git(root, "status", "--porcelain=v1", "--no-renames", "-z", "--untracked-files=all")
    .toString().split("\0").filter(Boolean);
  return rows.map(row => {
    const path = row.slice(3), status = row.slice(0, 2);
    if (!allowedDelta(path, status)) throw Error("快照有未授权输入或未支持的索引变化");
    const stat = lstatSync(join(root, path));
    if (stat.nlink !== 1) throw Error("快照不允许硬链接");
    return { path, status, mode: stat.mode & 0o111 ? 0o755 : 0o644, sha256: sha256(read(root, path)) };
  }).sort((a, b) => a.path < b.path ? -1 : 1);
}

export function persistBlob(directory: string, data: Buffer | string) {
  const hash = sha256(data), dest = join(directory, hash);
  if (!existsSync(dest)) {
    // Publish only complete immutable objects, including when two receipts share a baseline.
    const temp = mkdtempSync(join(directory, ".publish-"));
    try {
      const path = join(temp, "object");
      writeFileSync(path, data, {mode:0o600,flag:"wx"});
      try { linkSync(path,dest); }
      catch (e) { if ((e as NodeJS.ErrnoException).code !== "EEXIST") throw e; }
    } finally { rmSync(temp,{recursive:true,force:true}); }
  }
  if (sha256(read(directory, hash)) !== hash) throw Error("归档文件摘要错误");
  return hash;
}

function capture(root: string, directory: string, head: string): Tree {
  if (git(root, "rev-parse", "HEAD").toString().trim() !== head) throw Error("Git HEAD 已变化");
  const changes = deltas(root);
  for (const f of changes)
    if (persistBlob(directory, read(root, f.path)) !== f.sha256) throw Error("文件在快照期间变化");
  const tree = { head, changes };
  persistBlob(directory, JSON.stringify(tree));
  return tree;
}

export function freezeRnWorkspace(repo: string, directory: string, head: string) {
  if (realpathSync(repo) !== repo || git(repo, "rev-parse", "--show-toplevel").toString().trim() !== repo)
    throw Error("需要业务仓库根目录");
  mkdirSync(directory, { recursive: true, mode: 0o700 });
  if (realpathSync(directory) !== directory || directory.startsWith(repo + "/")) throw Error("归档必须在业务仓库之外");
  return capture(repo, directory, head);
}

function restore(root: string, directory: string, tree: Tree) {
  for (const f of tree.changes) {
    if (!allowedDelta(f.path, f.status) || !/^[a-f0-9]{64}$/.test(f.sha256) || ![0o644, 0o755].includes(f.mode))
      throw Error("复建输入越界");
    const bytes = read(directory, f.sha256);
    if (sha256(bytes) !== f.sha256) throw Error("复建基线损坏");
    const dest = join(root, f.path);
    mkdirSync(dirname(dest), { recursive: true });
    if (realpathSync(dirname(dest)) !== dirname(dest) ||
        (f.status === " M" && (realpathSync(dest) !== dest || lstatSync(dest).nlink !== 1))) throw Error("快照路径异常");
    writeFileSync(dest, bytes, { flag: f.status === "??" ? "wx" : "w", mode: f.mode });
  }
  if (digest(deltas(root)) !== digest(tree.changes)) throw Error("未完整恢复基线");
}

function resources(root: string) {
  const assets = git(root, "ls-files", "-z", "--", app + "/iOS/EmbeddedRN/assets", app + "/Android/app/src/main/res")
    .toString().split("\0").filter(p => p.includes("/EmbeddedRN/assets/") || p.includes("/rn_assets_"))
    .map(p => [p, sha256(read(root, p))]);
  if (!assets.some(([p]) => p!.includes("/iOS/")) || !assets.some(([p]) => p!.includes("/Android/")))
    throw Error("缺少双端资源");
  return { resources: digest(assets), resourceCount: assets.length };
}

export type SealedRnTree = Pick<
  NativeManifest["receipt"]["proof"],
  "treeHash" | "resources" | "resourceCount" | "fingerprint" | "android" | "ios"
> & { head: string; lockfile: string };

export function candidateTree(m: NativeManifest): SealedRnTree {
  const p = m.receipt.proof;
  if (m.treeHash !== p.treeHash) throw Error("候选归档摘要不匹配");
  const { treeHash, resources, resourceCount, fingerprint, android, ios } = p;
  return {
    treeHash,
    resources,
    resourceCount,
    fingerprint,
    android,
    ios,
    head: p.ticket.subject.head,
    lockfile: p.tools.lockfile,
  };
}

// Restore the sealed final tree, including pre-existing edits and embedded outputs. Never apply to the live repo.
export async function withBuildCandidate<T>(
  repo: string,
  objects: string,
  m: NativeManifest,
  denied: string[],
  run: (root: string, check: () => void) => Promise<T>
) {
  return withSealedRnTree(repo, objects, candidateTree(m), denied, run);
}

export async function withSealedRnTree<T>(
  repo: string,
  objects: string,
  p: SealedRnTree,
  denied: string[],
  run: (root: string, check: () => void) => Promise<T>
) {
  if (!/^[a-f0-9]{64}$/.test(p.treeHash)) throw Error("无效的源码树摘要");
  const raw = read(objects, p.treeHash);
  if (sha256(raw) !== p.treeHash) throw Error("候选归档摘要不匹配");
  const tree = JSON.parse(raw.toString()) as Tree;
  if (tree.head !== p.head || !/^[a-f0-9]{40}$/.test(tree.head)) throw Error("候选基线不匹配");
  return withRnCheckout(repo, objects, tree, denied, async ({ root }) => {
    const check = () => {
      const head = git(root, "rev-parse", "HEAD").toString().trim();
      const assets = resources(root);
      if (
        sha256(JSON.stringify({ head, changes: deltas(root) })) !== p.treeHash ||
        sha256(read(root, "pnpm-lock.yaml")) !== p.lockfile ||
        assets.resources !== p.resources ||
        assets.resourceCount !== p.resourceCount ||
        referenceFingerprint(root) !== p.fingerprint
      )
        throw Error("构建输入、锁文件、资源或 RN 指纹已变化");
      for (const platform of ["android", "ios"] as const) {
        const path =
          platform === "android" ? "Android/app/src/main/assets/index.android.bundle" : "iOS/EmbeddedRN/main.jsbundle";
        const bytes = read(root, join(app, path));
        if (
          sha256(bytes) !== p[platform].sha256 ||
          bytes.length !== p[platform].size ||
          read(root, join(app, "scripts/.rn-" + platform + "-bundle.hash"))
            .toString()
            .trim() !== p.fingerprint
        )
          throw Error("双端内置包与批准的代码回执不一致");
      }
    };
    check();
    const result = await run(root, check);
    check();
    return result;
  });
}

function sandbox(dir: string, denied: string[]) {
  const paths = [...denied, ...[".ssh", ".codex", ".aws", ".config", ".npmrc"].map(f => join(homedir(), f))];
  return "(version 1)(allow default)(deny network*)(deny file-write*)" +
    paths.map(p => "(deny file-read* (subpath " + JSON.stringify(p) + "))").join("") +
    "(allow file-write* (subpath " + JSON.stringify(dir) + ') (literal "/dev/null"))';
}

export async function withRnCheckout<T>(repo: string, directory: string, tree: Tree, denied: string[],
    run: (ctx: RnCheckout) => Promise<T>) {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "aos-rn-")));
  const checkout = join(dir, "checkout");
  let registered = false;
  const commands:EngineeringRecord[] = [];
  try {
    await runEngineeringCommand("checkout",dir,commands,async()=>{
      git(repo, "worktree", "add", "--quiet", "--detach", checkout, tree.head);
      registered = true;
      restore(checkout, directory, tree);
    });
    const ctx = new RnCheckout(checkout, dir, directory, denied, commands);
    await ctx.prepare();
    return await run(ctx);
  } finally {
    if (registered) git(repo, "worktree", "remove", "--force", checkout);
    rmSync(dir, { force: true, recursive: true });
  }
}

type ReadResults = (raw: unknown, version: string,
  paths: ReadonlyMap<string, { suite: string; source: string }>) => string[][];

// Independent read-only checks share one isolated candidate. Always join
// every process, including a failing sibling, before packaging or cleanup.
export async function runRebuildChecks<T>(
  schedule: boolean | "overlap",
  tests: () => Promise<T>,
  lint: () => Promise<unknown>,
  types: () => Promise<unknown>,
  integrity: () => Promise<unknown>
) {
  const start = performance.now();
  let testEnd = start, staticEnd = start;
  const measure = async () => {
    const value = await tests();
    testEnd = performance.now();
    return value;
  };
  const checks = async () => {
    if (schedule) {
      const pending = schedule === "overlap" ? [lint, types, integrity] : [lint, types];
      const results = await Promise.allSettled(pending.map(fn => Promise.resolve().then(fn)));
      for (const result of results) if (result.status === "rejected") throw result.reason;
    } else {
      await lint();
      await types();
    }
    if (schedule !== "overlap") await integrity();
    staticEnd = performance.now();
  };
  if (schedule !== "overlap") {
    const value = await measure();
    await checks();
    return { value, testEnd, overlapMs: 0 };
  }
  const [tested, checked] = await Promise.allSettled([measure(), checks()]);
  if (tested.status === "rejected") throw tested.reason;
  if (checked.status === "rejected") throw checked.reason;
  return { value: tested.value, testEnd, overlapMs: Math.round(Math.min(testEnd, staticEnd) - start) };
}

class RnCheckout {
  private env: NodeJS.ProcessEnv;
  private rules: string;
  private cwd: string;
  constructor(readonly root: string, dir: string, private directory: string, denied: string[], private commands:EngineeringRecord[]) {
    const home = join(dir, "home"), temp = join(dir, "temp");
    mkdirSync(home); mkdirSync(temp);
    this.cwd = join(root, app);
    this.rules = sandbox(dir, [...denied, directory]);
    this.env = {
      PATH: process.env.PATH, HOME: home, TMPDIR: temp, LANG: "en_US.UTF-8", TZ: "UTC", CI: "true",
      COREPACK_HOME: process.env.COREPACK_HOME ?? join(homedir(), ".cache/node/corepack"),
      COREPACK_ENABLE_NETWORK: "0", GIT_OPTIONAL_LOCKS: "0", pnpm_config_verify_deps_before_run: "false",
      RN_MARKER_STRICT: "1", RN_REQUIRE_HERMESC: "1", PYTHONDONTWRITEBYTECODE: "1",
    };
  }

  private async command(stage:EngineeringStage, name: string, args: string[], cwd = this.cwd, install = false) {
    log(name + " " + args.slice(0, 2).join(" "));
    return runEngineeringCommand(stage, this.root, this.commands, async () => {
      // The offline package manager alone can use its own metadata cache.
      const r = await exec(install ? name : "/usr/bin/sandbox-exec",
        install ? args : ["-p", this.rules, "/usr/bin/env", name, ...args], {
          cwd, env: this.env, timeout: 300_000, maxBuffer: 16 * 1024 * 1024, encoding: "utf8",
        });
      return r.stdout.trim();
    });
  }

  async prepare() {
    const store = await runEngineeringCommand("store", this.root, this.commands, async () => execFileSync("pnpm", ["store", "path"], { cwd: this.root, encoding: "utf8" }).trim());
    await this.command("install", "pnpm", ["install", "--offline", "--frozen-lockfile", "--ignore-scripts",
      "--config.package-import-method=clone-or-copy", "--config.cache-dir=" + join(homedir(), "Library/Caches/pnpm"),
      "--store-dir=" + dirname(store)], this.root, true);
    await this.command("postinstall", "pnpm", ["run", "postinstall"]);
  }

  async verify(subject: NativeSubject, tree: Tree, patch: string, pair: [string,string][], suites: string[], readResults: ReadResults) {
    if (sha256(patch) !== subject.patch || pair.length !== 2 || !suites.length) throw Error("补丁或回归范围不符");
    return this.integrate(tree, patch, pair, suites, readResults);
  }

  async integrate(tree: Tree, patch: string, pair: [string,string][], suites: string[], readResults: ReadResults, beforeBundles?: (rows:string[][])=>void, parallelChecks: boolean | "overlap" = false) {
    const paths = pair.map(([path]) => join(app, "RN", path));
    if (!paths.length || paths.length>24 || paths.length%2 || !suites.length || suites.length>192 ||
        new Set(paths.map(p=>p.toLowerCase())).size !== paths.length ||
        paths.some(p=>!allowedDelta(p," M"))) throw Error("集成文件重复或范围异常");
    if (paths.some(path => tree.changes.some(d => d.path === path))) throw Error("目标文件与基线改动重叠");
    execFileSync("git", ["apply", "--whitespace=error", "-"], { cwd: this.root, input: patch, stdio: "pipe" });
    const expected = [...tree.changes, ...pair.map(([, bytes], i) =>
      ({ path: paths[i]!, status: " M", mode: 0o644, sha256: sha256(bytes) }))];
    const verifyTree = (bundled: boolean) => {
      const filtered = (rows: Delta[]) => rows.filter(d => !bundled || !outputs.includes(d.path))
        .sort((a,b) => a.path < b.path ? -1 : 1);
      if (digest(filtered(deltas(this.root))) !== digest(filtered(expected))) throw Error("实际源码与封存差异不一致");
    };
    verifyTree(false);
    const fingerprint = referenceFingerprint(this.root);
    const out = join(this.env.TMPDIR!, "actual.json");
    const fixtures = new Map(suites.map(suite => [join(this.cwd, "RN", suite),
      { suite, source: read(this.cwd, join("RN", suite)).toString() }]));
    const jest = "node_modules/.bin/jest";
    const testsAt = performance.now();
    const {value: rows, testEnd: staticAt, overlapMs} = await runRebuildChecks(
      parallelChecks,
      async () => {
        const version = await this.command("jest-version", jest, ["--version"]);
        await this.command("jest", jest, ["--testLocationInResults", "--ci", "--runInBand", "--no-cache", "--watchman=false",
          "--silent", "--json", "--outputFile", out, "--runTestsByPath", ...suites.map(p => join("RN", p))]);
        return readResults(JSON.parse(readFileSync(out, "utf8")), version, fixtures);
      },
      () => this.command("lint", "node_modules/.bin/eslint", paths.map(p => p.slice(app.length+1))),
      () => this.command("types", "node_modules/.bin/tsc", ["--noEmit"]),
      () => this.command("integrity", "python3", ["scripts/runtime_integrity_guard.py", "--worktree"], this.root)
    );
    const queueAt = performance.now();
    const timing = await bundleQueue.run(() => {
      // The candidate, lease or authorization can become stale while waiting.
      beforeBundles?.(rows);
      verifyTree(false);
      if (referenceFingerprint(this.root) !== fingerprint) throw Error("内置包生成前输入漂移");
    }, platform => this.command(platform === "ios" ? "bundle-ios" : "bundle-android", "pnpm", ["bundle:" + platform]), parallelChecks === "overlap" ? realpathSync(this.root) : undefined);
    verifyTree(true);
    if (referenceFingerprint(this.root) !== fingerprint) throw Error("内置包生成期间输入漂移");
    const inspect = (platform: "ios" | "android") => {
      const bundle = read(this.cwd, platform === "ios" ? "iOS/EmbeddedRN/main.jsbundle" : "Android/app/src/main/assets/index.android.bundle");
      const marker = read(this.cwd, "scripts/.rn-" + platform + "-bundle.hash");
      if (bundle.subarray(0,8).toString("hex") !== "c61fbc03c103191f" || marker.toString().trim() !== fingerprint)
        throw Error("Hermes 字节码或工作树指纹不符");
      persistBlob(this.directory, marker);
      return { fingerprint, size: bundle.length, sha256: persistBlob(this.directory, bundle) };
    };
    const ios = inspect("ios"), android = inspect("android");
    const assets = resources(this.root);
    const final = capture(this.root, this.directory, tree.head);
    return { treeHash: persistBlob(this.directory, JSON.stringify(final)), ios, android, fingerprint,
      ...assets, methods: digest(rows), rows,
      ...(parallelChecks ? { phases: {
        jestMs: Math.round(staticAt-testsAt), staticAndIntegrityMs: Math.round(queueAt-staticAt),
        // staticAndIntegrityMs is residual wall time after Jest, never double-count overlap.
        ...(parallelChecks === "overlap" ? {overlapMs, commands:this.commands} : {}),
        ...timing,
      } } : {}),
      tools: { node: process.version, pnpm: await this.command("pnpm-version", "pnpm", ["--version"]),
        lockfile: sha256(read(this.root, "pnpm-lock.yaml")) } };
  }
}
