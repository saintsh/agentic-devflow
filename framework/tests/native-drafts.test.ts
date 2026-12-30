import { DatabaseSync } from "node:sqlite";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { startControlPlane } from "@client-agent-os/control-plane";
import { digest } from "@client-agent-os/verifier-engine";
import { RequirementLifecycleStore, type Task, computeReleaseReadiness, prepare } from "@client-agent-os/durable-engine";
import { isolatedProcess, nativePrompt, readNativeProposal, type NativeTurn } from "@client-agent-os/cli-drivers";
import { caseDigest, publicCorrection, keepsCoverage, type NativeProfile, type NativeWork, type NativeCheck } from "@client-agent-os/verifier-engine/native";
import { NativeDrafts } from "../apps/control-plane/src/native-drafts.js";

const clean: (() => void | Promise<void>)[] = [];
afterEach(async () => { while (clean.length) await clean.pop()!(); });
const req = { title: "展示", prdMarkdown: "过滤空白值", targetModule: "reference/display", platforms: ["ios", "android"] as ("ios" | "android")[] };
const dev = { driverMode: "native-codex", revision: 1 };
const draft = { source: "export const n = 1;", tests: "it('a', ()=>expect(n).toBe(1));",
  meta: { source: "a.ts", test: "__tests__/a.test.ts", suites: ["__tests__/a.test.ts"], chain: "screen calls reader" } };
const turn: NativeTurn = { proposal: draft, promptHash: "a".repeat(64), commands: 3, elapsedMs: 22,
  usage: { input: 120, cached: null, output: 20 } };
const green = { suite: draft.meta.test, method: "empty value", kind: "pass" as const };
const red = { ...green, kind: "assertion" as const, matcher: "toBe", via: "structured" as const };
const success: NativeCheck = { status: "pass", issues: [], regression: 3, independentMethods: caseDigest([green]), independent: [green], original: [red],
  published: [green], tests: [green], callers: [{ suite: draft.meta.test, method: "caller", outcome: "preserved" }] };
const business: NativeCheck = { status: "blocked", issues: ["public-behavior"], original: [red], published: [red] };
function fixture() {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "aos-native-test-")));
  clean.push(() => rmSync(root, { force: true, recursive: true }));
  const repo = join(root, "repo"), file = join(root, "profile.json"), db = join(root, "jobs.sqlite");
  mkdirSync(join(repo, "apps/reference/RN"), { recursive: true });
  const profile: NativeProfile = { version: "reference.draft.v1", module: req.targetModule, repo, head: "a".repeat(40),
    tree: "b".repeat(64), mode: "review", source: draft.meta.source, reference: draft.meta.test,
    requirement: digest([req.title, req.prdMarkdown, [req.prdMarkdown]]), required: [], published: "public",
    independent: "SECRET", callers: [{ suite: draft.meta.test, tests: "SECRET", methods: ["caller"] }] };
  writeFileSync(file, JSON.stringify(profile));
  const open = () => {
    const store = new RequirementLifecycleStore(db, { approvedModules: [req.targetModule] });
    clean.push(() => store.close());
    return store;
  };
  const store = open(), jobs = store.tasks;
  const r = store.createRequirement(req);
  store.confirmClarifications(r.reqId);
  const generate = vi.fn(async () => turn);
  const verify = vi.fn(async (_w: NativeWork) => ({ tree: profile.tree, head: profile.head, check: success, diff: "only-rd" }));
  const ports = { generate, verify, preflight: async () => "cli" };
  const service = new NativeDrafts(store, profile, file, false, [db], ports);
  const submit = () => jobs.submit(r.reqId, "dev", dev);
  const execute = (j: Task) => jobs.execute(j, () => service.execute(j, new AbortController().signal));
  return { root, profile, file, db, open, store, jobs, id: r.reqId, generate, verify, ports, service, submit, execute };
}

