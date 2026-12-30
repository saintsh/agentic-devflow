import { matchesRevision, revisionOrder } from "../apps/control-plane/src/revision-review.js";
import { buildOrder } from "../apps/control-plane/src/workbench-registration.js";
import { it, expect } from "vitest";
import { DatabaseSync } from "node:sqlite";
import { TaskQueue, type Task } from "@client-agent-os/durable-engine";
import type { EmployeeRole } from "@client-agent-os/core-types";
import { EnterpriseClient, type Checkpoint } from "../apps/control-plane/src/enterprise-client.js";

const tag = "c".repeat(64);
const job: Task = {
  jobId: "job",
  reqId: "REQ-1",
  revision: 2,
  status: "completed",
  body: { nativeSpec: tag, target: { fingerprint: tag } },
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
  reqId: "REQ-1",
  revision: 2,
  bound: true,
  verified: true,
  patch: tag,
  tests: 12,
  receipt: "d".repeat(64),
  policy: tag,
  outcome: "review",
  job: { id: "job", status: "completed", calls: 1, recoveries: 0 },
  handoff: { phase: "received", pending: [], events: [], cursor: 0 },
  decision: {
    engineeringAccepted: true,
    status: "accepted",
    revision: 2,
    reqId: "REQ-1",
    module: "reference/x",
    binding: "e".repeat(64),
    readyForQa: false,
    release: "human",
  },
} as unknown as Checkpoint;

import { handleQuality, qualityView, resolveFinding } from "../apps/control-plane/src/delivery-quality.js";
import { compileOrder, type BusinessModule, type Surface } from "../apps/control-plane/src/business-contract.js";
import { holdRuntime, runtimeHeld } from "../apps/control-plane/src/target-acceptance.js";
const receipt = cp.receipt!;
const command = {
  action: "defect",
  receipt,
  patch: tag,
  jobId: "job",
  revision: 2,
  actual: "显示无效条目",
  expected: "跳过无效条目",
};
function usingQueue(fn: (tasks: TaskQueue) => void) {
  const db = new DatabaseSync(":memory:");
  try {
    const q = new TaskQueue(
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
      job.reqId,
      "key",
      1,
      "completed",
      JSON.stringify(job)
    );
    fn(q);
  } finally {
    db.close();
  }
}
it("atomically suspends the exact receipt and deduplicates a team defect without authorizing execution", () =>
  usingQueue((tasks) => {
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

    const change = (actor = "qa", raw: unknown = command, check = cp) =>
      tasks.as(actor, () => tasks.transaction(() => handleQuality(tasks, dir, job, check, raw)));
    for (const item of [
      { patch: "old" },
      { jobId: "wrong" },
      { revision: 1 },
      { other: "ignore" },
      { actual: "Bearer abc" },
      { receipt: tag },
    ]) {
      expect(() => change("qa", { ...command, ...item })).toThrow();
    }
    expect(() => change("requester")).toThrow();
    expect(() => change("qa", command, { ...cp, handoff: undefined })).toThrow();
    expect(() => change("qa", command, { ...cp, bound: false })).toThrow();
    expect(qualityView(tasks, job, receipt)).toEqual({});
    change();
    change();
    const state = () => qualityView(tasks, job, receipt);
    expect(runtimeHeld(tasks, job, receipt)).toBe(true);
    expect(state().draft?.source.parent).toBe("REQ-1");
    expect(tasks.events(0, job.reqId).map((e) => e.kind)).toEqual(["native_runtime_hold", "native_revision_open"]);
    expect(() => change("qa", { ...command, actual: "另一个缺陷" })).toThrow();
    const take = { action: "takeover", reason: "回归需要补充", jobId: "job", revision: 2, receipt };
    const stopped = { ...cp, verified: false };
    expect(() => change("qa", take, stopped)).toThrow();
    change("rd", take, stopped);
    change("rd", take, stopped);
    expect(state().takeover?.actor).toBe("rd");
    const child = {
      ...cp,
      receipt: "b".repeat(64),
      reqId: "REQ-2",
      patch: "a".repeat(64),
      progress: { runtime: { status: "pass" } },
    } as Checkpoint;
    const settle = (next: Checkpoint) => resolveFinding(tasks, job, receipt, state().draft!.source.id, next);
    for (const bad of [
      { verified: false },
      { bound: false },
      { receipt },
      { patch: tag },
      { progress: undefined },
      { handoff: undefined },
    ]) {
      expect(() => settle({ ...child, ...bad })).toThrow();
    }
    expect(settle(child)).toBe(true);
    expect(settle(child)).toBe(false);
    expect(state().draft?.resolved?.receipt).toBe(child.receipt);
    expect(runtimeHeld(tasks, job, receipt)).toBe(true);
  }));
