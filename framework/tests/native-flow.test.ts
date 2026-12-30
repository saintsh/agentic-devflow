import { DatabaseSync } from "node:sqlite";
import { readNativeJob, validateNativeJob } from "../apps/control-plane/src/native-collection.js";
import { it, expect, afterEach, vi } from "vitest";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { mkdirSync, mkdtempSync, realpathSync, writeFileSync, rmSync, symlinkSync, unlinkSync } from "node:fs";
import { NativeFlowSchema, type NativeFlow } from "@client-agent-os/core-types";
import { EngineeringFailure, digest, sha256 } from "@client-agent-os/verifier-engine";
import { checkFlowProbe, flowSuites, type FlowReport, type NativeCheck } from "@client-agent-os/verifier-engine/native";
import * as runtime from "@client-agent-os/verifier-engine/native";
import { classifyJestFailure } from "../packages/verifier-engine/native/evidence.js";
import { checkNativeDraft } from "../packages/verifier-engine/native/fixtures.js";
import { readFlowProposal, flowPrompt } from "@client-agent-os/cli-drivers";
import { startControlPlane } from "@client-agent-os/control-plane";
import { RequirementLifecycleStore } from "@client-agent-os/durable-engine";
import { checkFlowPlan, flowCorrection, FlowDrafts } from "../apps/control-plane/src/native-flow.js";

const dirs: string[] = [];
function dir() {
  const path = realpathSync(mkdtempSync(join(tmpdir(), "flow-test-")));
  dirs.push(path);
  return path;
}
afterEach(() => {
  vi.restoreAllMocks();
  while (dirs.length) rmSync(dirs.pop()!, { recursive: true, force: true });
});
const req = {
  targetModule: "reference/flow",
  platforms: ["android", "ios"] as ("ios" | "android")[],
  title: "作者",
  prdMarkdown: "重试",
};
const fixture = () => {
  const root = dir(),
    repo = join(root, "repo"),
    file = join(root, "profile.json");
  mkdirSync(join(repo, "apps/reference/RN"), { recursive: true });
  const probe = (key: string) => ({
    suite: "x/__tests__/" + key + ".test.ts",
    loads: ["x/api.ts"],
    tests: key + " SECRET",
    cases: [
      { method: "race", baseline: "assertion" },
      { method: "other", baseline: "pass" },
    ],
  });
  const p = NativeFlowSchema.parse({
    version: "reference.flow.v1",
    mode: "review",
    module: req.targetModule,
    repo,
    head: "1".repeat(40),
    tree: "a".repeat(64),
    requirement: digest([req.title, req.prdMarkdown, [req.prdMarkdown]]),
    pages: ["A", "B"],
    requests: ["GET /works"],
    regression: ["x/__tests__/base.test.ts"],
    units: ["A", "B"].map((name) => ({
      name,
      source: "x/" + name + ".ts",
      test: "x/__tests__/" + name + ".test.ts",
    })),
    published: probe("public"),
    independent: probe("hidden"),
  });
  writeFileSync(file, JSON.stringify(p));
  return { root, repo, file, p, db: join(root, "flow.sqlite") };
};
const pass = (suite: string, method: string) => ({ suite, method, kind: "pass" as const });
const red = (suite: string, method: string) => ({
  suite,
  method,
  kind: "assertion" as const,
  matcher: "toBe",
  via: "structured" as const,
});
const before = (probe: NativeFlow["published"]) => [red(probe.suite, "race"), pass(probe.suite, "other")];
function plan(p: NativeFlow): FlowReport {
  const baseline = flowSuites(p).map((s) => pass(s, "original"));
  return {
    baseline,
    head: p.head,
    tree: p.tree,
    check: {
      status: "pass",
      issues: [],
      published: before(p.published),
      independent: before(p.independent),
      suites: baseline.length,
      regression: baseline.length,
    },
  };
}

