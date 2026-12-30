import { classifyJestFailure } from "../packages/verifier-engine/native/evidence.js";
import { it, expect, vi } from "vitest";
import { flowPrompt } from "@client-agent-os/cli-drivers";
import { flowTestCapabilities } from "@client-agent-os/core-types";
import { checkNativeDraft } from "../packages/verifier-engine/native/fixtures.js";
import { readNativeResource } from "../apps/control-plane/src/native-collection.js";

const fixture =
  "import {WAIT_MS} from '../art';beforeEach(()=>{jest.useFakeTimers();});afterEach(()=>jest.useRealTimers());";
const original = "export const WAIT_MS=400; export const key=0;";
const candidate = original.replace("key=0", "key=1");
const advance = "jest.advanceTimersByTime(WAIT_MS-1);",
  count = "expect(jest.getTimerCount()).toBe(0);";
function reasons(code: string, base = fixture, source = candidate, peers = ["x/store.ts"]) {
  return checkNativeDraft(
    { path: "x/art.ts", original },
    { suite: "x/__tests__/art.test.ts", original: base, tests: "it('test',()=>{" + code + "expect(1).toBe(1);});" },
    source,
    peers
  );
}
it("shares timer capabilities with the prompt, resolving only unchanged duration constants in the tested unit", () => {
  const text = flowPrompt("/fixture", {
    title: "title",
    prd: "sample",
    decisions: [],
    pages: [],
    requests: [],
    units: [],
  });
  const { version, timer, mockResponses } = flowTestCapabilities;
  for (const name of [version, ...mockResponses, timer.pending, timer.advance, String(timer.maxMs)])
    expect(text).toContain(name);
  expect(reasons(count + advance)).toEqual([]);
  expect(reasons(advance.replace("-1", "-400"))).toEqual([]);
  expect(reasons(advance + count, fixture, candidate, [])).toContain("jest-setup");
  for (const base of [
    fixture.replace("beforeEach", "setup"),
    fixture.replace("afterEach", "cleanup"),
    fixture.replace("../art", "../other"),
    "",
  ]) {
    expect(reasons(advance, base)).toContain("jest-setup");
  }
  expect(reasons(advance, fixture, candidate.replace("400", "500"))).toContain("jest-setup");
});
it("rejects dynamic or out-of-range time, rebinding, clock control and timer count escape", () => {
  for (const code of [
    "const WAIT_MS=999999;" + advance,
    advance.replace("-1", "-401"),
    advance.replace("-1", "+1"),
    advance.replace("-1", "-other"),
    advance.replace("WAIT_MS", "read()"),
    "jest.advanceTimersByTime(60001);",
    "jest.advanceTimersByTime(2.5);",
    "jest.setSystemTime(0);",
    "const alias=jest.getTimerCount();",
    "jest.getTimerCount();",
    "consume(jest.getTimerCount());",
    "expect(jest.getTimerCount(1)).toBe(1);",
    "expect(jest.getTimerCount()).toBe(n);",
    "expect(jest.getTimerCount()).toEqual(1);",
    "return " + count,
    "jest.useRealTimers();",
  ])
    expect(reasons(code), code).toContain("jest-setup");
  expect(reasons(count, "")).toContain("jest-setup");
});
it("bounds GET recovery, stops on semantic failures and refuses mutation endpoints", async () => {
  const request = vi.fn(async () => new Response("", { status: 503 }));
  const read = (path = "jobs/id") => readNativeResource("http://127.0.0.1", path, { request });
  await expect(read()).rejects.toThrow("耗尽");
  expect(request).toHaveBeenCalledTimes(3);
  request.mockClear().mockResolvedValue(new Response("error", { status: 409 }));
  await expect(read()).rejects.toThrow("409");
  await expect(read("jobs/id/retry")).rejects.toThrow("路径");
  await expect(read("requirements/a/dev")).rejects.toThrow("路径");
  expect(request).toHaveBeenCalledTimes(1);
});
it("does not retry malformed evidence and respects cancellation", async () => {
  const request = vi.fn(async () => new Response("{"));
  const controller = new AbortController();
  const read = () =>
    readNativeResource("http://127.0.0.1", "jobs/id/proposals", { request, signal: controller.signal });
  await expect(read()).rejects.toThrow();
  controller.abort();
  await expect(read()).rejects.toThrow();
  expect(request).toHaveBeenCalledTimes(1);
});

it("repeats an interrupted body read without exposing the failed response", async () => {
  const events: string[] = [];
  const request = vi.fn(async () => new Response('{"ready":true}'));
  request.mockResolvedValueOnce(
    new Response(
      new ReadableStream({
        start(controller) {
          controller.enqueue(new TextEncoder().encode("partial"));
          controller.error(new Error("broken stream"));
        },
      })
    )
  );
  expect(
    await readNativeResource("http://127.0.0.1", "requirements", { request, onRetry: (f) => events.push(f.cause) })
  ).toEqual({ ready: true });
  expect(events).toEqual(["body"]);
  expect(request).toHaveBeenCalledTimes(2);
});

it("keeps a scalar baseline local to call-count assertions against its original named mock", () => {
  const base = "import {load} from '../api';jest.mock('../api',()=>({load:jest.fn()}));";
  const count = "const n=jest.mocked(load).mock.calls.length;";
  const assertion = "expect(load).toHaveBeenCalledTimes(n+2);";
  const ok = count + assertion;
  expect(reasons(ok, base)).toEqual([]);
  expect(reasons("let data: Awaited<ReturnType<typeof load>>;" + ok, base)).toEqual([]);
  expect(reasons("const kind = typeof load;" + ok, base)).toContain("jest-setup");
  expect(reasons("const alias = load;" + ok, base)).toContain("jest-setup");
  expect(reasons(count + assertion.replace("n+2", "n"), base)).toEqual([]);
  expect(reasons(ok, base, candidate, [])).toContain("jest-setup");
  expect(reasons(ok, base.replace("load:jest.fn()", "save:jest.fn()"))).toContain("jest-setup");
  for (const body of [
    ok.replace("const", "let"),
    count + "send(n);",
    count + "expect(other).toHaveBeenCalledTimes(n);",
    ok.replace("n+2", "n+delta"),
    ok.replace("n+2", "n++"),
    ok.replace("const n", "const load=other;const n"),
    ok.replace(".calls.length", ".calls"),
    "const f=()=>{" + ok + "};",
    ok + "const x=n;",
  ])
    expect(reasons(body, base), body).toContain("jest-setup");
});
it("accepts a resolved-instead-of-rejected identity report only with the paired Jest details", () => {
  const msg = "expect(received).rejects.toBe()\n\nReceived promise resolved instead of rejected\nResolved to value: {}";
  const row = (message = msg, body = message) => ({
    status: "failed",
    failureDetails: [{ message }],
    failureMessages: ["Error: " + body + "\n    at run (s.ts:1:2)"],
  });
  expect(classifyJestFailure(row(), true)).toEqual({
    kind: "assertion",
    matcher: "rejects.toBe",
    via: "jest29-promise",
  });
  expect(classifyJestFailure(row())).toEqual({ kind: "missing" });
  for (const bad of [
    row(msg, msg + "extra"),
    row(msg.replace("toBe", "fake")),
    row(msg.replace("resolved", "rejected")),
    row(msg.replace("{}", "TypeError: bad")),
    { ...row(), failureMessages: [msg] },
  ])
    expect(classifyJestFailure(bad, true).kind).not.toBe("assertion");
});
