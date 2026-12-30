import { expect, it } from "vitest";
import { teamObservation } from "../apps/control-plane/src/team-observation.js";
import type { Checkpoint } from "../apps/control-plane/src/enterprise-client.js";
import type { Task } from "@client-agent-os/durable-engine";
import { prepareWhileChecking } from "../apps/control-plane/src/prepared-rebuild.js";
import { restoreConsumer, consistentReview } from "../packages/verifier-engine/native/review-integrity.js";

it("requires QA on an active received revision, deduplicates retries and withdraws superseded observations", () => {
  type Args = Parameters<typeof teamObservation>;
  const receipt = "a".repeat(64),
    patch = "b".repeat(64);
  const cp = {
    reqId: "r",
    revision: 2,
    job: { id: "j" },
    decision: { module: "reference/feed", engineeringAccepted: true, binding: "test" },
    bound: true,
    verified: true,
    receipt,
    patch,
    handoff: { phase: "received", cursor: 22 },
  } as unknown as Checkpoint;
  const task = { jobId: "j", reqId: "r", revision: 2, body: { target: {} }, status: "completed" } as unknown as Task;
  const events: {
    detail: string;
    kind: string;
    seq: number;
    jobId: string;
    revision: number;
    actor: string;
    at: string;
  }[] = [];
  let role = "qa",
    epoch = 0,
    suspended = false;
  const log = {
    actor: "qa",
    events: () => events,
    record: (_: unknown, kind: string, detail: string) =>
      events.push({
        kind,
        detail,
        seq: 23 + events.length,
        jobId: "j",
        revision: 2,
        actor: "qa",
        at: new Date().toISOString(),
      }),
  } as unknown as Args[0];
  const directory = {
    state: () => ({ suspended }),
    active: (_m: string, _id: string, _r: string, ep: number) => ep === epoch,
    require: (_m: string, required: string) => {
      if (role !== required) throw Error("role");
      return { id: "qa", epoch };
    },
  } as unknown as Args[1];
  const cmd = { action: "observe", jobId: "j", revision: 2, receipt, patch, cursor: 22, note: "核对交接清单" };
  const submit = (input: unknown = cmd) => teamObservation(log, directory, task, cp, input);
  role = "rd";
  expect(() => submit()).toThrow();
  role = "qa";
  for (const delta of [
    { actor: "qa" },
    { patch: receipt },
    { receipt: patch },
    { revision: 1 },
    { cursor: 21 },
    { jobId: "k" },
  ])
    expect(() => submit({ ...cmd, ...delta })).toThrow();
  const obs = submit();
  expect(obs?.actor).toBe("qa");
  expect(submit()).toEqual(obs);
  expect(events).toHaveLength(1);
  expect(() => submit({ ...cmd, note: "不同内容" })).toThrow();
  expect(teamObservation(log, directory, task, { ...cp, verified: false })).toBeUndefined();
  expect(teamObservation(log, directory, task, { ...cp, handoff: { ...cp.handoff!, cursor: 44 } })).toBeUndefined();
  epoch++;
  expect(teamObservation(log, directory, task, cp)).toBeUndefined();
  expect(submit()?.evidence).not.toBe(obs?.evidence);
  suspended = true;
  expect(() => submit()).toThrow();
});
it("overlaps checkout only, drains both branches, never admits a failed gate", async () => {
  const events: string[] = [];
  for (const pass of [true, false]) {
    const result = await prepareWhileChecking(
      async () => {
        events.push("check");
        await new Promise((r) => setTimeout(r, 8));
        events.push("checked");
        return pass;
      },
      (v) => v,
      async (wait) => {
        events.push("prepare");
        try {
          await wait();
          events.push("apply");
          return 1;
        } finally {
          events.push("cleanup");
        }
      }
    );
    expect(result.proof).toBe(pass ? 1 : undefined);
  }
  expect(events).toEqual(["check", "prepare", "checked", "apply", "cleanup", "check", "prepare", "checked", "cleanup"]);
  await expect(
    prepareWhileChecking(
      async () => true,
      Boolean,
      async () => 1
    )
  ).rejects.toThrow("未核对");
  await expect(
    prepareWhileChecking(
      async () => true,
      Boolean,
      async () => {
        throw Error("disk");
      }
    )
  ).rejects.toThrow("disk");
  await expect(
    prepareWhileChecking(
      async () => {
        throw Error("check");
      },
      Boolean,
      async (ready) => ready()
    )
  ).rejects.toThrow("check");
});
it("keeps only literal, referenced map dependencies in a partial withdrawal", () => {
  const f = (value: string) =>
    restoreConsumer(
      [{ source: "a.ts" }, { source: "b.ts" }],
      ["export const old=1;", ""],
      [
        "const m=" +
          value +
          "; const s=new Set(m.values()); export function id(v:string){return s.has(v)?v:m.get(v)}; const other=foo();",
        "import {id} from './a';",
      ],
      0
    );
  const ok = f("new Map([['a','b']])");
  expect(ok.retained).toEqual(["m", "s", "id"]);
  expect(ok.files![0]).not.toContain("foo");
  for (const v of ["new Map(load())", "new Map([['a',run()]])", "Object.keys(data)", "new Map([...list])"])
    expect(f(v).files).toBeNull();
});
it("rejects order pollution even if the aggregate failure count is identical", () => {
  const single = (failed: string[]) => ({
    status: failed.length ? "blocked" : "pass",
    results: [{ suite: "a", passed: 1, failed }],
  });
  const a = single(["one"]),
    b = single(["two"]);
  expect(consistentReview(a, a, [a])).toBe(true);
  expect(consistentReview(a, b, [a])).toBe(false);
  expect(consistentReview(a, a, [{ status: "inconclusive" }])).toBe(false);
});
