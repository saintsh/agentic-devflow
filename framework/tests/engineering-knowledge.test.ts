import { RequirementLifecycleStore } from "@client-agent-os/durable-engine";
import { NativeDrafts } from "../apps/control-plane/src/native-drafts.js";
import { digest } from "@client-agent-os/verifier-engine";
import type { NativeProfile } from "@client-agent-os/verifier-engine/native";
import { mkdtempSync, mkdirSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { tmpdir } from "node:os";
import { DatabaseSync } from "node:sqlite";
import { afterEach, expect, it } from "vitest";
import { startControlPlane } from "@client-agent-os/control-plane";
import { engineeringContext, searchKnowledge, knowledgeHash, knowledgeState } from "@client-agent-os/context-memory";
import { prepareKnowledgeTurn, knowledgeForRequirement } from "../apps/control-plane/src/knowledge-context.js";
import { collectKnowledge } from "../apps/control-plane/src/knowledge-sources.js";
import { buildKnowledge, EngineeringLibrary, changeKnowledge } from "../apps/control-plane/src/engineering-library.js";
const temp: string[] = [];
afterEach(() => {
  for (const d of temp.splice(0)) rmSync(d, { recursive: true, force: true });
});

function fixture(status = "pass") {
  const folder = realpathSync(mkdtempSync(join(tmpdir(), "engineering-kb-")));
  temp.push(folder);
  const root = join(folder, "flow"),
    file = join(folder, "library.db");
  const put = (path: string, data: unknown) => {
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, JSON.stringify(data));
    return knowledgeHash(data);
  };
  const id = "favorite",
    targetModule = "reference/favorite",
    snapshot = { tree: "f".repeat(64), head: "c".repeat(40) };
  const profileFile = join(root, id, "profile.json");
  const profile = put(profileFile, {
    module: targetModule,
    ...snapshot,
    requests: ["setFavoriteItem"],
    pages: ["详情收藏"],
    units: [{ source: "feature/FavoriteStore.ts" }],
    independent: "DO_NOT_INCLUDE",
  });
  const req = {
    title: "收藏状态同步",
    prdMarkdown: "写入成功后不得由过期请求覆盖。",
    targetModule,
    platforms: ["android", "ios"] as ("android" | "ios")[],
  };
  const base = { id, jobId: "job-1", status: "completed", outcome: "review" };
  const keys = { id, profile, baselineId: "baseline", policy: "policy" };
  const source = put(join(root, "frozen.json"), { snapshot, members: [{ ...keys, request: req, holdout: "base" }] });
  const completion = put(join(root, id, "finished.json"), base);
  const seal = put(join(root, "finished.json"), { pin: source, members: [completion] });
  const receipt = join(folder, "result.json"),
    holdout = join(folder, "holdout.json");
  const sources = ["production-fingerprint"];
  const evidence = put(join(folder, "holdout", id + ".json"), {
    status: "complete",
    sources,
    rows: [{ kind: status, method: "HIDDEN_CASE" }],
  });
  const holdoutHash = put(holdout, {
    pin: source,
    seal,
    rows: [{ id, baseline: "base", first: true, sources, evidence, verdict: "confirmed" }],
  });
  const expected = put(receipt, {
    snapshot,
    freeze: source,
    seal,
    results: [
      {
        ...keys,
        ...base,
        holdoutBaseline: "base",
        title: req.title,
        reqId: "REQ-ONE",
        business: { status: "pass", independent: { passed: 1, total: 1 } },
        finishedAt: new Date(Date.now() - 60000).toISOString(),
        after: { delivery: true },
        first: { delivery: true },
        turns: [{ sources }],
      },
    ],
  });
  const plan = {
    schema: "engineering-knowledge-v1",
    product: "org.example.reference",
    delivery: { receipt, expected, root, holdout, holdoutHash },
  };
  const task = { ...req, title: "收藏状态变更后旧回复仍覆盖当前结果", reqId: "REQ-NEW" };
  const q = { scope: targetModule, text: task.title, ...snapshot, platforms: req.platforms };
  const stamp = { module: targetModule, ...snapshot };
  const open = () => {
    buildKnowledge(plan, file);
    return new EngineeringLibrary(file);
  };
  return { plan, file, folder, open, q, task, stamp, profileFile, req };
}
it("extracts stable public lessons only when evidence agrees across the independent run", () => {
  const f = fixture(),
    db = f.open(),
    view = db.view();
  expect(view.items[0]?.state).toBe("verified");
  expect(knowledgeHash(collectKnowledge(f.plan))).toEqual(view.digest);
  expect(() => buildKnowledge(f.plan, f.file)).toThrow();
  const query = JSON.stringify(view);
  for (const word of ["DO_NOT_INCLUDE", "HIDDEN_CASE", f.folder]) expect(query).not.toContain(word);
  expect(db.context(f.q).block).toContain("REQ-ONE");
  expect(db.lookup({ text: "setFavoriteItem" }).hits[0]?.state).toBe("unbound");
  expect(db.context({ text: "setFavoriteItem" }).block).toBe("");
});
it("an independent failure cannot inherit a confirmed label", () => {
  const f = fixture("assertion"),
    db = f.open();
  expect(db.lookup(f.q).hits[0]?.state).toBe("pending");
  expect(db.context(f.q).citations).toHaveLength(0);
});
it("fails closed on different source proof and after live evidence drift", () => {
  const f = fixture(),
    db = f.open();
  expect(() => collectKnowledge({ ...f.plan, delivery: { ...f.plan.delivery, expected: "0".repeat(64) } })).toThrow();
  const old = readFileSync(f.profileFile);
  writeFileSync(f.profileFile, "{}");
  expect(() => collectKnowledge(f.plan)).toThrow();
  expect(db.view().items[0]?.state).toBe("invalid");
  expect(db.lookup(f.q).hits).toHaveLength(0);
  rmSync(f.profileFile);
  expect(db.context(f.q).block).toBe("");
  const replacement = join(f.folder, "copy");
  writeFileSync(replacement, old);
  symlinkSync(replacement, f.profileFile);
  expect(db.context(f.q).block).toBe("");
});
it("enforces scope, exact baseline, self-exclusion and time boundaries", () => {
  const f = fixture(),
    db = f.open(),
    k = db.view().items[0]!;
  const expires = Date.parse(k.expiresAt);
  expect(knowledgeState(k, expires - 1, false)).toBe("verified");
  expect(knowledgeState(k, expires, false)).toBe("expired");
  expect(knowledgeState(k, Date.parse(k.observedAt) - 1, false)).toBe("future");
  expect(engineeringContext(db.view(new Date(expires)), f.q).citations).toEqual([]);
  for (const diff of [
    { head: undefined },
    { tree: "d".repeat(64) },
    { scope: "reference/x" },
    { platforms: ["harmonyos" as const] },
    { requirementId: "REQ-ONE" },
    { requirementId: "REQ-TWO", text: f.req.title + " " + f.req.prdMarkdown },
    { version: "1.0.2" },
  ]) {
    expect(db.context({ ...f.q, ...diff }).block).toBe("");
  }
  expect(searchKnowledge(db.view(), { text: "完全无关的采矿设备" })).toEqual([]);
});
it("never mutates the contract and discards a turn when its citation is withdrawn", () => {
  const f = fixture(),
    db = f.open(),
    before = structuredClone(f.task);
  const turn = prepareKnowledgeTurn(db, f.task, f.stamp);
  expect(turn.prd).toContain("历史验收参考");
  expect(turn.receipt?.citations).toEqual(knowledgeForRequirement(db, f.task, f.stamp).citations);
  expect(knowledgeForRequirement(db, f.task).citations).toEqual([]);
  expect(prepareKnowledgeTurn(undefined, f.task, f.stamp).prd).toEqual(f.task.prdMarkdown);
  expect(f.task).toEqual(before);
  turn.check();
  changeKnowledge(f.file, { id: "requirement/favorite", reason: "outdated", action: "pause" }, 0);
  expect(() => turn.check()).toThrow("失效");
  expect(prepareKnowledgeTurn(db, f.task, f.stamp).prd).toBe(f.task.prdMarkdown);
});
it("preserves withdrawals across restart, rejects stale writers, terminal restores and truncated history", () => {
  const f = fixture();
  f.open();
  const change = (action: string, reason: string, rev: number) =>
    changeKnowledge(f.file, { id: "requirement/favorite", action, reason }, rev);
  change("pause", "regression", 0);
  const again = new EngineeringLibrary(f.file);
  expect(again.view().items[0]?.state).toBe("paused");
  expect(() => change("restore", "rechecked", 0)).toThrow();
  expect(() => change("restore", "outdated", 1)).toThrow();
  change("restore", "rechecked", 1);
  expect(again.context(f.q).citations).toHaveLength(1);
  change("retire", "superseded", 2);
  expect(() => change("restore", "rechecked", 3)).toThrow();
  expect(again.view().items[0]?.state).toBe("retired");
  const writer = new DatabaseSync(f.file);
  try {
    writer.exec("DELETE FROM controls WHERE revision = 3");
  } finally {
    writer.close();
  }
  expect(() => again.view()).toThrow();
  expect(() => new EngineeringLibrary(f.file)).toThrow();
});
it("allows local read and search only and never accepts query-side activation, paths or a forged clock", async () => {
  const f = fixture();
  f.open();
  const options = {
    port: 0,
    seedDemo: false,
    knowledgeFile: f.file,
    sqlitePath: join(f.folder, "app.db"),
    artifactsDir: join(f.folder, "data"),
  };
  const cp = await startControlPlane(options);
  const root = "/api/engineering-knowledge";
  try {
    const url = cp.url + root;
    const res = await fetch(url);
    expect(res.headers.get("cache-control")).toBe("no-store");
    expect(res.headers.has("access-control-allow-origin")).toBe(false);
    expect(await res.json()).toMatchObject({ revision: 0, items: [{ state: "verified" }] });
    expect((await fetch(url + "?file=anything")).status).toBe(400);
    expect((await fetch(url, { headers: { origin: "https://other.invalid" } })).status).toBe(403);
    expect((await fetch(url + "/control", { method: "POST" })).status).toBe(405);
    const lookup = (body: unknown) =>
      fetch(url + "/search", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
      });
    const text = f.q.text;
    for (const extra of [
      { now: "2026-10-10" },
      { file: "test" },
      { head: f.q.head },
      { scope: f.q.scope },
      { action: "restore" },
    ]) {
      expect((await lookup({ text, ...extra })).status).toBe(400);
    }
    expect(await (await lookup({ text })).json()).toMatchObject({ hits: [{ state: "unbound" }] });
  } finally {
    await cp.close();
  }
  const team = await startControlPlane({
    ...options,
    knowledgeFile: "missing",
    team: { space: "team", members: [{ id: "tester", role: "qa", tokenSha256: "0".repeat(64) }] },
  });
  try {
    expect((await fetch(team.url + root)).status).toBe(404);
  } finally {
    await team.close();
  }
});