it("requires distinct production files, suites, case identities and explicit controls", () => {
  const { p } = fixture(),
    a = p.units[0]!;
  for (const bad of [
    { units: [a] },
    { pages: ["A", "A"] },
    { units: [a, { ...p.units[1], source: a.source.toLowerCase() }] },
    { units: [a, { ...p.units[1], source: "x/../A.ts" }] },
    { independent: p.published },
    { published: { ...p.published, cases: [p.published.cases[0], p.published.cases[0]] } },
    { independent: { ...p.independent, loads: [a.source] } },
    { independent: { ...p.independent, loads: [] } },
  ])
    expect(NativeFlowSchema.safeParse({ ...p, ...bad }).success).toBe(false);
});
it("identifies a missing or substituted case independently of a successful suite total", () => {
  const { p } = fixture(),
    probe = p.independent,
    old = before(probe),
    ok = plan(p);
  expect(checkFlowPlan(p, ok)).toBe(true);
  expect(checkFlowProbe(probe, old, "candidate")).toBe("blocked");
  for (const bad of [
    old.slice(1),
    [...old, old[0]!],
    [red(probe.suite, "unknown"), old[1]!],
    [red(p.published.suite, "race"), old[1]!],
    [{ ...old[0]!, kind: "runtime" as const }, old[1]!],
  ]) {
    expect(checkFlowProbe(probe, bad, "candidate")).toBe("inconclusive");
    expect(checkFlowPlan(p, { ...ok, check: { ...ok.check, independent: bad } })).toBe(false);
  }
  expect(checkFlowPlan(p, { ...ok, tree: "b".repeat(64) })).toBe(false);
  expect(checkFlowPlan(p, { ...ok, baseline: ok.baseline!.slice(1) })).toBe(false);
});
it("only permits named imports between declared production units and preserves single-file checks", () => {
  const target = { path: "x/A.ts", original: "export const x=1;" };
  const fixture = { suite: "x/__tests__/A.test.ts", original: "const a=1;", tests: "it('a',()=>expect(a).toBe(1));" };
  const source = "import {y} from './B'; export const x=y;";
  expect(checkNativeDraft(target, fixture, source)).toContain("imports-changed");
  expect(checkNativeDraft(target, fixture, source, ["x/B.ts"])).toEqual([]);
  for (const mod of ["./outside", "node:fs", "../B"])
    expect(checkNativeDraft(target, fixture, source.replace("./B", mod), ["x/B.ts"])).toContain("imports-changed");
  expect(checkNativeDraft(target, fixture, source + "fetch('https://example.test');", ["x/B.ts"])).toContain(
    "capability"
  );
});
it("accepts only the exact slot files and locks appended tests on correction", () => {
  const root = dir(),
    put = (n: string, t: string) => writeFileSync(join(root, n), t);
  put("chain.txt", "entry to screen B");
  for (const i of [1, 2]) {
    put("source-" + i + ".txt", "production");
    put("tests-" + i + ".txt", "tests");
  }
  const first = readFlowProposal(root, 2);
  put("source-1.txt", "updated");
  expect(readFlowProposal(root, 2, first).files[0]!.source).toBe("updated");
  put("tests-1.txt", "other");
  expect(() => readFlowProposal(root, 2, first)).toThrow();
  put("extra", "extra");
  expect(() => readFlowProposal(root, 2)).toThrow();
  unlinkSync(join(root, "extra"));
  unlinkSync(join(root, "source-1.txt"));
  symlinkSync(join(root, "tests-1.txt"), join(root, "source-1.txt"));
  expect(() => readFlowProposal(root, 2)).toThrow();
});
it("never sends an independent failure, inconclusive check or test mutation to the correction turn", () => {
  const { p } = fixture();
  const c: NativeCheck = {
    status: "blocked",
    issues: ["published-behavior"],
    published: before(p.published),
    independent: [red(p.independent.suite, "SECRET")],
  };
  const feedback = flowCorrection(c)!;
  expect(feedback.locked).toBe(true);
  expect(feedback.cases).toEqual(["race"]);
  const prompt = flowPrompt(
    "RN",
    { title: req.title, prd: req.prdMarkdown, decisions: [], units: p.units, requests: p.requests, pages: p.pages },
    feedback
  );
  expect(prompt).not.toContain("SECRET");
  expect(prompt).not.toContain(p.independent.suite);
  for (const issue of ["scope", "independent-behavior", "missing", "agent-controls"])
    expect(flowCorrection({ ...c, issues: [issue] })).toBeUndefined();
  expect(flowCorrection({ ...c, status: "inconclusive" })).toBeUndefined();
});
it("registers on loopback only, pins the confirmed request and rejects browser overrides", async () => {
  const { file, db, root, p } = fixture();
  const config = {
    port: 0,
    configPath: "agentic.config.example.yaml",
    seedDemo: false,
    sqlitePath: db,
    artifactsDir: root,
    nativeFlowFile: file,
  };
  await expect(startControlPlane({ ...config, host: "0.0.0.0" })).rejects.toThrow();
  const cp = await startControlPlane(config);
  try {
    const post = (path: string, data: unknown, origin = cp.url) =>
      fetch(cp.url + "/api/requirements" + path, {
        method: "POST",
        headers: { "Content-Type": "application/json", origin },
        body: JSON.stringify(data),
      });
    const { requirement: r } = (await (await post("", req)).json()) as {
      requirement: { reqId: string; clarifications: { id: string }[] };
    };
    expect(r.clarifications[0]!.id).toBe("RN-FLOW-01");
    const endpoint = "/" + r.reqId;
    expect((await post(endpoint + "/clarify", {})).ok).toBe(true);
    const dev = { revision: 1, driverMode: "native-codex" };
    for (const body of [
      { ...dev, source: "x/B.ts" },
      { ...dev, units: [] },
      { ...dev, driverMode: "mock" },
      { ...dev, autoAdvance: true },
    ])
      expect((await post(endpoint + "/dev", body)).ok).toBe(false);
    expect((await post(endpoint + "/dev", dev, "https://example.org")).status).toBe(403);
    writeFileSync(file, JSON.stringify({ ...p, requests: ["GET /changed"] }));
    expect((await post(endpoint + "/dev", dev)).ok).toBe(false);
  } finally {
    await cp.close();
  }
});
it.each(["preflight absent", "trust absent", "contract conflict", "combined conflict", "missing case", "engineering signal", "mismatched receipt", "verified", "corrected", "calibrated", "diagnostic"] as const)(
  "gates multi-file review at each checkpoint (%s)",
  async (mode) => {
    const { file, p, db, root } = fixture();
    const calibration = mode === "calibrated" || mode === "diagnostic";
    if (mode === "preflight absent" || mode === "trust absent" || (mode === "contract conflict" || mode === "combined conflict")) {
      p.preflight = "jest-v1";
      if (mode === "trust absent" || (mode === "contract conflict" || mode === "combined conflict")) {
        const witness = { unit: 0, method: "other", before: "yes", after: "no" };
        p.trust = { version: "async-v1", published: witness, independent: witness };
        if ((mode === "contract conflict" || mode === "combined conflict")) {
          p.calibration = "fixture-v1";
          p.contract = mode==="combined conflict" ? {
            version:"host-v2",
            boundaries:p.units.map((_,unit)=>({...witness,unit,method:"change "+unit})),
            probes:p.units.map((_,unit)=>({unit,tests:"test",method:"change "+unit,baseline:"assertion"})),
          } : {
            version: "host-v1", boundary: { ...witness, method: "race" },
            probes: p.units.map(() => ({ tests: "test", method: "race", baseline: "assertion" })),
          };
        }
        // A successful framework preflight must not substitute for the route evidence.
        vi.spyOn(runtime, "validPreflight").mockReturnValue(true);
      }
      writeFileSync(file, JSON.stringify(p));
    }
    if (calibration) {
      p.calibration = "fixture-v1";
      writeFileSync(file, JSON.stringify(p));
      vi.spyOn(runtime, "calibrationPlan").mockImplementation((_p, proposal) =>
        mode === "diagnostic"
          ? undefined
          : {
              proposal: {
                ...proposal,
                files: [
                  { source: "A", tests: "supplemented" },
                  { source: "B", tests: "control" },
                ],
              },
              method: "repro",
              suite: p.units[0]!.test,
              mock: "read",
              fixture: "abc",
              setup: "def",
            }
      );
    }
    const store = new RequirementLifecycleStore(db, { approvedModules: [p.module], nativeFlowModule: p.module });
    try {
      const r = store.createRequirement(req);
      store.confirmClarifications(r.reqId);
      vi.spyOn(runtime, "nativeSnapshot").mockReturnValue({ head: p.head, tree: p.tree });
      const control = plan(p);
      if ((mode === "contract conflict" || mode === "combined conflict")) {
        control.check.issues = [mode==="combined conflict"?"contract-combined-conflict":"contract-regression-conflict"];
        control.check.status = "inconclusive";
      }
      const good = before(p.published).map((v) => pass(v.suite, v.method));
      const original = [red(p.units[0]!.test, "repro"), pass(p.units[1]!.test, "control")];
      const passed = original.map((v) => pass(v.suite, v.method));
      let attempt = 0;
      const verify = vi.fn(async ({ stage }: { stage: string }): Promise<FlowReport> => {
        if (stage === "plan") return control;
        if (stage === "public" && ++attempt === 1 && mode === "corrected")
          return {
            head: p.head,
            tree: p.tree,
            diff: "first",
            check: {
              status: "blocked",
              issues: ["published-behavior"],
              original,
              tests: passed,
              published: before(p.published),
            },
          };
        if (stage === "public" && attempt === 1 && calibration)
          return {
            head: p.head,
            tree: p.tree,
            diff: "initial",
            check: {
              status: "inconclusive",
              issues: ["original-runtime"],
              original: [{ ...passed[0]!, kind: "runtime" }, passed[1]!],
              tests: passed,
              published: good,
              staticChecks: [],
            },
          };
        if (stage === "business")
          return { head: p.head, tree: p.tree, check: { ...control.check, status: "pass", issues: [] } };
        const check: NativeCheck =
          stage === "public"
            ? { status: "pass", issues: [], staticChecks: [], original, tests: passed, published: good }
            : {
                ...control.check,
                independent:
                  mode === "missing case"
                    ? [pass(p.independent.suite, "race")]
                    : before(p.independent).map((v) => pass(v.suite, v.method)),
              };
        return { head: p.head, tree: p.tree, diff: "review only", check };
      });
      const generate = vi.fn(async () => ({
        proposal: {
          chain: "from a to b",
          files: calibration
            ? [
                { source: "A", tests: "initial" },
                { source: "B", tests: "control" },
              ]
            : [],
        },
        promptHash: "hash",
        elapsedMs: 100,
        commands: 2,
        usage: { input: 10, cached: 0, output: 5 },
      }));
      const hash = "a".repeat(64),
        bundle = { sha256: hash, fingerprint: hash, size: 3 };
      const rebuild = vi.fn(async (_p: NativeFlow, _o: string, _d: string[], turn: { hash: string }) => ({
        draft: mode === "mismatched receipt" ? "wrong" : turn.hash,
        patch: sha256("review only"),
        baseline: hash,
        tests: control.baseline!.length + passed.length,
        fingerprint: hash,
        treeHash: hash,
        methods: hash,
        resourceCount: 2,
        resources: hash,
        ios: bundle,
        android: bundle,
        tools: { node: "local", pnpm: "local", lockfile: hash },
      }));
      if (mode === "engineering signal") {
        const fault = {stage:"jest", status:"signal", signal:"SIGSEGV", exitCode:null, startedAt:new Date().toISOString(),
          finishedAt:new Date().toISOString(), durationMs:10, samples:0, missed:2, resources:null} as const;
        rebuild.mockRejectedValueOnce(new EngineeringFailure(fault,[fault]));
      }
      const service = new FlowDrafts(store, p, file, root, [], {
        generate,
        verify,
        preflight: async () => "cli",
        rebuild,
      });
      const q = store.tasks;
      q.nativeSpec = (v) => service.spec(v);
      const job = q.submit(r.reqId, "dev", { driverMode: "native-codex", revision: 1 });
      const task = q.claim()!;
      expect(job.jobId).toBe(task.jobId);
      if (mode === "preflight absent" || mode === "trust absent" || (mode === "contract conflict" || mode === "combined conflict")) {
        await expect(q.execute(task, () => service.execute(task, new AbortController().signal))).rejects.toThrow(
          (mode === "contract conflict" || mode === "combined conflict") ? "既有回归冲突" : mode === "trust absent" ? "异步验收" : "预检"
        );
        expect(generate).not.toHaveBeenCalled();
        expect(rebuild).not.toHaveBeenCalled();
        expect(q.nativeRead(task.jobId, "reserve-1")).toBeFalsy();
        expect(q.nativeRead(task.jobId, "plan")).toBeFalsy();
        return;
      }
      const result = await q.execute(task, () => service.execute(task, new AbortController().signal));
      expect(result.status).toBe(["verified", "corrected", "calibrated"].includes(mode) ? "review" : "inconclusive");
      expect(generate).toHaveBeenCalledTimes(mode === "corrected" ? 2 : 1);
      expect(rebuild).toHaveBeenCalledTimes(mode === "missing case" || mode === "diagnostic" ? 0 : 1);
      if (mode === "engineering signal") {
        expect(service.view(task,true).engineeringFailure).toMatchObject({draft:result.hash, failed:{stage:"jest",signal:"SIGSEGV"}});
        expect(service.view(task,false).engineeringFailure).toBeUndefined();
        expect(q.nativeRead(task.jobId,"physical")).toBeFalsy();
        expect(await q.execute(task,()=>service.execute(task,new AbortController().signal))).toEqual(result);
        expect(rebuild).toHaveBeenCalledTimes(1);
      }
      if (calibration) {
        expect(service.view(task, true).plan?.maxTurns).toBe(1);
        expect(verify.mock.calls.map(([f]) => f.stage)).toEqual(
          mode === "calibrated" ? ["plan", "public", "public", "independent"] : ["plan", "public", "business"]
        );
        if (mode === "calibrated") {
          expect(result.correction).toBe("tests");
          expect(service.view(task, true).calibration).toMatchObject({
            hash: result.hash,
            parent: service.view(task, true).turns[0]!.hash,
          });
          expect(rebuild.mock.calls[0]![3].hash).toBe(result.hash);
          expect(service.view(task, false).calibration).toBe("pass");
        } else expect(service.view(task, false).business).toBe("pass");
      }
      expect(JSON.stringify(generate.mock.calls)).not.toContain("SECRET");
      expect(service.view(task, false).turns[0]!.diff).toBeUndefined();
      expect(store.getRequirement(r.reqId)?.candidate).toBeFalsy();
      expect(q.nativeDeliveryReceipt(task)).toBeUndefined();
      if (mode === "verified") {
        // Inject failure inside settlement. Neither a completed job nor a partial receipt may commit.
        const writer = new DatabaseSync(db);
        try {
          writer.exec(
            "CREATE TRIGGER receipt_fault BEFORE INSERT ON native_delivery_receipts BEGIN SELECT RAISE(ABORT, 'injected'); END"
          );
          expect(() => q.settle(task, result)).toThrow("injected");
          expect(q.get(task.jobId).status).toBe("running");
          expect(q.result(task.jobId)).toBeUndefined();
          writer.exec("DROP TRIGGER receipt_fault");
        } finally {
          writer.close();
        }
      }
      q.settle(task, result);
      const terminal = q.get(job.jobId);
      const proof = q.nativeDeliveryReceipt(terminal)!;
      expect(proof.status).toBe("completed");
      expect(proof.calls).toBe(generate.mock.calls.length);
      q.settle(task, { status: "substitution" });
      expect(q.nativeDeliveryReceipt(terminal)).toEqual(proof);
      if (mode === "verified") {
        const expected = { jobId: job.jobId, reqId: r.reqId, revision: job.revision, policy: service.policy };
        const config = { port: 0, seedDemo: false, sqlitePath: db, artifactsDir: root, nativeFlowFile: file };
        let cp = await startControlPlane(config);
        const retries: string[] = [];
        let gets = 0;
        try {
          const loaded = await readNativeJob(cp.url, expected, {
            onRetry: (f) => retries.push(f.cause),
            request: async (url, init) => {
              expect(init?.method).toBe("GET");
              const response = await fetch(url, init);
              if (++gets === 1) {
                await response.text();
                throw Object.assign(new TypeError("fetch failed"), { cause: { code: "ECONNRESET" } });
              }
              if (gets === 2) {
                await response.text();
                return new Response("", { status: 503 });
              }
              return response;
            },
          });
          expect(retries).toEqual(["transport/ECONNRESET", "HTTP 503"]);
          expect(loaded.nativeReceipt).toEqual(proof);
          expect(() => validateNativeJob({ ...loaded, result: { status: "blocked" } }, expected)).toThrow();
          expect(() => validateNativeJob({ ...loaded, nativeReceipt: undefined }, expected)).toThrow();
          expect(() => validateNativeJob(loaded, { ...expected, reqId: "other" })).toThrow();
          await cp.close();
          cp = await startControlPlane(config);
          expect(await readNativeJob(cp.url, expected)).toEqual(loaded);
          expect(q.list(r.reqId)).toHaveLength(1);
          expect(generate).toHaveBeenCalledTimes(1);
          expect(rebuild).toHaveBeenCalledTimes(1);
          const writer = new DatabaseSync(db);
          try {
            expect(() => writer.exec("DELETE FROM native_delivery_receipts")).toThrow("immutable");
            writer.exec("UPDATE native_steps SET hash='bad' WHERE step='physical'");
            expect(() => q.nativeDeliveryReceipt(terminal)).toThrow("校验失败");
          } finally {
            writer.close();
          }
        } finally {
          await cp.close();
        }
      }
    } finally {
      store.close();
    }
  }
);