it("deduplicates automation and manual submissions and never promotes a draft", async () => {
  const f = fixture();
  f.store.automation(f.id, 1, "start", { template: "extension", driverMode: dev.driverMode, requestedBy: "local",
    state: "running", policy: "m1.1" });
  let task = f.jobs.claim()!;
  while (task.kind === "preparation") {
    f.jobs.settle(task, {});
    task = f.jobs.claim()!;
  }
  expect(f.submit().jobId).toBe(task.jobId);
  const result = await f.execute(task);
  f.jobs.settle(task, result);
  expect(result.status).toBe("review");
  expect(f.generate).toHaveBeenCalledOnce();
  expect(f.submit().jobId).toBe(task.jobId);
  expect(f.service.view(f.jobs.get(task.jobId), true).turns[0]?.diff).toBe("only-rd");
  expect(JSON.stringify(f.service.view(f.jobs.get(task.jobId), false))).not.toContain("only-rd");
  const r = f.store.getRequirement(f.id)!;
  expect(prepare(r, "impact").summary).toContain("React Native");
  expect(prepare(r, "design").summary).toContain("未验证");
  expect(r.testCases).toMatchObject([{ layer: "rn_jest", status: "uncovered" }]);
  expect(f.store.cockpit(r).role).toBe("rd");
  expect(f.store.buildWorkspaceOverview("rd").inbox).toMatchObject([{ itemRefId: task.jobId, badge: "草稿复核" }]);
  expect(f.store.buildWorkspaceOverview("qa").inbox).toHaveLength(0);
  expect(r.execution).toBe("NOT_RUN");
  expect(r.candidate).toBeUndefined();
  expect(computeReleaseReadiness(r)).toMatchObject({ codeVerified: false, readyForQa: false });
  f.store.revise(f.id, 1, { prdMarkdown: "新需求", figmaUrl: "", figmaFrameName: "" });
  expect(f.store.buildWorkspaceOverview("rd").inbox).toHaveLength(0);
  expect(f.service.view(f.jobs.get(task.jobId), true)).toMatchObject({ stale: true, turns: [{ hash: result.hash }] });
});

it("permits one locked repair, with only public feedback, and retains both turns", async () => {
  const f = fixture();
  f.verify.mockImplementation(async w => ({ ...f.profile, check: w.stage === "public" && !w.prior ? business : success, diff: "diff" }));
  f.generate.mockResolvedValueOnce(turn).mockResolvedValueOnce({ ...turn, proposal: { ...draft, source: "changed" } });
  f.submit();
  const t = f.jobs.claim()!;
  const result = await f.execute(t);
  expect(result.correction).toBe("business");
  expect(f.jobs.get(t.jobId).calls).toBe(2);
  expect(f.service.view(t, true).turns).toHaveLength(2);
  const args = f.generate.mock.calls[1] as unknown as unknown[];
  expect(args[3]).toMatchObject({ feedback: { locked: true, cases: ["empty value"] } });
  expect(JSON.stringify(args[3])).not.toContain("SECRET");
  expect(() => f.jobs.execute(t, () => f.jobs.nativeStep("reserve-3", {}, "retry"))).toThrow();
});

it("blocks a lost caller and refuses missing independent evidence without another call", async () => {
  for (const missing of [true, false]) {
    const f = fixture();
    const check: NativeCheck = missing ? { ...success, callers: [] } : { ...success, status: "blocked", issues: ["caller-regression"] };
    f.verify.mockImplementation(async w => ({ ...f.profile, check: w.stage === "independent" ? check : success, diff: "diff" }));
    f.submit();
    expect((await f.execute(f.jobs.claim()!)).status).toBe(missing ? "inconclusive" : "blocked");
    expect(f.generate).toHaveBeenCalledOnce();
  }
});

it("rejects late results after cancellation, revision, lease loss and module withdrawal", async () => {
  for (const action of ["cancel", "revise", "expire", "withdraw"]) {
    const f = fixture();
    const { jobId } = f.submit(), t = f.jobs.claim()!;
    f.generate.mockImplementation(async () => {
      if (action === "cancel") f.jobs.cancel(jobId);
      if (action === "revise") f.store.revise(f.id, 1, { prdMarkdown: "新规则", figmaUrl: "", figmaFrameName: "" });
      if (action === "expire") expire(f.db, jobId);
      if (action === "withdraw") writeFileSync(f.file, JSON.stringify({ ...f.profile, mode: "shadow" }));
      return turn;
    });
    await expect(f.execute(t)).rejects.toThrow();
    f.jobs.settle(t, undefined, Error("stopped"));
    expect(f.jobs.nativeRead(jobId, "turn-1")).toBeUndefined();
    expect(f.store.getRequirement(f.id)?.candidate).toBeUndefined();
    expect(() => f.jobs.retry(jobId, true)).toThrow();
  }
});
function expire(db: string, job: string) {
  const connection = new DatabaseSync(db);
  connection.prepare("UPDATE lifecycle_jobs SET data=json_set(data,'$.leaseUntil',1) WHERE id=?").run(job);
  connection.close();
}