it("records citations on a real draft job and refuses the result if paused while the provider is running", async () => {
  const f = fixture(),
    lib = f.open(),
    repo = join(f.folder, "app"),
    db = join(f.folder, "tasks.db");
  mkdirSync(join(repo, "apps/reference/RN"), { recursive: true });
  const input = {
    title: f.task.title,
    prdMarkdown: f.task.prdMarkdown,
    platforms: f.task.platforms,
    targetModule: f.task.targetModule,
  };
  const profile: NativeProfile = {
    ...f.stamp,
    repo,
    version: "reference.draft.v1",
    mode: "review",
    source: "a.ts",
    reference: "__tests__/a.test.ts",
    requirement: digest([input.title, input.prdMarkdown, [input.prdMarkdown]]),
    required: [],
    published: "public",
    independent: "secret",
    callers: [{ suite: "__tests__/a.test.ts", tests: "hidden", methods: ["caller"] }],
  };
  const file = join(f.folder, "native.json");
  writeFileSync(file, JSON.stringify(profile));
  const store = new RequirementLifecycleStore(db, { approvedModules: [input.targetModule] });
  try {
    const r = store.createRequirement(input);
    store.confirmClarifications(r.reqId);
    let seen = "";
    const service = new NativeDrafts(
      store,
      profile,
      file,
      false,
      [db],
      {
        preflight: async () => "local-fixture",
        verify: async () => ({
          head: profile.head,
          tree: profile.tree,
          check: { status: "pass", issues: [], regression: 2, independentMethods: "ok" },
        }),
        generate: async (_, request) => {
          seen = request.prd;
          changeKnowledge(f.file, { id: "requirement/favorite", action: "pause", reason: "regression" }, 0);
          return {
            proposal: {
              source: "unaccepted",
              tests: "",
              meta: { source: "a.ts", test: "a.test.ts", suites: [], chain: "not consumed" },
            },
            promptHash: "c".repeat(64),
            elapsedMs: 5,
            commands: 1,
            usage: { input: 1, output: 1, cached: 0 },
          };
        },
      },
      true,
      lib
    );
    store.tasks.submit(r.reqId, "dev", { driverMode: "native-codex", revision: 1 });
    const job = store.tasks.claim()!;
    await expect(store.tasks.execute(job, () => service.execute(job, new AbortController().signal))).rejects.toThrow(
      "知识已经失效"
    );
    expect(seen).toContain("REQ-ONE");
    expect(seen).not.toContain("HIDDEN_CASE");
    expect(store.tasks.nativeRead(job.jobId, "reserve-1")).toMatchObject({
      knowledge: { revision: 0, citations: [{ id: "requirement/favorite" }] },
    });
    expect(store.tasks.nativeRead(job.jobId, "turn-1")).toBeFalsy();
    expect(store.getRequirement(r.reqId)?.prdMarkdown).toBe(input.prdMarkdown);
  } finally {
    store.close();
  }
});
