import { execFile, execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { lstatSync } from "node:fs";
import { join } from "node:path";
import { promisify } from "node:util";
import type { ChangePlan } from "@client-agent-os/core-types";
import { git, regularFile } from "./project-snapshot.js";
import { sha256 } from "./manifest.js";

const run = promisify(execFile);
const platforms = ["android", "ios"] as const;
const bundles = { android: "Android/app/src/main/assets/index.android.bundle", ios: "iOS/EmbeddedRN/main.jsbundle" };
const marker = (platform: string) => "scripts/.rn-" + platform + "-bundle.hash";
export const bundlePaths = platforms.flatMap(platform => [bundles[platform], marker(platform)]);

// Mirror scripts/rn-bundle-marker.mjs against the actual worktree. Its commit check reads the index.
export function referenceFingerprint(repo: string) {
  const roots = [
    "apps/reference/RN", "apps/reference/patches", "sdk/playback/contracts", "sdk/playback/bindings/react-native",
    "apps/reference/index.js", "apps/reference/app.json", "apps/reference/metro.config.js", "apps/reference/babel.config.js",
    "apps/reference/scripts/react-native-screens-metro-stub.js",
  ];
  const files = git(repo, "ls-files", "--", ...roots).toString().split("\n").filter(path =>
    /\.(?:tsx?|jsx?|json|cjs|mjs|patch)$/.test(path) && !/\/__(?:tests|mocks)__\/|\.(?:test|spec)\.|\.d\.ts$/.test(path)).sort();
  if (!files.length) throw Error("没有可验证的 RN 输入");
  const hashes = execFileSync("git", ["hash-object", "--stdin-paths"], {
    cwd: repo, input: files.join("\n") + "\n", encoding: "utf8", maxBuffer: 8 * 1024 * 1024,
  }).trim().split("\n");
  if (hashes.length !== files.length) throw Error("工程输入哈希不完整");
  const hash = createHash("sha256");
  files.forEach((file, i) => hash.update(file + "\0" + hashes[i] + "\n"));
  return hash.digest("hex");
}

export function verifyReferenceInputs(repo: string, p: ChangePlan) {
  if (p.appDir !== "apps/reference" || p.testRoot !== "RN") throw Error("当前双端验证器仅支持 Reference RN 工程");
  const app = join(repo, p.appDir);
  const scripts = JSON.parse(regularFile(app, "package.json", 256 * 1024).toString()).scripts;
  for (const platform of platforms) {
    if (scripts["bundle:" + platform] !== "bash scripts/bundle-js.sh " + platform)
      throw Error("内置包构建入口已变化");
  }
  for (const path of bundlePaths) {
    const bytes = regularFile(app, path, 128 * 1024 * 1024);
    const prior = p.entry?.previous;
    const expected = prior
      ? (path.endsWith(".hash") ? bytes.toString().trim() === prior.fingerprint :
        sha256(bytes) === prior[path === bundles.ios ? "ios" : "android"])
      : git(repo, "show", p.head + ":" + join(p.appDir, path)).equals(bytes);
    if (lstatSync(join(app, path)).nlink !== 1 || !expected)
      throw Error("已有内置包改动或路径异常");
  }
  return referenceFingerprint(repo);
}

async function command(cwd: string, executable: string, args: string[]) {
  const started = Date.now();
  try {
    await run(executable, args, {
      cwd, timeout: 300_000, maxBuffer: 8 * 1024 * 1024,
      env: {
        PATH: process.env.PATH, HOME: process.env.HOME, TMPDIR: process.env.TMPDIR,
        LANG: process.env.LANG, CI: "true", RN_MARKER_STRICT: "1", RN_REQUIRE_HERMESC: "1",
        pnpm_config_verify_deps_before_run: "false",
      },
    });
  } catch (error) {
    const failure = error as { stdout?: string; stderr?: string };
    throw Error(executable + " " + args.join(" ") + " 未通过\n" +
      [failure.stdout?.slice(-1000), failure.stderr?.slice(-1200)].filter(Boolean).join("\n"));
  }
  return Date.now() - started;
}

export async function verifyReferenceQuality(repo: string, p: ChangePlan) {
  const app = join(repo, p.appDir);
  return {
    lintMs: await command(app, "node_modules/.bin/eslint", [p.source, ...(p.caller ? [p.caller.source] : []), p.test]),
    typecheckMs: await command(app, "node_modules/.bin/tsc", ["--noEmit"]),
    integrityMs: await command(repo, "python3", ["scripts/runtime_integrity_guard.py", "--worktree"]),
  };
}

export async function generateReferenceBundles(repo: string, p: ChangePlan, fingerprint: string) {
  const app = join(repo, p.appDir);
  if (verifyReferenceInputs(repo, p) !== fingerprint) throw Error("生成前 RN 输入已变化");
  const runs = await Promise.allSettled(platforms.map(platform => command(app, "pnpm", ["bundle:" + platform])));
  const errors = runs.filter(r => r.status === "rejected").map(r => r.reason);
  if (errors.length) throw Error(errors.join("\n"));
  if (referenceFingerprint(repo) !== fingerprint) throw Error("生成期间 RN 输入已变化");
  function inspect(platform: typeof platforms[number]) {
    const job = runs[platforms.indexOf(platform)]!;
    const bytes = regularFile(app, bundles[platform], 128 * 1024 * 1024);
    if (job.status !== "fulfilled" || bytes.subarray(0, 8).toString("hex") !== "c61fbc03c103191f" ||
        regularFile(app, marker(platform), 256).toString().trim() !== fingerprint)
      throw Error(platform + " 字节码或输入指纹不符");
    return { durationMs: job.value, size: bytes.length, sha256: sha256(bytes) };
  }
  return { android: inspect("android"), ios: inspect("ios"), fingerprint };
}

export function checkCurrentBundles(repo: string, p: ChangePlan, receipt: import("@client-agent-os/core-types").ChangeReceipt) {
  if (referenceFingerprint(repo) !== receipt.fingerprint) throw Error("当前 RN 源码指纹与签名不一致");
  const app = join(repo, p.appDir);
  for (const platform of platforms) {
    const data = regularFile(app, bundles[platform], 128 * 1024 * 1024);
    if (data.length !== receipt[platform].size || sha256(data) !== receipt[platform].sha256 ||
        regularFile(app, marker(platform), 256).toString().trim() !== receipt.fingerprint)
      throw Error(platform + " 内置包与签名不一致");
  }
}