it("turns a late host failure into one durable draft even without a UI user", () =>
  usingQueue((tasks) => {
    Object.assign(tasks, {
      nativeRead: () => ({ status: "pass", patch: tag }),
      nativeDeliveryReceipt: () => ({ hash: receipt }),
    });
    const hold = () => holdRuntime(tasks, "job", receipt, tag, tag);
    expect(hold()).toBe(true);
    expect(hold()).toBe(false);
    expect(qualityView(tasks, job, receipt).draft?.origin).toBe("target");
  }));
const surface = (service: string): Surface => ({
  service,
  label: service,
  seed: "s",
  read: (v) => ({ setup: "const value=" + JSON.stringify(v) + ";", expression: "!!value" }),
  change: (v) => ["const good=true", "const good=value!==" + JSON.stringify(v)],
});
const plan: BusinessModule = {
  brief: {
    id: "feed",
    goal: "过滤无效标识",
    operation: "历史拉取",
    field: "id",
    pages: ["列表", "回查"],
    preserve: "保留原顺序",
    rule: { kind: "nonzero" },
  },
  services: [surface("list/client"), surface("list/state")],
  regression: "chat/reply",
};
const compile = (m = plan) => compileOrder(m, "/tmp/source", { head: "a".repeat(40), tree: tag });
it("derives the controls, negative boundaries and separate publication gates from one brief", () => {
  const order = compile();
  expect(order.card.checks).toBe(10);
  expect(order.base.published.cases.map((x) => x.baseline)).toEqual(["pass", "pass", "assertion", "assertion"]);
  expect(order.base.independent.suite).not.toBe(order.base.published.suite);
  expect(JSON.stringify(order.card)).not.toContain("require(");
  expect(compile().card.key).toBe(order.card.key);
  expect(() => compile({ ...plan, regression: "../input" })).toThrow();
  expect(() =>
    compile({ ...plan, brief: { ...plan.brief, rule: { kind: "exclude", values: ["s", "b", "c"] } } })
  ).toThrow();
});
it("recovers a dropped registration from a matching record without a second POST", async () => {
  const order = compile(),
    trace: string[] = [];
  const api = new EnterpriseClient("http://localhost", "local", async (_, init) => {
    trace.push(init!.method!);
    if (init!.method === "POST") throw Error("dropped");
    return Response.json({ requirements: [order.request] });
  });
  expect(await api.register(order.card)).toMatchObject(order.request);
  expect(trace).toEqual(["POST", "GET"]);
});

it("accepts corroboration across three stages only for the added rule, keeping every earlier obligation green", () => {
  const order = revisionOrder(
    { module: plan, repo: "/tmp/source", snapshot: { head: "a".repeat(40), tree: tag } },
    { id: "REV-" + "B".repeat(20), parent: job.reqId, receipt, patch: tag, evidence: tag },
    { kind: "exclude", values: ["null", "undefined", "nil"] }
  );
  const { card, base } = buildOrder(order);
  expect(card.checks).toBe(16);
  const failure = { kind: "assertion", via: "structured", matcher: "toEqual" } as const;
  const group = (probe: typeof base.published) =>
    probe.cases.map((c, i) => ({
      suite: probe.suite,
      method: c.method,
      ...(i === 2 || i === 3 ? failure : { kind: "pass" as const }),
    }));
  if (base.contract?.version !== "host-v2") throw Error("missing boundaries");
  const host = base.contract.probes.map((c) => ({ suite: base.units[c.unit]!.test, method: c.method, ...failure }));
  const check = {
    status: "blocked" as const,
    issues: ["target-host", "published-behavior", "independent-behavior"],
    host,
    published: group(base.published),
    independent: group(base.independent),
  };
  expect(matchesRevision(order, check)).toBe(true);
  const red = check.independent;
  expect(
    matchesRevision(order, { ...check, independent: red.map((r, i) => (i === 4 ? { ...r, ...failure } : r)) })
  ).toBe(false);
  expect(matchesRevision(order, { ...check, independent: red.slice(1) })).toBe(false);
  expect(matchesRevision(order, { ...check, host: host.map((r) => ({ ...r, kind: "runtime" as const })) })).toBe(false);
  expect(matchesRevision(order, { ...check, host: [host[0]!, host[0]!] })).toBe(false);
  expect(matchesRevision(order, { ...check, published: red })).toBe(false);
  expect(matchesRevision(order, { ...check, issues: ["target-host"] })).toBe(false);
});

it("separates excluded literal strings from valid controls without changing executable checks", () => {
  const rule = {
    kind: "exclude" as const,
    values: ["null", "undefined", "[object Object]"] as [string, string, string],
  };
  const before = compile({ ...plan, brief: { ...plan.brief, rule } });
  const after = compile({ ...plan, brief: { ...plan.brief, rule: { ...rule, valueType: "string" } } });
  expect(after.card.criteria[0]).toContain('无效字符串为 "null"、"undefined"、"[object Object]"');
  expect(after.card.key).not.toEqual(before.card.key);
  expect(after.base.requirement).not.toEqual(before.base.requirement);
  expect({ ...after.base, requirement: before.base.requirement }).toEqual(before.base);
});
