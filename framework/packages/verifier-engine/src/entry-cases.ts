import { execFileSync } from "node:child_process";
import { join } from "node:path";
import { EntrySamplesSchema, type ChangePlan, type EntryTrace, type ReplayReport } from "@client-agent-os/core-types";
import { digest, unique } from "./manifest.js";

export function renderEntrySuite(harness: string, trace: EntryTrace, json: unknown) {
  const { samples } = EntrySamplesSchema.parse(json);
  const events = trace.routes.map(r => r.event);
  if (samples.length * events.length > 64) throw Error("入口测试数量超限");
  const probes = events.flatMap(event => samples.map(row => ({
    method: event + " " + row.id, title: event + " · " + row.title,
    ...(row.before === "failed" ? { before: "failed" as const, expected: true } : { before: "passed" as const }),
  })));
  // Never execute snippets from the model. Only the trusted adapter and these test statements run.
  const data = samples.map(({ id, data }) => ({ id, data }));
  const code = [
    harness.trim(), "",
    "const cases = " + JSON.stringify(data) + ";",
    "for (const event of " + JSON.stringify(events) + ") {",
    "  for (const { id, data } of cases) {",
    "    test(event + ' ' + id, async () => {",
    "      expect(await exercise(event, data)).toBe(true);",
    "    });",
    "  }",
    "}", "",
  ].join("\n");
  return { probes, code, samplesSha256: digest(samples) };
}

export function formatSuite(app: string, path: string, code: string) {
  const test = execFileSync(join(app, "node_modules/.bin/prettier"), ["--stdin-filepath", path], {
    cwd: app, input: code, timeout: 15_000, maxBuffer: 128 * 1024,
    env: { PATH: process.env.PATH, HOME: process.env.HOME },
  });
  if (!test.length || test.length > 24 * 1024) throw Error("入口套件大小不适合完整审查");
  return test;
}

export function checkProbes(plan: Pick<ChangePlan, "probes" | "test">, report: ReplayReport, stage: "red" | "green") {
  const { tests } = report;
  unique(tests.map(t => t.method), "断言");
  if (tests.length !== plan.probes.length || tests.some(t => t.suite !== plan.test)) throw Error("新增用例范围已变化");
  for (const probe of plan.probes) {
    const test = tests.find(t => t.method === probe.method);
    if (!test) throw Error("缺少指定的用例方法");
    if (stage === "red" && probe.before === "failed") {
      if (test.status !== "failed" || test.matcher !== "toBe" || test.expected !== probe.expected ||
          test.actual !== !probe.expected) throw Error("未命中预期的布尔断言 · " + probe.title);
    } else if (test.status !== "passed" || test.matcher) throw Error("用例未通过 · " + probe.title);
  }
}
