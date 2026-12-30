import { it, expect, vi } from "vitest";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { summarizeJest } from "../packages/verifier-engine/native/evidence.js";
import {
  runEngineeringCommand,
  EngineeringFailure,
  type EngineeringRecord,
} from "../packages/verifier-engine/src/engineering-command.js";
import { RebuildSlots } from "../apps/control-plane/src/rebuild-slots.js";
import { BundleQueue } from "../packages/verifier-engine/src/bundle-scheduler.js";

const suite = "services/feed/__tests__/page.test.ts",
  name = "/repo/RN/" + suite;
const subject = "services/feed/page.ts";
const implementation = "import {api} from './transport';export function page(){return api()}";
const injected = "jest.mocked(api).mockRejectedValueOnce(new Error('offline'));const p=page();";
const assertion = "expect(p).rejects.toThrow('obsolete')";
const direct = "await " + assertion + ";";
function probe({
  input = injected,
  end = direct,
  source = implementation,
  ok = true,
  inline = false,
  shift = 0,
  misplaced = false,
} = {}) {
  const text = [
    "import {page} from '../page';import {api} from '../transport';jest.mock('../transport',()=>({api:jest.fn()}));",
    "it('late request',async()=>{",
    input,
    end,
    "});",
  ].join("\n");
  const loc = "RN/" + suite + ":3:" + (input.indexOf("new Error") + 1 + shift);
  const stack = inline
    ? loc + "\n      at load (RN/" + subject + ":1:" + (source.indexOf("load()") + 1) + ")"
    : "Object.<anonymous> (" + loc + ")";
  const message =
    'expect(received).rejects.toThrow(expected)\n\nExpected substring: "obsolete"\nReceived message:   "offline"\n\n    \n\n      at ' +
    stack;
  const trace =
    "\n    at Object.toThrow (/repo/node_modules/expect/build/index.js:218:22)\n    at Object.toThrow (" +
    name +
    ":4:" +
    (end.indexOf("toThrow") + 1) +
    ")";
  const row = {
    fullName: "late request",
    status: "failed",
    failureDetails: [{ message, matcherResult: { message, pass: false } }],
    failureMessages: [message + trace],
  };
  const confirm = vi.fn(() => ok);
  const raw = {
    numRuntimeErrorTestSuites: 0,
    numPendingTests: 0,
    numTodoTests: 0,
    numPendingTestSuites: 0,
    numTotalTests: 1,
    numPassedTests: 0,
    numFailedTests: misplaced ? 0 : 1,
    success: false,
    testResults: [{ name, status: "failed", assertionResults: [row] }],
  };
  const result = summarizeJest(
    raw,
    1,
    "29.7.0",
    new Map([[name, { suite, source: text }]]),
    true,
    (path) => (path === subject ? source : undefined),
    "jest-read-v7",
    confirm
  );
  return { confirm, result };
}
it("requires a paired intervention on the original request, including Promise.all joins", () => {
  for (const input of [
    {},
    { end: "await Promise.all([" + assertion + "]);" },
    { end: "const f=" + assertion + ";await Promise.all([f]);" },
    {
      inline: true,
      source: "export function page(load){return load()}",
      input: "const p=page(()=>Promise.reject(new Error('offline')));",
    },
  ]) {
    const { result, confirm } = probe(input);
    expect(confirm).toHaveBeenCalledOnce();
    expect(result.status).toBe("complete");
    expect(result.rows[0]?.kind).toBe("assertion");
    expect(probe({ ...input, ok: false }).result.status).toBe("missing");
  }
});
it("rejects unrelated errors, missing joins, renamed messages and conflicting counts before confirmation", () => {
  for (const input of [
    { shift: 1 },
    { end: assertion + ";" },
    { source: implementation.replace("./transport", "./other") },
    { input: injected.replace("offline", "broken") },
    { input: injected.replace("page();", "api();") },
    { end: direct.replace("obsolete", "different") },
    { end: "const f=" + assertion + ";await Promise.all([p]);" },
    { source: implementation.replace("return api()", "return other()") },
    { misplaced: true },
  ]) {
    const { result, confirm } = probe(input);
    expect(result.status).toBe("missing");
    expect(confirm).not.toHaveBeenCalled();
  }
});
const healthy = { cores: 12, load: 1, load5: 1, freeMiB: 5000, diskMiB: 40000 };
it.each([
  ["exit", "process.exit(23)", 23, null],
  ["signal", "process.kill(process.pid,'SIGTERM')", null, "SIGTERM"],
] as const)("retains %s after settlement without recording output", async (status, js, exitCode, signal) => {
  const log: EngineeringRecord[] = [];
  const job = runEngineeringCommand("jest", ".", log, () =>
    promisify(execFile)(process.execPath, ["-e", "console.error('PRIVATE');" + js])
  );
  const error = await job.catch((e) => e);
  expect(error).toBeInstanceOf(EngineeringFailure);
  expect(error.record).toMatchObject({ stage: "jest", status, exitCode, signal });
  expect(error.record.samples).toBeGreaterThanOrEqual(2);
  expect(JSON.stringify(error)).not.toContain("PRIVATE");
  expect(log).toEqual([error.record]);
});
it("protects heavy writes, records missing samples and distinguishes timeouts", async () => {
  const log: EngineeringRecord[] = [],
    run = vi.fn(async () => 1);
  for (const query of [
    () => ({ ...healthy, diskMiB: 9988 }),
    () => {
      throw Error("private");
    },
  ]) {
    await expect(runEngineeringCommand("checkout", ".", log, run, query)).rejects.toMatchObject({
      record: { status: "resource" },
    });
  }
  expect(run).not.toHaveBeenCalled();
  expect(log[1]!.missed).toBeGreaterThan(0);
  await expect(
    runEngineeringCommand("types", ".", log, async () => {
      throw { killed: true, signal: "SIGTERM" };
    })
  ).rejects.toMatchObject({ record: { status: "timeout" } });
});
it("does not re-open extra slots on a brief load dip", async () => {
  const sample = () => ({ ...healthy, bundleBacklog: 0, load5: 16 });
  const slots = new RebuildSlots(3, "adaptive", sample);
  expect(
    await slots.run(
      () => {},
      async (_, d) => d
    )
  ).toMatchObject({ ceiling: 1, reason: "sustained-load" });
  const q = new BundleQueue("adaptive", sample);
  expect(
    (
      await q.run(
        () => {},
        async () => {},
        "checkout"
      )
    ).bundleAdmission
  ).toMatchObject({ ceiling: 1, reason: "load" });
});
