import { expect, it } from "vitest";
import { semanticHints, submissionHints } from "../packages/verifier-engine/native/semantics.js";
import { productionIssues } from "../packages/verifier-engine/native/fixtures.js";
import { classifyJestFailure } from "../packages/verifier-engine/native/evidence.js";
import { runRebuildChecks } from "../packages/verifier-engine/src/rn-workspace.js";
import { budgetPrompt } from "../packages/cli-drivers/src/routed-codex.js";
const unit = { name: "unit", source: "services/x/loader.ts", test: "services/x/__tests__/loader.test.ts" };
it("exempts bound parameters and variables only, even if an existing use is removed", () => {
  const a = "export function start(module:Loader) {return module();}";
  const target = { path: unit.source, original: a };
  const check = (src: string, next = true) => productionIssues(target, src, [], undefined, undefined, next);
  const b = "export function start(modules:Loader[]) {const module=modules[0];return module.isLoaded() || module();}";
  expect(check(b, false)).toContain("capability");
  expect(check(b)).toEqual([]);
  for (const src of [
    "export const x=module;",
    a + "module();",
    "declare const module: Loader;module();",
    "export const x=obj.module;",
    a + "require('unexpected');",
    "export const x = process.env;",
    "export function run(module: Loader) {return module()} module;",
  ])
    expect(check(src), src).toContain("capability");
});
const hints = semanticHints(
  "export function parse(){throw Error('secret')} export async function load(){throw 0} function invoke(){queue(()=>{throw 0})} const read=()=>{throw 1}",
  "const work:Array<()=>void>=[]; const jobs:{run:()=>void}[]=[];function f(){const q:(()=>void)[]=[]}function g(){const q:{run():void}[]=[]}"
);
it("binds only explicit synchronous throwers and unambiguous queue shapes", () => {
  expect(hints).toEqual({ syncThrows: ["parse", "read"], callbacks: ["work"], jobs: ["jobs"] });
  const request = {
    title: "test",
    prd: "demo",
    pages: ["a", "b"],
    requests: ["fetch"],
    decisions: [],
    contract: "host-v2" as const,
    units: [{ ...unit, firstArguments: [], callCounters: [] }],
  };
  expect(() => budgetPrompt("/tmp", request, "jest-read-v7")).toThrow();
  const prompt = budgetPrompt(
    "/tmp",
    { ...request, units: [{ ...request.units[0]!, semantics: hints }] },
    "jest-read-v7"
  );
  expect(prompt).toContain('"syncThrows":["parse","read"]');
  expect(prompt).toContain("queue[0]()");
  expect(prompt).not.toContain("secret");
  expect(budgetPrompt("/tmp", request, "jest-read-v6")).not.toContain("syncThrows");
});
it("attributes observed runtime and type failures to their own added tests", () => {
  const units = [{ ...unit, semantics: hints }],
    files = [{ tests: "it('throws',()=>{ expect(parse('x')).toBe('ok') })" }];
  const failed = { suite: unit.test, method: "throws", kind: "runtime" };
  expect(
    submissionHints(units, files, { original: [failed], staticChecks: ["RN/" + unit.test + ":8:TS2339"] })
  ).toEqual([unit.test + ":check-sync-throw:parse", unit.test + ":test-call-shape"]);
  expect(
    submissionHints(units, files, {
      original: [{ ...failed, kind: "assertion" }],
      staticChecks: ["RN/" + unit.source + ":8:TS2339"],
    })
  ).toEqual([]);
});
it("pairs a complete whitespace diff with its raw stack and both values, only in v7", () => {
  const message =
    "expect(received).toBe(expected) // Object.is equality\n\n- Expected  - 1\n+ Received  + 2\n\n- A\n+  A\n+  ";
  const result = { name: "toBe", pass: false, actual: " A\n ", expected: "A", message };
  const check = (
    r = result,
    raw = message + "\n    at read (sample.ts:2:1)",
    version: "jest-read-v7" | "jest-read-v4" = "jest-read-v7"
  ) =>
    classifyJestFailure(
      { status: "failed", failureDetails: [{ matcherResult: r }], failureMessages: [raw] },
      true,
      undefined,
      version
    ).kind;
  expect(check()).toBe("assertion");
  expect(check(result, undefined, "jest-read-v4")).toBe("missing");
  expect(check({ ...result, actual: " A\n  " })).toBe("missing");
  expect(check({ ...result, expected: "B" })).toBe("missing");
  expect(check(result, message)).toBe("missing");
  expect(check(result, message.trimEnd() + "\n    at x:1")).toBe("missing");
  const changed = message.replace("+ 2", "+ 1");
  expect(check({ ...result, message: changed }, changed + "\n    at x:1")).toBe("missing");
  expect(check(result, "TypeError: failure")).toBe("runtime");
});
it("waits for every reader before leaving the isolated tree, even when another check fails", async () => {
  const seen: string[] = [];
  let release!: () => void;
  const paused = new Promise<void>((done) => (release = done));
  const completed = runRebuildChecks(
    "overlap",
    async () => {
      seen.push("jest");
      await paused;
      return 1;
    },
    async () => {
      seen.push("lint");
      throw Error("lint");
    },
    async () => {
      seen.push("type");
    },
    async () => {
      seen.push("guard");
    }
  ).finally(() => seen.push("joined"));
  await Promise.resolve();
  expect(seen).toEqual(["jest", "lint", "type", "guard"]);
  release();
  await expect(completed).rejects.toThrow("lint");
  expect(seen.at(-1)).toBe("joined");
});
