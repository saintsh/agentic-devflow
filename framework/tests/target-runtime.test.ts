import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { urlDifferences } from "../packages/verifier-engine/native/target-runtime.js";
import { targetRuntime, type FlowReport } from "@client-agent-os/verifier-engine/native";
import type { NativeFlow } from "@client-agent-os/core-types";
import type { Turn } from "../apps/control-plane/src/native-flow.js";
import { it, expect } from "vitest";
import { BundleQueue } from "../packages/verifier-engine/src/bundle-scheduler.js";
import { assessRuntime, repairFeedback, type RuntimeDecision } from "../apps/control-plane/src/target-acceptance.js";
import { enterpriseReceipt } from "../apps/control-plane/src/enterprise.js";
import type { RequirementLifecycleStore } from "@client-agent-os/durable-engine";

it("keeps a failed pair's slot until its sibling stops and rechecks waiting candidates in order", async () => {
  const queue = new BundleQueue(),
    log: string[] = [];
  let done!: () => void;
  const wait = new Promise<void>((resolve) => {
    done = resolve;
  });
  const result = queue.run(
    () => log.push("first"),
    async (platform) => {
      log.push(platform);
      if (platform === "android") throw Error("failed");
      await wait;
      log.push("stopped");
    }
  );
  const stale = queue.run(
    () => {
      log.push("check");
      throw Error("stale");
    },
    async () => log.push("must not start")
  );
  const last = queue.run(
    () => log.push("last"),
    async (platform) => log.push(platform)
  );
  const observed = Promise.allSettled([result, stale, last]);
  await new Promise((r) => setImmediate(r));
  expect(log).toEqual(["first", "ios", "android"]);
  done();
  expect((await observed).map((x) => x.status)).toEqual(["rejected", "rejected", "fulfilled"]);
  expect(log.slice(3)).toEqual(["stopped", "check", "last", "ios", "android"]);
  expect(await last).toMatchObject({
    parallelPairs: 1,
    bundleQueueMs: expect.any(Number),
    iosMs: expect.any(Number),
    androidMs: expect.any(Number),
  });
});
const id = "a".repeat(64);
const runtime: RuntimeDecision = {
  status: "incompatible",
  patch: "p",
  draft: "d",
  tests: 3,
  elapsedMs: 100,
  proof: "private",
  issues: ["target-runtime"],
  failed: [{ name: "public case", kind: "runtime" }],
  environment: {
    version: "rn-web-apis-v1",
    fingerprint: id,
    rn: "0.85.0",
    globals: ["URL", "URLSearchParams", "FormData"],
  },
};
it("requires complete matching public URL measurements for repair feedback", () => {
  const controls = ["/path/", "/icon", "/", "/a%20b"];
  expect(urlDifferences(JSON.stringify(controls))).toEqual([]);
  expect(urlDifferences(JSON.stringify(["/path/part/..", "/path/%2e%2e/icon", "/other", "/a b"])))
    .toEqual(["dot-segments", "encoded-dot-segments", "query-path", "space-encoding"]);
  for (const raw of ["", "{}", "[1,2]", '["/","/","/",null]']) expect(urlDifferences(raw)).toBeUndefined();
  const proof: RuntimeDecision = { ...runtime, urlDifferences: ["dot-segments"] };
  expect(repairFeedback(proof,proof).issues.join(" ")).toContain("URL.pathname");
  expect(()=>repairFeedback(proof,runtime)).toThrow();
});
it("allows public case names only after concordant failures of the very same pair", () => {
  const feedback = repairFeedback(runtime, { ...runtime, elapsedMs: 200, proof: "another" });
  expect(feedback.cases).toEqual(["public case"]);
  expect(feedback.locked).toBe(true);
  expect(JSON.stringify(feedback)).not.toContain("private");
  for (const changes of [
    { status: "blocked" as const },
    { patch: "other" },
    { draft: "other" },
    { tests: 2 },
    { failed: [] },
    { environment: { ...runtime.environment, fingerprint: "other" } },
  ])
    expect(() => repairFeedback(runtime, { ...runtime, ...changes })).toThrow();
});
// TODO(MOCK_DATA owner: delivery-platform, switch_before_test) Exercise historical
// checkpoint shapes with an isolated directory before live employee testing.
function checkpoint(target: unknown, proof: RuntimeDecision | undefined, live: string | undefined, command?: object) {
  const historical = { status: "accepted", engineeringAccepted: true, module: "reference/r" };
  const steps: Record<string, unknown> = {
    "turn-1": {},
    "public-1": { check: { status: "pass" } },
    runtime: proof,
    independent: { status: "pass" },
    physical: { patch: "p", tests: 3, draft: "d" },
    outcome: { status: "review", hash: "d" },
  };
  const tasks = {
    transaction: (f: () => unknown) => f(),
    governance: { view: () => historical },
    list: () => [{ revision: 1, jobId: "j", body: { nativeSpec: "spec", target }, status: "completed", calls: 1 }],
    dispatchRequest: () => undefined,
    nativeCurrent: () => true,
    nativeDeliveryReceipt: () => ({ policy: "spec", reqId: "r", revision: 1, hash: "old" }),
    nativeRead: (_: string, key: string) => steps[key],
    events: () => [],
    nativeTarget: live ? () => ({ fingerprint: live }) : undefined,
  };
  const store = {
    tasks,
    getRequirement: () => ({ targetModule: "reference/r", revision: 1 }),
  } as unknown as RequirementLifecycleStore;
  return enterpriseReceipt(store, "reference/r", "r", command ? ({} as never) : undefined, command);
}
it("withholds legacy, partial, orphaned, swapped and stale receipts at read and handoff time", () => {
  const target = { fingerprint: id },
    proof = { ...runtime, status: "pass" as const, failed: [], issues: [] };
  expect(checkpoint(target, proof, id).verified).toBe(true);
  expect(checkpoint(undefined, undefined, undefined).verified).toBe(true);
  for (const [binding, actual, live] of [
    [undefined, undefined, id],
    [target, undefined, id],
    [target, proof, undefined],
    [target, proof, "stale"],
    [target, { ...proof, patch: "other" }, id],
    [target, { ...proof, tests: 4 }, id],
    [{ ...target, parent: "unknown" }, proof, id],
    [target, runtime, id],
  ] as const) {
    const cp = checkpoint(binding, actual, live);
    expect(cp.verified).toBe(false);
    expect(cp.receipt).toBe("old");
    expect(cp.patch).toBeUndefined();
    expect(cp.progress?.stage).toBe("target");
    expect(JSON.stringify(cp)).not.toContain("public case");
    expect(cp.decision.engineeringAccepted).toBe(false);
    expect(() => checkpoint(binding, actual, live, {})).toThrow(/尚无可交接/);
  }
});

