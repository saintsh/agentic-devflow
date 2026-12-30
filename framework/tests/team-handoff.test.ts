import { it, expect } from "vitest";
import { DatabaseSync } from "node:sqlite";
import { TaskQueue, type Task } from "@client-agent-os/durable-engine";
import type { EmployeeRole } from "@client-agent-os/core-types";
import { teamHandoff } from "../apps/control-plane/src/team-handoff.js";
import { deliveryProgress } from "../apps/control-plane/src/delivery-progress.js";
import { EnterpriseClient, type Checkpoint } from "../apps/control-plane/src/enterprise-client.js";

const tag = "c".repeat(64);
const job: Task = {
  jobId: "job",
  reqId: "r",
  revision: 2,
  status: "completed",
  body: { nativeSpec: tag },
  calls: 1,
  kind: "requirement_action",
  node: "dev",
  action: "dev",
  key: "key",
  attempt: 1,
  inputHash: tag,
  actor: "requester",
  owner: "requester",
  executor: "ai/native-codex",
  verifier: "native-jest",
  approver: "rd",
  automatic: false,
  createdAt: "2026-12-23T10:00:00Z",
};
const cp = {
  version: "enterprise.receipt.v1",
  reqId: "r",
  revision: 2,
  bound: true,
  verified: true,
  patch: tag,
  tests: 12,
  receipt: "d".repeat(64),
  policy: tag,
  outcome: "review",
  job: { id: "job", status: "completed", calls: 1, recoveries: 0 },
  decision: {
    status: "accepted",
    revision: 2,
    reqId: "r",
    module: "reference/x",
    binding: "e".repeat(64),
    readyForQa: false,
    release: "human",
  },
} as Checkpoint;

it("binds handoffs to verified receipts, live roles and append-only review rounds", () => {
  const db = new DatabaseSync(":memory:");
  const tasks = new TaskQueue(
    db,
    () => {
      throw Error("unexpected");
    },
    () => {},
    [],
    () => false
  );
  db.prepare("INSERT INTO lifecycle_jobs(id,req,work_key,attempt,status,data) VALUES(?,?,?,?,?,?)").run(
    "job",
    "r",
    "key",
    1,
    "completed",
    JSON.stringify(job)
  );
  const suspended = new Set<string>();
  const dir = {
    active: (_m: string, id: string) => !suspended.has(id),
    supportsHandoff: () => true,
    state: () => ({ suspended: false, epoch: 1 }),
    require: (_m: string, ...roles: EmployeeRole[]) => {
      const role = tasks.actor as EmployeeRole;
      if (!roles.includes(role) || suspended.has(role)) throw Error("role");
      return { id: role, role, epoch: 0, expires: Date.now() + 1000, credential: tag };
    },
  };
  try {
    const latest = () => teamHandoff(tasks, dir, cp)!;
    const act = (actor: string, action: string, extra = {}, c = cp) =>
      tasks.as(actor, () =>
        tasks.transaction(() =>
          teamHandoff(tasks, dir, c, {
            action,
            cursor: latest().cursor,
            revision: c.revision,
            receipt: c.receipt,
            patch: c.patch,
            reason: "核对变更",
            ...extra,
          })
        )
      );
    expect(latest().pending).toEqual(["rd"]);
    for (const role of ["designer", "qa", "owner", "requester"]) expect(() => act(role, "submit")).toThrow();
    expect(() => act("designer", "receive")).toThrow();
    for (const extra of [
      { patch: "0".repeat(64) },
      { receipt: tag },
      { revision: 3 },
      { actor: "rd" },
      { reason: "bearer sample" },
    ])
      expect(() => act("rd", "submit", extra)).toThrow();
    for (const status of ["sample", "suspended", "blocked"] as const)
      expect(() => act("rd", "submit", {}, { ...cp, decision: { ...cp.decision, status } })).toThrow();
    expect(() => act("rd", "submit", {}, { ...cp, bound: false })).toThrow();
    expect(act("rd", "submit")?.pending).toEqual(["designer", "qa"]);
    expect(() => act("qa", "receive", { cursor: 0 })).toThrow();
    expect(act("qa", "receive")?.pending).toEqual(["designer"]);
    expect(() => act("qa", "receive")).toThrow();
    expect(act("designer", "return")?.phase).toBe("returned");
    expect(act("rd", "submit")?.pending).toEqual(["designer", "qa"]);
    act("designer", "receive");
    expect(act("qa", "receive")?.phase).toBe("received");
    expect(latest().events).toHaveLength(6);
    expect(teamHandoff(tasks, dir, { ...cp, patch: "0".repeat(64) })?.events).toEqual([]);
    suspended.add("designer");
    expect(latest().pending).toEqual(["designer"]);
    suspended.add("rd");
    expect(latest().phase).toBe("development");
    expect(() => db.exec("DELETE FROM lifecycle_events")).toThrow();
  } finally {
    db.close();
  }
});

it("projects actual verification stages and refuses to invent meter totals or leak raw errors", () => {
  const steps: Record<string, unknown> = {};
  const read = () =>
    deliveryProgress(
      { nativeRead: <T>(_j: string, key: string) => steps[key] as T | undefined },
      { ...job, status: "running" }
    );
  expect(read()).toMatchObject({ stage: "generation", usage: null });
  steps["turn-1"] = { usage: { input: 80, output: 20, cached: 63 }, elapsedMs: 50 };
  expect(read()).toMatchObject({ stage: "public", usage: { total: 100, cached: 63 } });
  steps["public-1"] = { check: { status: "pass" } };
  expect(read().stage).toBe("independent");
  steps.independent = { status: "pass" };
  expect(read().stage).toBe("rebuild");
  steps.physical = { rebuildMs: 280 };
  expect(read()).toMatchObject({ stage: "receipt", rebuildMs: 280 });
  steps["turn-1"] = { usage: { input: 80, cached: 90, output: 20 } };
  expect(read().usage).toBeNull();
  const failure = deliveryProgress(
    { nativeRead: () => undefined },
    { ...job, status: "failed", error: "private raw data" }
  );
  expect(failure.reason).toBeTruthy();
  expect(JSON.stringify(failure)).not.toContain("private");
});

it("reconciles a lost handoff write without a second submission or crediting another reviewer", async () => {
  const before = { ...cp, handoff: { phase: "development" as const, events: [], cursor: 0, pending: ["rd" as const] } };
  const methods: string[] = [];
  const client = new EnterpriseClient("http://127.0.0.1:4310", "mock", async (_, opts) => {
    methods.push(opts!.method!);
    if (opts!.method === "POST") throw Error("lost");
    return Response.json({
      ...cp,
      handoff: { cursor: 3, events: [{ seq: 3, actor: "dev", action: "submit", reason: "ok", active: true }] },
    });
  });
  await client.handoff(before, "dev", "submit", "ok");
  expect(methods).toEqual(["POST", "GET"]);
  await expect(client.handoff(before, "other", "submit", "ok")).rejects.toThrow();
});
