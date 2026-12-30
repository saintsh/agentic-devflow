import type { NativeFlow } from "@client-agent-os/core-types";
import { readdirSync, readFileSync, realpathSync } from "node:fs";
import { join, relative } from "node:path";
import { createRequire } from "node:module";
import { sha256 } from "./evidence.js";
import { targetRuntime } from "./target-runtime.js";

export const baselineVersion = "reference-baseline.v1";
export type BaselineStamp = {
  version: typeof baselineVersion;
  key: string;
  measuredAt: number;
  timings: ReturnType<typeof baselineTimers>;
};
export function baselineTimers() {
  return {
    fixtureMs: 0,
    regressionMs: 0,
    capabilitiesMs: 0,
    discoveryMs: 0,
    contractMs: 0,
    probesMs: 0,
    faultsMs: 0,
    totalMs: 0,
  };
}

// This is an eligibility fingerprint, not an authorization. The grant binds
// the entire worker report after qualification, and is checked again at use.
export function baselineKey(p: NativeFlow): string | undefined {
  if (p.observations !== "jest-read-v7" || !p.contract || !p.trust || !p.preflight) return;
  try {
    const { governance: _grant, ...plan } = p;
    const app = "apps/reference/";
    const files = [
      "package.json",
      "pnpm-lock.yaml",
      "pnpm-workspace.yaml",
      "node_modules/.modules.yaml",
      "node_modules/.pnpm/lock.yaml",
      ...[
        "package.json",
        "babel.config.js",
        "jest.config.js",
        "jest.setup.js",
        "tsconfig.json",
        "node_modules/jest/bin/jest.js",
        "node_modules/jest/package.json",
        "node_modules/@react-native/jest-preset/package.json",
        "node_modules/@react-native/babel-preset/package.json",
        "node_modules/typescript/lib/typescript.js",
      ].map((f) => app + f),
      ...p.units
        .flatMap((u) => [u.source, u.test])
        .concat(p.regression, p.published.suite, p.independent.suite)
        .map((f) => app + "RN/" + f),
    ];
    const inputs = [...new Set(files)].sort().map((f) => {
      const file = realpathSync(join(p.repo, f));
      if (!file.startsWith(p.repo + "/")) throw Error("依赖不属于当前工程");
      return [f, relative(p.repo, file), sha256(readFileSync(file))];
    });
    const dir = import.meta.dirname;
    const verifier = readdirSync(dir)
      .filter((f) => f.endsWith(".js"))
      .sort()
      .map((f) => [f, sha256(readFileSync(join(dir, f)))]);
    if (!verifier.some(([f]) => f === "worker.js")) return;
    const compiler = sha256(readFileSync(createRequire(import.meta.url).resolve("typescript")));
    return sha256(
      JSON.stringify([
        baselineVersion,
        plan,
        inputs,
        compiler,
        verifier,
        process.version,
        process.platform,
        process.arch,
        process.versions.icu,
        "UTC",
        targetRuntime(p.repo),
      ])
    );
  } catch {
    // A supported but unpinned installation must still do the full checks.
    return;
  }
}

export function currentBaseline(stamp: BaselineStamp | undefined, key: string | undefined, now: number) {
  return (
    !!key &&
    stamp?.version === baselineVersion &&
    stamp.key === key &&
    Number.isSafeInteger(stamp.measuredAt) &&
    stamp.measuredAt <= now &&
    now - stamp.measuredAt < 3600000 &&
    Math.floor(stamp.measuredAt / 86400000) === Math.floor(now / 86400000)
  );
}