it("permits scoped call history observation only for a known mock and denies writes, escape and selection", () => {
  const target = { path: "x/A.ts", original: "export const x=1;" };
  const inspect = (op: string, source = "read", flow = true) => {
    const fixture = {
      suite: "x/__tests__/A.test.ts",
      original: "jest.mocked(read).mockResolvedValue([]);",
      tests:
        "it('test',()=>{const log=jest.mocked(" +
        source +
        ");const n=log.mock.calls.length;" +
        op +
        " expect(1).toBe(1);});",
    };
    return checkNativeDraft(target, fixture, "export const x=2;", flow ? ["x/B.ts"] : []);
  };
  const valid = "expect(log.mock.calls.slice(n)).toEqual([]);expect(log.mock.calls.length-n).toBe(0);";
  expect(inspect(valid)).toEqual([]);
  expect(inspect(valid, "read", false)).toContain("jest-setup");
  expect(inspect(valid, "unregistered")).toContain("jest-setup");
  for (const bad of [
    "log.mockClear();",
    "log.mock.calls.length=0;",
    "log.mock.calls.splice(0);",
    "const copy=log;",
    "log.mock.calls[0]=[];",
    "return log;",
    "expect(log.mock.calls.slice(erase())).toEqual([]);",
    "log.mockImplementation(other);",
    "const raw=log.mock.calls;",
    "delete log.mock.calls.length;",
  ])
    expect(inspect(bad)).toContain("jest-setup");
});
it("requires both Jest 29 reports for promise assertions and never treats an exception as red evidence", () => {
  const msg =
    "expect(received).rejects.toThrow()\n\nReceived promise resolved instead of rejected\nResolved to value: []";
  const value = "expect(received).resolves.toEqual(expected) // deep equality\n\n- Expected\n+ Received";
  const sample = (message: string, details: object) => ({
    status: "failed",
    failureDetails: [details],
    failureMessages: ["Error: " + message + "\n    at test (suite.ts:10:2)"],
  });
  const rejected = sample(msg, { message: msg });
  expect(classifyJestFailure(rejected).kind).toBe("missing");
  expect(classifyJestFailure(rejected, true)).toEqual({
    kind: "assertion",
    matcher: "rejects.toThrow",
    via: "jest29-promise",
  });
  const structured = { message: value, name: "toEqual", pass: false, actual: [0], expected: [1] };
  expect(classifyJestFailure(sample(value, { matcherResult: structured }), true).kind).toBe("assertion");
  for (const bad of [
    sample(msg, {}),
    sample(msg, { message: msg + "!" }),
    sample("TypeError: boom", { message: msg }),
    sample(value, { matcherResult: { ...structured, pass: true } }),
    sample(value, { matcherResult: { ...structured, name: "toBe" } }),
    sample("expect(received).resolves.toEqual()\n\nReceived promise rejected instead of resolved", { message: msg }),
  ])
    expect(classifyJestFailure(bad, true).kind).not.toBe("assertion");
});

