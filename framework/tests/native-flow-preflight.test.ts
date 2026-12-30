import { expect, it } from "vitest";
import type { NativeFlow } from "@client-agent-os/core-types";
import { flowPrompt } from "@client-agent-os/cli-drivers";
import {
  bindingControls,
  countControls,
  measurePreflight,
  validPreflight,
} from "../packages/verifier-engine/native/preflight.js";
import { classifyJestFailure, sha256, type EvidenceRow } from "../packages/verifier-engine/native/evidence.js";
import type { VersionEvidence } from "../packages/verifier-engine/native/impact.js";
import { flowPolicy } from "../apps/control-plane/src/native-flow.js";

const p = {
  preflight: "jest-v1",
  head: "123",
  tree: "version",
  requirement: "feed",
  units: ["feed", "loader"].map((name) => ({ name, source: name + ".ts", test: name + ".test.ts" })),
} as NativeFlow;
const base = p.units.map((u) => ({ suite: u.test, method: "baseline", kind: "pass" as const }));
function replay(edit: (r: VersionEvidence) => void = () => {}) {
  const suite = p.units[0]!.test;
  return measurePreflight(p, base, (group, tests) => {
    expect(group).toEqual(base.map((v) => v.suite));
    const text = tests.get(suite)!;
    const rows: EvidenceRow[] = [...base];
    const row = (id: string) => ({ suite, method: "verifier control " + id });
    let status: VersionEvidence["status"] = "complete";
    if (text.includes("unclassified")) {
      status = "missing";
      rows.push({ ...row("unclassified"), kind: "missing" });
    } else if (text.includes("throw new TypeError")) {
      status = "runtime";
      rows.push({ ...row("exception"), kind: "runtime" });
    } else {
      rows.push({ ...row("async"), kind: "pass" });
      for (const i of [1, 2])
        rows.push({ ...row("table"), kind: "pass", sample: "33:6:" + i + ":" + sha256(String(i * 11)) });
      for (const [key, matcher] of Object.entries({
        deep: "toEqual",
        scalar: "toBe",
        "missing-throw": "toThrow",
        "named-throw": "toThrow",
        "resolved-undefined": "resolves.toBeUndefined",
        "resolved-null": "resolves.toBeNull",
        "resolved-scalar": "resolves.toBe",
        "resolved-record": "resolves.toBe",
        "resolved-equal": "resolves.toEqual",
        count: "toHaveBeenCalledTimes",
        "unexpected-call": "toHaveBeenCalled",
        "fulfilled-toThrow": "rejects.toThrow",
        "fulfilled-toBe": "rejects.toBe",
      }))
        rows.push({ ...row(key), kind: "assertion", matcher, via: "structured" });
    }
    const r = { status, rows, implementation: sha256("original"), fixture: sha256(text) };
    edit(r);
    return r;
  });
}
it("binds measured controls to suite identity, baseline, requirement, version and flow policy", () => {
  const proof = replay().proof!;
  expect(proof.total).toBe(18);
  expect(validPreflight(p, [...base].reverse(), proof)).toBe(true);
  expect(validPreflight(p, base)).toBe(false);
  expect(validPreflight(p, base.slice(1), proof)).toBe(false);
  expect(validPreflight({ ...p, tree: "other" }, base, proof)).toBe(false);
  expect(validPreflight({ ...p, requirement: "other" }, base, proof)).toBe(false);
  expect(validPreflight(p, base, { ...proof, jest: "30" })).toBe(false);
  expect(validPreflight(p, base, { ...proof, batches: proof.batches.slice(1) })).toBe(false);
  const legacy = { ...p, preflight: undefined };
  expect(validPreflight(legacy, base)).toBe(true);
  expect(flowPolicy(legacy)).not.toEqual(flowPolicy(p));
  const input = { title: "Feed", prd: "data", decisions: [], pages: ["A", "B"], requests: ["GET"], units: p.units };
  const prompt = flowPrompt("/rn", { ...input, preflight: p.preflight });
  expect(prompt).toContain("Verifier preflight passed");
  expect(prompt).not.toContain("verifier control");
  expect(flowPrompt("/rn", input)).not.toContain("preflight");
});
it("refuses false green, lost or ambiguous rows, substituted code, wrong matcher and negative-control drift", () => {
  const mutations: Array<(r: VersionEvidence) => void> = [
    (r) => {
      r.fixture = null;
    },
    (r) => {
      if (r.status === "runtime") r.implementation = sha256("changed");
    },
    (r) => {
      if (r.status === "missing") r.rows.shift();
    },
    (r) => {
      if (r.status === "missing") r.status = "runtime";
    },
    (r) => {
      if (r.status === "runtime") r.rows.at(-1)!.kind = "missing";
    },
    (r) => {
      if (r.status === "complete") r.rows.at(-1)!.kind = "pass";
    },
    (r) => {
      r.rows.push(r.rows[0]!);
    },
    (r) => {
      r.rows.pop();
    },
    (r) => {
      const t = r.rows.find((v) => v.sample);
      if (t) t.sample = "33:6:1:" + sha256("22");
    },
    (r) => {
      const t = r.rows.find((v) => v.kind === "assertion");
      if (t) t.matcher = "toThrow";
    },
  ];
  for (const edit of mutations) expect(replay(edit).proof).toBeUndefined();
});

