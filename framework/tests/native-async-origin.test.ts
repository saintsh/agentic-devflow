import { expect, it } from "vitest";
import { classifyJestFailure } from "../packages/verifier-engine/native/evidence.js";
import { budgetPrompt } from "@client-agent-os/cli-drivers";
import { GrantSchema } from "@client-agent-os/core-types";

const testPath = "/repo/apps/reference/RN/services/feed/__tests__/page.test.ts";
const subject = "services/feed/page.ts";
const testTitle = "late response";
const ordinary = "export async function page(load:()=>Promise<void>){return load()}";
const custom =
  "import {PageError} from '../api/fault';\nexport async function page(){\n  throw new PageError('old');\n}";
const forwarded = "export class PageError extends Error{constructor(code:string){super(code)}}";
const loader = "const next=()=>Promise.reject(problem);const task=page(next);";
function observe({
  input = loader,
  source = ordinary,
  cls = forwarded,
  business = false,
  received = "old",
  move = 0,
  frame = 0,
  v4 = true,
  title = testTitle,
  disagree = false,
} = {}) {
  const testSource = [
    "import {page} from '../page';",
    "it('late response',async()=>{",
    "const problem=new Error('old');",
    input,
    "await expect(task).rejects.toThrow('changed');",
    "});",
  ].join("\n");
  const header =
    'expect(received).rejects.toThrow(expected)\n\nExpected substring: "changed"\nReceived message:   "' +
    received +
    '"\n\n';
  const stack = business
    ? "    > 3 |   throw new PageError('old');\n        |         ^\n\n      at RN/" + subject + ":3:" + (9 + frame)
    : "      at Object.<anonymous> (RN/services/feed/__tests__/page.test.ts:3:" + (15 + frame) + ")";
  const trace =
    "\n    at Object.toThrow (/repo/node_modules/expect/build/index.js:218:22)\n    at Object.toThrow (" +
    testPath +
    ":5:" +
    (28 + move) +
    ")";
  const message = header + stack;
  return classifyJestFailure(
    {
      fullName: title,
      status: "failed",
      failureDetails: [{ message, matcherResult: { message, pass: false } }],
      failureMessages: [(disagree ? "other" : "") + message + trace],
    },
    true,
    {
      testPath,
      testSource,
      load: (path) => (path === subject ? source : path === "services/api/fault.ts" ? cls : undefined),
    },
    v4 ? "jest-read-v4" : true
  ).kind;
}
it("binds loader errors to the exact service, constructor, assertion and rejection", () => {
  expect(observe()).toBe("assertion");
  expect(observe({ input: "const task=page(async()=>{throw problem});" })).toBe("assertion");
  expect(
    observe({
      input: "const task=page([Promise.reject(problem)]);",
      source: "export async function page(items:Promise<void>[]){return items[0]}",
    })
  ).toBe("assertion");
  for (const change of [
    { v4: false },
    { move: 1 },
    { frame: 1 },
    { title: "different" },
    { received: "wrong" },
    { disagree: true },
    { input: "const task=Promise.reject(problem);" },
    { input: "const wrong=new Error('old');const task=page(()=>Promise.reject(wrong));" },
    { input: "const next=()=>Promise.reject(problem);const task=page(other);" },
    { source: "export async function page(load:unknown){return 0}" },
  ])
    expect(observe(change)).not.toBe("assertion");
  expect(observe({ received: "TypeError: undefined" })).toBe("runtime");
});
it("recognizes a single indexed failure and rejects ambiguous or shadowed branches", () => {
  const input = "const task=page(index=>index===0?Promise.reject(problem):Promise.resolve({items:[],done:true}));";
  expect(observe({input})).toBe("assertion");
  for (const other of ["Promise.reject(problem)", "Promise.resolve(other())", "Promise.resolve(problem)", "load()"])
    expect(observe({input:input.replace("Promise.resolve({items:[],done:true})",other)})).toBe("missing");
  for(const change of [input.replace("===0","==0"),input.replace("index===","other==="),
    input.replaceAll("index","problem"),input.replace("reject(problem)","reject(other)")])
    expect(observe({input:change})).toBe("missing");
  expect(observe({input,frame:1})).toBe("missing");
  expect(observe({input,source:"export async function page(load:unknown){return 0}"})).toBe("missing");
});
it("requires a checked out named custom error preserving the original literal", () => {
  const base = { input: "const task=page();", source: custom, business: true };
  expect(observe(base)).toBe("assertion");
  for (const change of [
    { v4: false },
    { move: -1 },
    { frame: 1 },
    { input: "const task=other();" },
    { source: custom.replace("'old'", "'other'") },
    { cls: "" },
    { cls: forwarded.replace("super(code)", "super('old')") },
    { cls: forwarded.replace("super(code)", "super(code);this.message='old'") },
    { cls: forwarded.replace("export ", "") },
  ])
    expect(observe({ ...base, ...change })).not.toBe("assertion");
});
it("keeps governed v4 instructions distinct from the old prompt and retains unique decisions", () => {
  const request = {
    title: "one",
    prd: "unique-prd",
    decisions: ["unique-prd", "keep-this", "keep-this"],
    requests: [],
    pages: [],
    units: [],
    contract: "host-v2" as const,
  };
  const current = budgetPrompt("/rn", request, "jest-read-v4");
  expect(current.match(/unique-prd/g)).toHaveLength(1);
  expect(current.match(/keep-this/g)).toHaveLength(1);
  expect(current).toContain("local const Error");
  expect(budgetPrompt("/rn", request, "jest-read-v3").match(/unique-prd/g)).toHaveLength(2);
  const grant = {
    version: "reference.governance.v2",
    project: "reference",
    revision: 1,
    identity: "a".repeat(64),
    archive: "b".repeat(64),
    reviewMinutes: 1,
    organizationMax: "L4",
    projectMax: "L4",
    expiresAt: "2027-01-01T00:00:00.000Z",
    reviewers: [],
    rules: [
      {
        module: "reference/page",
        risk: "low",
        max: "L4",
        sampleRate: 0,
        complexity: { crossRequestIdentity: true, asynchronousLifecycle: true },
        capability: "complete",
        proof: "d".repeat(64),
        scope: "e".repeat(64),
        pilotCandidate: { version: "paired-v1", role: "scheduled", verification: "jest-read-v4" },
      },
    ],
  };
  expect(GrantSchema.safeParse(grant).success).toBe(true);
  const rule = grant.rules[0]!;
  for (const change of [
    { risk: "standard" },
    { max: "L5" },
    { sampleRate: 0.1 },
    { capability: "unknown" },
    { pilotCandidate: { ...rule.pilotCandidate, verification: "unknown" } },
    { pilotCandidate: { ...rule.pilotCandidate, arm: "astra-low" } },
  ]) {
    expect(GrantSchema.safeParse({ ...grant, rules: [{ ...rule, ...change }] }).success).toBe(false);
  }
});