it("separates reproducible new failures from missing cases, old regressions, and library drift", () => {
  // TODO(MOCK_DATA owner: delivery-platform, switch_before_test) Minimal on-disk
  // fixture for this unit test. Workbench trials use installed RN sources.
  const repo = realpathSync(mkdtempSync(join(tmpdir(), "target-check-")));
  const app = join(repo, "apps/reference"),
    root = join(app, "node_modules/react-native");
  function put(path: string, value: string) {
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, value);
  }
  try {
    put(join(app, "package.json"), JSON.stringify({ dependencies: { "react-native": "0.85.0" } }));
    put(join(root, "package.json"), JSON.stringify({ name: "react-native", version: "0.85.0" }));
    put(
      join(root, "Libraries/Core/setUpXHR.js"),
      [
        "polyfillGlobal('URL', () => require('../Blob/URL').URL);",
        "polyfillGlobal('URLSearchParams', () => require('../Blob/URL').URLSearchParams);",
        "polyfillGlobal('FormData', () => require('../Network/FormData').default);",
      ].join("\n")
    );
    for (const path of ["Blob/URL", "Blob/URLSearchParams", "Network/FormData"])
      put(join(root, "Libraries", path + ".js"), path);
    const environment = targetRuntime(repo);
    const preset = { head: "h", tree: "t", diff: "patch" };
    const example = (method: string) => ({ method, suite: "x", kind: "pass" as const });
    const guard = example("guard"),
      added = example("extra"),
      old = example("old");
    const p = {
      ...preset,
      repo,
      units: [{ test: "x" }],
      published: { suite: "x", cases: [guard] },
    } as unknown as NativeFlow;
    const pub: FlowReport = {
      ...preset,
      check: {
        status: "pass",
        issues: [],
        tests: [guard, added],
        original: [guard, { ...added, kind: "assertion", via: "structured", matcher: "toEqual" }],
        published: [guard],
      },
    };
    const evaluate = (tests: NonNullable<FlowReport["baseline"]>, issues = ["target-runtime"]) =>
      assessRuntime(
        p,
        { hash: "a" } as Turn,
        pub,
        [old],
        { ...preset, target: environment, check: { status: "inconclusive", issues, tests } },
        0
      );
    const failure = { ...added, kind: "runtime" as const };
    expect(evaluate([old, guard, failure]).status).toBe("incompatible");
    expect(
      evaluate(
        [old, guard, { ...added, kind: "assertion", via: "structured", matcher: "toEqual" }],
        ["target-complete"]
      ).status
    ).toBe("incompatible");
    for (const result of [
      evaluate([guard, failure]),
      evaluate([old, old, failure]),
      evaluate([{ ...old, kind: "runtime" }, guard, added]),
      evaluate([old, guard, failure], ["target-missing"]),
    ]) {
      expect(result.status).toBe("inconclusive");
      expect(result.failed).toHaveLength(0);
    }
    put(join(root, "Libraries/Blob/URL.js"), "changed");
    expect(evaluate([old, guard, failure]).status).toBe("inconclusive");
    put(join(app, "package.json"), JSON.stringify({ dependencies: { "react-native": "0.84.0" } }));
    expect(() => targetRuntime(repo)).toThrow(/版本/);
  } finally {
    rmSync(repo, { recursive: true, force: true });
  }
});