it("recovers a sealed turn under a new lease after restart, never replays an ambiguous call", async () => {
  for (const sealed of [true, false]) {
    const f = fixture();
    const { jobId } = f.submit(), t = f.jobs.claim()!;
    f.jobs.execute(t, () => {
      f.jobs.nativeStep("plan", { mode: "review", baselineTests: 3, independentMethods: caseDigest([green]) }, "plan");
      f.jobs.nativeStep("reserve-1", {}, "start");
      if (sealed) f.jobs.nativeStep("turn-1", { ...turn, hash: "sealed" }, "seal");
    });
    expire(f.db, jobId);
    const store = f.open();
    const service = new NativeDrafts(store, f.profile, f.file, false, [], f.ports);
    store.tasks.recover();
    if (sealed) {
      const next = store.tasks.claim()!;
      expect(next.lease).not.toBe(t.lease);
      expect((await store.tasks.execute(next, () => service.execute(next, new AbortController().signal))).status).toBe("review");
      expect(() => f.jobs.execute(t, () => f.jobs.nativeStep("late", {}, "late"))).toThrow();
    } else {
      expect(store.tasks.get(jobId).status).toBe("blocked");
      expect(() => store.tasks.retry(jobId, true)).toThrow();
    }
    expect(f.generate).not.toHaveBeenCalled();
  }
});
it("protects the HTTP task boundary and does not switch an unauthorized Reference request to mock", async () => {
  const f = fixture();
  const cp = await startControlPlane({ port: 0, configPath: "agentic.config.example.yaml", seedDemo: false,
    sqlitePath: f.db, artifactsDir: f.root, nativeProfileFile: f.file });
  clean.push(cp.close);
  const send = (path: string, body: unknown, origin = cp.url) => fetch(cp.url + "/api/requirements/" + f.id + path,
    { method: "POST", headers: { "content-type": "application/json", origin }, body: JSON.stringify(body) });
  for (const body of [{ ...dev, command: "echo" }, { ...dev, repo: "/tmp" }, { ...dev, hidden: "tests" },
    { ...dev, revision: 42 }, { ...dev, driverMode: "mock" }, { ...dev, runLiveTier0Gradle: true }])
    expect((await send("/dev", body)).ok).toBe(false);
  expect((await send("/dev", dev, "https://example.org")).status).toBe(403);
  expect((await send("/clarify", { autoDevelop: true })).ok).toBe(false);
  expect((await send("/qa/bugs", dev)).ok).toBe(false);
  expect((await send("/dev", dev)).status).toBe(202);
  const job = f.jobs.list(f.id)[0]!;
  expect((await (await send("/dev", dev)).json()).jobId).toBe(job.jobId);
  expect(f.jobs.list(f.id)).toHaveLength(1);
  const view = await fetch(cp.url + "/api/jobs/" + job.jobId + "/proposals");
  expect(view.headers.get("cache-control")).toBe("no-store");
  expect(await view.text()).not.toContain("SECRET");
});

it("keeps non-public or mixed issues out of repair prompts and preserves controls", () => {
  expect(publicCorrection(business)?.locked).toBe(true);
  expect(publicCorrection({ ...business, issues: ["public-behavior", "independent"] })).toBeUndefined();
  expect(publicCorrection({ ...business, status: "inconclusive" })).toBeUndefined();
  expect(publicCorrection({ ...business, issues: ["static"], staticChecks: ["TS123"] })?.locked).toBe(false);
  expect(keepsCoverage(success, { ...success, original: [green] })).toBe(false);
  const prompt = nativePrompt("/RN", { title: req.title, prd: req.prdMarkdown, decisions: [], ...{ secret: "SECRET" } });
  expect(prompt).not.toContain("SECRET");
});

it("requires three regular output files and rejects changed locked tests and aliases", () => {
  const f = fixture();
  const cwd = join(f.root, "session");
  mkdirSync(cwd);
  const path = (s: string) => join(cwd, s);
  writeFileSync(path("proposal.json"), JSON.stringify(draft.meta));
  writeFileSync(path("source.txt"), draft.source);
  writeFileSync(path("tests.txt"), draft.tests);
  expect(readNativeProposal(cwd)).toEqual(draft);
  writeFileSync(path("tests.txt"), "changed");
  expect(() => readNativeProposal(cwd, draft, true)).toThrow();
  rmSync(path("tests.txt"));
  symlinkSync(f.file, path("tests.txt"));
  expect(() => readNativeProposal(cwd)).toThrow();
  writeFileSync(path("extra"), "unexpected");
  expect(() => readNativeProposal(cwd)).toThrow();
});