it("keeps a failed receipt across an authorized recovery without treating it as the new result", () => {
  const { p, file, db, root } = fixture();
  const store = new RequirementLifecycleStore(db, { approvedModules: [p.module], nativeFlowModule: p.module });
  try {
    const r = store.createRequirement(req);
    store.confirmClarifications(r.reqId);
    const service = new FlowDrafts(store, p, file, root, []);
    const q = store.tasks;
    q.nativeSpec = (v) => service.spec(v);
    const job = q.submit(r.reqId, "dev", { driverMode: "native-codex", revision: 1 });
    const t = q.claim()!;
    q.settle(t, undefined, new Error("first failure"));
    const first = q.nativeDeliveryReceipt(q.get(job.jobId))!;
    expect(first).toMatchObject({ status: "failed", recovery: 0, calls: 0 });
    const queued = q.retry(job.jobId, true);
    expect(q.nativeDeliveryReceipt(queued)).toBeUndefined();
    const next = q.claim()!;
    q.settle(next, undefined, new Error("second failure"));
    const second = q.nativeDeliveryReceipt(q.get(job.jobId))!;
    expect(second).toMatchObject({ status: "failed", recovery: 1, calls: 0 });
    expect(first.hash).not.toEqual(second.hash);
    const db2 = new DatabaseSync(db, { readOnly: true });
    try {
      expect(
        db2
          .prepare("SELECT recovery,evidence FROM native_delivery_receipts ORDER BY recovery")
          .all()
          .map((row) => JSON.parse(String(row.evidence)))
      ).toEqual([first, second]);
    } finally {
      db2.close();
    }
  } finally {
    store.close();
  }
});