it("probes only repeated top-level module registrations and never executes a fixture factory", () => {
  const original = "jest.mock('../scope', () => { throw Error('not executed') });jest.doMock('api',()=>({}));";
  const tests = "jest.doMock('../scope',()=>({})); jest.doMock('api',()=>({})); jest.doMock('fresh',()=>({}));";
  expect(bindingControls(original, tests)).toHaveLength(2);
  expect(bindingControls(original, "// jest.doMock('api')\nconst s=\"jest.doMock('api')\";")).toEqual([]);
  expect(bindingControls(original, "jest.doMock('api');jest.doMock('api');")).toHaveLength(1);
  expect(countControls()).toBe(true);
});

it("requires both reports, business throw site and test assertion to prove a wrong literal rejection", () => {
  const code = "  throw new Error('no progress');";
  const testSource = "  await expect(old).rejects.toThrow('superseded');";
  const testPath = "/repo/apps/reference/RN/services/__tests__/feed.test.ts";
  const origin = { testPath, testSource, load: (path: string) => (path === "services/feed.ts" ? code : undefined) };
  const msg =
    'expect(received).rejects.toThrow(expected)\n\nExpected substring: "superseded"\nReceived message:   "no progress"\n\n    > 1 | ' +
    code +
    "\n        |       ^\n\n      at RN/services/feed.ts:1:9";
  const tail =
    "\n    at Object.toThrow (/repo/node_modules/expect/build/index.js:218:22)\n    at Object.toThrow (" +
    testPath +
    ":1:29)";
  const report = (message = msg, trace = tail) => ({
    status: "failed",
    failureDetails: [{ message, matcherResult: { message, pass: false } }],
    failureMessages: ["Error: " + message + trace],
  });
  const actual = classifyJestFailure(report(), true, origin);
  expect(actual).toEqual({ kind: "assertion", matcher: "rejects.toThrow", via: "jest29-promise" });
  expect(classifyJestFailure(report(), true).kind).toBe("missing");
  expect(classifyJestFailure(report(), false, origin).kind).toBe("missing");
  for (const r of [
    report(msg.replace("services/feed.ts", "services/other.ts")),
    report(msg.replace("1:9", "1:8")),
    report(msg.replace("superseded", "progress")),
    report(msg.replace("no progress", "another error")),
    report(msg, tail.replace(":1:29", ":1:28")),
    report(msg, tail.replace(testPath, testPath + "-other")),
    report(msg.replace("throw new Error", "throw new TypeError")),
    report(msg.replace("no progress", "Cannot find module")),
    { ...report(), failureMessages: ["Error: " + msg] },
    { ...report(), failureDetails: [{ ...report().failureDetails[0], message: "different" }] },
  ])
    expect(classifyJestFailure(r, true, origin).kind).not.toBe("assertion");
  for (const variation of [
    { load: () => undefined },
    { load: () => code.replace("no progress", "other") },
    { testSource: testSource.replace("superseded", "other") },
    { testSource: testSource.replace(".rejects.", ".resolves.") },
  ])
    expect(classifyJestFailure(report(), true, { ...origin, ...variation }).kind).toBe("missing");
});