it("aborts a live process and enforces an independent deadline", async () => {
  const f = fixture(), controller = new AbortController();
  const call = () => isolatedProcess(process.execPath, ["-e", "setInterval(()=>{}, 5000)"],
    { cwd: f.root, timeoutMs: 150, signal: controller.signal });
  await expect(call()).rejects.toThrow(/超时/);
  const running = call();
  controller.abort();
  await expect(running).rejects.toThrow(/取消/);
});
it("withholds shadow diffs, uses no personal account for team jobs and limits a revision to one run", async () => {
  const f = fixture();
  const shadow = { ...f.profile, mode: "shadow" as const };
  writeFileSync(f.file, JSON.stringify(shadow));
  new NativeDrafts(f.store, shadow, f.file, true, [f.db], f.ports);
  expect(f.submit).toThrow(/团队/);
  const service = new NativeDrafts(f.store, shadow, f.file, false, [f.db], f.ports);
  f.submit();
  const task = f.jobs.claim()!;
  const result = await f.jobs.execute(task, () => service.execute(task, new AbortController().signal));
  f.jobs.settle(task, result);
  expect(result.status).toBe("shadow");
  expect(f.store.buildWorkspaceOverview("rd").inbox).toHaveLength(0);
  const view = service.view(f.jobs.get(task.jobId), true);
  expect(view.independent).toBe("pass");
  expect(view.turns[0]?.diff).toBeUndefined();
  writeFileSync(f.file, JSON.stringify(f.profile));
  new NativeDrafts(f.store, f.profile, f.file, false, [f.db], f.ports);
  expect(f.submit).toThrow(/修订需求/);
  expect(f.generate).toHaveBeenCalledOnce();
});

it("treats mismatched or conflicting caller identities as a stop and reports missing evidence to the reviewer", async () => {
  for (const kind of ["missing", "renamed", "duplicate", "lost", "independent"] as const) {
    const f = fixture();
    const caller = success.callers![0]!;
    const check: NativeCheck = { ...success, callers: kind === "missing" ? [{ ...caller, outcome: "missing" }] :
      kind === "renamed" ? [{ ...caller, suite: "different.ts" }] : kind === "duplicate" ? [caller, caller] :
        kind === "lost" ? [{ ...caller, outcome: "lost" }] : [caller],
      independent: kind === "independent" ? [{ ...green, method: "unregistered" }] : [green] };
    f.verify.mockImplementation(async w => ({ ...f.profile, check: w.stage === "independent" ? check : success, diff: "diff" }));
    f.submit();
    const task = f.jobs.claim()!;
    const result = await f.execute(task);
    f.jobs.settle(task, result);
    const status = kind === "lost" ? "blocked" : "inconclusive";
    expect(f.service.view(f.jobs.get(task.jobId), true)).toMatchObject({ outcome: { status }, independent: { status } });
    expect(f.store.buildWorkspaceOverview("rd").inbox).toMatchObject([{ itemRefId: task.jobId, badge: "原生任务接管" }]);
    expect(f.generate).toHaveBeenCalledOnce();
    expect(f.store.getRequirement(f.id)!.candidate).toBeUndefined();
  }
});
it("requires an intact sealed outcome and an active authorization through settlement", async () => {
  for (const mode of ["mismatch", "withdraw", "corrupt"] as const) {
    const f = fixture();
    f.submit();
    const t = f.jobs.claim()!;
    const outcome = await f.execute(t);
    if (mode === "withdraw") rmSync(f.file);
    f.jobs.settle(t, mode === "mismatch" ? { ...outcome, hash: "other" } : outcome);
    if (mode === "corrupt") {
      const connection = new DatabaseSync(f.db);
      connection.prepare("UPDATE native_steps SET payload='{}' WHERE job=? AND step='outcome'").run(t.jobId);
      connection.close();
      expect(() => f.service.view(f.jobs.get(t.jobId), true)).toThrow(/记录校验/);
    } else {
      expect(f.jobs.get(t.jobId).status).toBe(mode === "withdraw" ? "superseded" : "blocked");
      expect(f.service.view(f.jobs.get(t.jobId), true).outcome).toBeUndefined();
    }
    expect(f.store.buildWorkspaceOverview("rd").inbox[0]?.badge).toBe("原生任务接管");
    expect(f.store.getRequirement(f.id)!.candidate).toBeUndefined();
  }
});
