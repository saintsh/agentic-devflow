import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { describe, expect, it, afterEach, vi } from "vitest";
import { startControlPlane, type ControlPlaneOptions } from "@client-agent-os/control-plane";
import { loadAgenticConfig } from "@client-agent-os/core-types";
import { RequirementLifecycleStore, SqliteWorkflowStore, leaseMs, type Automation, type Task } from "@client-agent-os/durable-engine";
import { sha256 } from "@client-agent-os/verifier-engine";
import { draftContract } from "../packages/durable-engine/src/acceptance.js";
import * as workflows from "../packages/durable-engine/src/workflows.js";
import { fixturePlan, fixtureRunner, testCard } from "./acceptance-fixture.js";

const cleanup: Array<() => void | Promise<void>> = [];
afterEach(async () => {
  vi.restoreAllMocks();
  while (cleanup.length) await cleanup.pop()!();
});

const input = { title: "收藏入口", prdMarkdown: "点击后加入收藏", platforms: ["android", "ios"] as ("android" | "ios")[] };
const auto: Automation = { driverMode: "mock-triad", template: "extension", policy: "m1.1", state: "running", requestedBy: "local" };
const configPath = "agentic.config.example.yaml";
function temp() {
  const dir = mkdtempSync(join(tmpdir(), "aos-m1-"));
  cleanup.push(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

async function server(root: string, extra: ControlPlaneOptions = {}) {
  const cp = await startControlPlane({
    port: 0, configPath, seedDemo: false, sqlitePath: join(root, "db.sqlite"), artifactsDir: root, ...extra,
  });
  let closed = false;
  const stop = async () => { if (!closed) await cp.close(); closed = true; };
  cleanup.push(stop);
  const api = async (path: string, body?: unknown, status = 200, user?: string) => {
    const res = await fetch(cp.url + "/api/" + path, {
      method: body ? "POST" : "GET", body: JSON.stringify(body),
      headers: { "Content-Type": "application/json", ...(user ? { Authorization: "Bearer " + user } : {}) },
    });
    const data = await res.json();
    expect(res.status, JSON.stringify(data).slice(0, 240)).toBe(status);
    return data;
  };
  return { api, stop };
}

function engine() {
  const file = join(temp(), "db");
  let store = new RequirementLifecycleStore(file);
  cleanup.push(() => store.close());
  const { reqId } = store.createRequirement(input);
  return { store, reqId, reopen() { store.close(); return store = new RequirementLifecycleStore(file); } };
}

describe("M1 · 单需求自主推进", () => {
  it("prepares in parallel, persists completed requests and events across restart, and separates plans from semantic inputs", async () => {
    const root = temp();
    const cp = await server(root);
    const { requirement: r } = await cp.api("requirements", input);
    const path = "requirements/" + r.reqId;
    const request = { autoAdvance: true, requestId: "auto-1", revision: 1 };
    await cp.api(path + "/clarify", request);
    const read = async () => (await cp.api("requirements")).requirements[0];
    await vi.waitFor(async () => expect((await read()).candidate?.simulated).toBe(true));
    const original = await read();
    expect(original.readiness.readyForQa).toBe(false);
    const events = (await cp.api("events")).events;
    const firstDone = events.findIndex((e: { kind: string }) => e.kind === "job_completed");
    expect(events.slice(0, firstDone).filter((e: { kind: string }) => e.kind === "job_running")).toHaveLength(3);
    await cp.api(path + "/plan", { owner: "Alice", priority: "P0", version: "2.5", due: "2027-01-02" });
    expect(await read()).toMatchObject({ plan: { version: "2.5" }, revision: 1, candidate: { id: original.candidate.id } });
    await cp.stop();
    const { api } = await server(root);
    await api(path + "/clarify", request);
    expect((await api("jobs")).jobs).toHaveLength(4);
    expect((await api("events?after=" + events.at(-1).seq)).events[0].kind).toBe("planned");
    await api(path + "/revision", { prdMarkdown: "新增未登录用户状态", revision: 1 });
    const edited = (await api("requirements")).requirements[0];
    expect(edited).toMatchObject({ revision: 2, execution: "NOT_RUN", plan: { owner: "Alice" } });
    expect(edited.candidate).toBeUndefined();
    await api(path + "/clarify", { revision: 2, autoAdvance: true });
    await vi.waitFor(async () => expect((await api("jobs")).jobs).toHaveLength(7));
    expect((await api("workspace/overview?role=rd")).inbox[0].subtitle).toContain("研发评估");
  });

  it("renews only the current lease, requeues reads, fences a cancelled writer and never replays an ambiguous effect", async () => {
    const fixture = engine();
    const id = fixture.reqId;
    fixture.store.confirmClarifications(id, {}, { ...auto });
    const tasks = fixture.store.tasks;
    const first = tasks.claim()!;
    const date = Date.now();
    const clock = vi.spyOn(Date, "now").mockReturnValue(date + leaseMs + 5);
    const store = fixture.reopen();
    const q = store.tasks;
    q.recover();
    const again = q.claim()!;
    expect(again.jobId).toBe(first.jobId);
    expect(again.lease).not.toBe(first.lease);
    expect(q.heartbeat(first.jobId, first.lease!)).toBe(false);
    q.settle(first, { summary: "stale read" });
    expect(q.get(first.jobId).status).toBe("running");
    q.settle(again, {});
    q.settle(q.claim()!, {});
    store.automation(id, 1, "pause");
    expect(q.claim()).toBeUndefined();
    store.automation(id, 1, "resume");
    q.settle(q.claim()!, {});
    const writer = q.claim()!;
    expect(writer.node).toBe("dev");
    clock.mockReturnValue(date + 2 * leaseMs + 10);
    q.recover();
    expect(q.get(writer.jobId).status).toBe("blocked");
    expect(q.claim()).toBeUndefined();
    expect(() => q.retry(writer.jobId, false)).toThrow();
    const retry = q.retry(writer.jobId, true);
    expect(retry.attempt).toBe(2);
    const claimed = q.claim()!;
    const runs = new SqliteWorkflowStore(":memory:");
    cleanup.push(() => runs.close());
    const ctx = { config: loadAgenticConfig(configPath), store: runs, overrideDriver: "mock" as const };
    const pending = q.execute(claimed, () => store.executeKmpDevAndReview(id, ctx));
    await Promise.resolve();
    expect(store.getRequirement(id)?.activeJob?.id).toBe(claimed.jobId);
    expect(q.cancel(claimed.jobId).status).toBe("cancelling");
    await expect(pending).rejects.toThrow(/作废/);
    q.settle(claimed);
    expect(store.getRequirement(id)?.candidate).toBeUndefined();
    expect(q.get(claimed.jobId).status).toBe("cancelled");
  });

  it("deduplicates work by input and fences the competing writer against its original parent", async () => {
    const { reqId: id, store } = engine();
    const q = store.tasks;
    const runs = new SqliteWorkflowStore(":memory:");
    cleanup.push(() => runs.close());
    const ctx = { config: loadAgenticConfig(configPath), store: runs, overrideDriver: "mock" as const };
    store.confirmClarifications(id);
    const { requirement } = await store.executeKmpDevAndReview(id, ctx);
    const a = q.submit(id, "dev", { driverMode: "mock", requestId: "A" });
    expect(q.submit(id, "dev", { driverMode: "mock", requestId: "B" }).jobId).toBe(a.jobId);
    const b = q.submit(id, "dev", { driverMode: "mock-triad", requestId: "C" });
    const claim = q.claim()!;
    expect(q.claim()).toBeUndefined();
    await q.execute(claim, () => store.executeKmpDevAndReview(id, ctx));
    expect(store.getRequirement(id)?.candidate?.parentId).toBe(requirement.candidate?.id);
    expect(q.get(a.jobId).status).toBe("completed");
    expect(q.get(b.jobId).status).toBe("superseded");
    expect(q.submit(id, "dev", { driverMode: "mock", requestId: "A" }).jobId).toBe(a.jobId);
    expect(() => q.submit(id, "dev", { driverMode: "mock-triad", requestId: "A" })).toThrow();
  });

  it("automatically reaches QA from approved inputs and a signed receipt without an intermediate manual action", async () => {
    const root = temp();
    const ci = fixtureRunner(root);
    const { api } = await server(root, { ciPublicKey: ci.publicKey, approvedModules: ["shared"] });
    const { requirement: r } = await api("requirements", input);
    const preview = new RequirementLifecycleStore(":memory:");
    const draft = preview.confirmClarifications(preview.createRequirement(input, r.reqId).reqId);
    preview.close();
    const plan = fixturePlan({ platforms: draft.platforms, cases: draft.testCases, visualMatrix: draft.techDesign!.goldenMatrix });
    vi.spyOn(workflows, "runSpec2KmpFeatureWorkflow").mockImplementation(async spec =>
      ({ ...testCard(), acceptanceContract: draftContract(spec), changedFiles: ["shared/src/Feature.kt"] }));
    await api("requirements/" + r.reqId + "/clarify", {
      revision: 1, autoAdvance: true, driverMode: "triad", runLiveTier0Gradle: true, plan,
    });
    let job: Task | undefined;
    await vi.waitFor(async () => {
      job = (await api("jobs?pending=verify")).jobs[0];
      expect(job?.node).toBe("verify");
    });
    const path = "jobs/" + job!.jobId;
    const { manifest, attemptId, lease } = await api(path + "/claim", {});
    expect((await api("jobs?pending=verify")).jobs).toHaveLength(0);
    expect((await api(path + "/heartbeat", { lease })).active).toBe(true);
    ci.write(manifest, attemptId);
    await api(path + "/receipt", { lease });
    const current = (await api("requirements")).requirements[0];
    expect(current).toMatchObject({ revision: 1, sequence: 1, readiness: {
      readyForQa: true, readyForIntegration: false, readyForRelease: false, released: false,
    } });
  });

  it("keeps prerequisite drafts available during a dependency block and checks the budget before every CLI and build", () => {
    const { store, reqId } = engine();
    const q = store.tasks;
    const upstream = store.createRequirement(input);
    store.planIteration(reqId, { dependsOn: [upstream.reqId] });
    expect(() => store.planIteration(upstream.reqId, { dependsOn: [reqId] })).toThrow(/循环/);
    store.confirmClarifications(reqId, {}, { ...auto });
    for (let i = 0; i < 3; i++) q.settle(q.claim()!, {});
    expect(q.claim()).toBeUndefined();
    expect(store.cockpit(store.getRequirement(reqId)!).pendingDependencies).toEqual([upstream.reqId]);
    store.planIteration(reqId, { dependsOn: [] });
    for (let i = 0; i < 3; i++) q.settle(q.claim()!, {});
    const writer = q.claim()!;
    expect(writer.node).toBe("dev");
    q.execute(writer, () => {
      q.beforeBuild("diff --git a/shared/UI.kt b/shared/UI.kt");
      expect(() => q.beforeBuild("diff --git a/auth/Auth.kt b/shared/UI.kt")).toThrow(/授权模块/);
      for (let i = 0; i < 12; i++) q.beforeAttempt("run", "mock");
      expect(() => q.beforeAttempt("run", "mock")).toThrow(/预算/);
      q.cancel(writer.jobId);
      expect(() => q.beforeAttempt("run", "mock")).toThrow(/作废/);
      expect(() => q.beforeBuild("diff --git a/shared/UI.kt b/shared/UI.kt")).toThrow(/作废/);
    });
  });

  it.each(["accept", "edit", "cancel", "incomplete"])("binds an independent signed receipt after %s to exactly one attempt", async action => {
    const root = temp();
    const ci = fixtureRunner(root);
    const card = { ...testCard(), changedFiles: ["shared/src/Feature.kt"] };
    vi.spyOn(workflows, "runSpec2KmpFeatureWorkflow").mockResolvedValue(card);
    const { api } = await server(root, { ciPublicKey: ci.publicKey, approvedModules: ["shared"] });
    const { requirement: r } = await api("requirements", input);
    const path = "requirements/" + r.reqId;
    await api(path + "/clarify", { autoAdvance: true, driverMode: "triad", runLiveTier0Gradle: true });
    await vi.waitFor(async () => expect((await api("requirements")).requirements[0].candidate?.id).toBeTruthy());
    const initial = await api(path + "/candidate");
    expect((await api("jobs")).jobs.some((j: Task) => j.node === "verify")).toBe(false);
    await api(path + "/verification-plan", { candidateId: initial.candidateId, plan: fixturePlan(initial) });
    const job = (await api("jobs")).jobs.find((t: Task) => t.node === "verify");
    expect(job.status).toBe("queued");
    const control = "jobs/" + job.jobId;
    const { lease, manifest, attemptId } = await api(control + "/claim", {});
    expect((await api(control)).lease).toBeUndefined();
    await api(control + "/claim", {}, 409);
    await api(control + "/receipt", { lease: "bad" }, 403);
    await api(control + "/receipt", { lease }, 409);
    if (action === "edit") await api(path + "/revision", { revision: 2, prdMarkdown: "收藏和分享" });
    if (action === "cancel") await api(control + "/cancel", {});
    ci.write(manifest, attemptId, action === "incomplete" ? bundle => { bundle.reports.pop(); } : undefined);
    const result = await api(control + "/receipt", { lease });
    expect(result.status).toBe({ accept: "completed", edit: "superseded", cancel: "cancelled", incomplete: "failed" }[action]);
    expect((await api(control + "/receipt", { lease })).duplicate).toBe(true);
    const latest = (await api("requirements")).requirements[0];
    expect(latest.readiness).toMatchObject({ readyForQa: action === "accept", readyForIntegration: false, readyForRelease: false });
    expect((await api("events")).events.filter((e: { kind: string }) => e.kind === "late_receipt"))
      .toHaveLength(action === "edit" || action === "cancel" ? 1 : 0);
    if (action === "incomplete") {
      const retry = await api(control + "/retry", {});
      expect(retry.attempt).toBe(2);
      await api(control + "/retry", {}, 409);
      const next = "jobs/" + retry.jobId;
      const second = await api(next + "/claim", {});
      ci.write(second.manifest, second.attemptId);
      await api(next + "/receipt", { lease: second.lease });
      await api(control + "/receipt", { lease });
      expect((await api("requirements")).requirements[0]).toMatchObject({
        readiness: { readyForQa: true }, candidate: { id: manifest.candidateId, attemptId: retry.jobId },
      });
    }
    if (action === "edit") expect(latest.candidate).toBeUndefined();
  });

  it("requires different team identities for commissioning, independent verification and review", async () => {
    const root = temp();
    const ci = fixtureRunner(join(root, "teams", "pilot"));
    const fixtureConfig = join(root, "service.yaml");
    writeFileSync(fixtureConfig, readFileSync(configPath, "utf8").replaceAll("local-login", "api-key"));
    const users = { pm: "pm", designer: "designer", author: "rd", approver: "rd", runner: "ci" } as const;
    const team = { space: "pilot", members: Object.entries(users).map(([id, role]) => ({ id, role, tokenSha256: sha256(id) })) };
    const { api } = await server(root, { team, configPath: fixtureConfig, ciPublicKey: ci.publicKey, approvedModules: ["shared"] });
    vi.spyOn(workflows, "runSpec2KmpFeatureWorkflow").mockResolvedValue({ ...testCard(), changedFiles: ["shared/src/UI.kt"] });
    const { requirement } = await api("requirements", input, 200, "pm");
    const path = "requirements/" + requirement.reqId;
    await api(path + "/automation", { revision: 1, driverMode: "triad", runLiveTier0Gradle: true, command: "start" }, 200, "author");
    await api(path + "/clarifications/CL-03", { revision: 1 }, 200, "designer");
    await api(path + "/clarify", { revision: 1 }, 200, "pm");
    await vi.waitFor(async () => expect((await api("requirements", undefined, 200, "author")).requirements[0].candidate).toBeTruthy());
    const m = await api(path + "/candidate", undefined, 200, "author");
    await api(path + "/verification-plan", { candidateId: m.candidateId, revision: 1, plan: fixturePlan(m) }, 200, "author");
    const job = (await api("jobs?pending=verify", undefined, 200, "runner")).jobs[0];
    const control = "jobs/" + job.jobId;
    await api(control + "/claim", {}, 403, "author");
    const { manifest, lease, attemptId } = await api(control + "/claim", {}, 200, "runner");
    ci.write(manifest, attemptId);
    await api(control + "/receipt", { lease }, 200, "runner");
    const download = path + "/build/" + manifest.candidateId + "/" + attemptId + "/android/" +
      (await api("requirements", undefined, 200, "pm")).requirements[0].candidate.checks[0].artifactSha256;
    await api(download, undefined, 403, "pm");
    expect((await api("workspace/overview", undefined, 200, "pm")).previewBuilds).toHaveLength(0);
    const decision = { revision: 2, candidateId: manifest.candidateId, attemptId };
    await api(path + "/approve", decision, 403, "author");
    const accepted = await api(path + "/approve", decision, 200, "approver");
    expect(accepted.requirement.readiness.readyForIntegration).toBe(true);
    expect((await api("events", undefined, 200, "pm")).events.at(-1)).toMatchObject({ actor: "approver", kind: "review" });
  });

  it("isolates team records, limits access by authenticated role and records the real actor", async () => {
    const root = temp();
    const local = await server(root);
    await local.api("requirements", input);
    await local.stop();
    const roles = ["pm", "designer", "rd", "viewer"] as const;
    const { api } = await server(root, { team: { space: "alpha", members: roles.map(role => ({
      id: role, role, tokenSha256: sha256(role),
    })) } });
    await api("requirements", undefined, 401);
    expect((await api("requirements", undefined, 200, "viewer")).requirements).toHaveLength(0);
    await api("requirements", { ...input, role: "pm" }, 403, "viewer");
    const { requirement: r } = await api("requirements", input, 200, "pm");
    const path = "requirements/" + r.reqId;
    await api(path + "/clarify", { revision: 1 }, 403, "pm");
    await api(path + "/clarifications/CL-03", { revision: 1, confirm: true }, 200, "designer");
    await api(path + "/clarify", { revision: 1 }, 200, "pm");
    await api(path + "/dev", { revision: 1, driverMode: "mock" }, 403, "rd");
    await api(path + "/dev", { revision: 1, driverMode: "triad", runLiveTier0Gradle: true }, 403, "rd");
    await api("release/canary/start", {}, 403, "rd");
    expect((await api("events", undefined, 200, "viewer")).events.map((e: { actor: string }) => e.actor))
      .toEqual(["pm", "designer", "pm"]);
  });
});
