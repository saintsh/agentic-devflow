import { classifyJestFailure } from "../packages/verifier-engine/native/evidence.js";
import { expect, it } from "vitest";
import { DatabaseSync } from "node:sqlite";
import { createHash } from "node:crypto";
import {
  GovernanceJournal,
  type GovernanceHost,
  type RequirementRecord,
  type Task,
} from "@client-agent-os/durable-engine";
import { GrantSchema, observationContract, type GrantRule } from "@client-agent-os/core-types";
import { checkNativeDraft } from "../packages/verifier-engine/native/fixtures.js";
import { observationControls } from "../packages/verifier-engine/native/preflight.js";
import { budgetPrompt } from "@client-agent-os/cli-drivers";
import { digest } from "@client-agent-os/verifier-engine";
const key = "a".repeat(64);
const suite = "x/__tests__/entry.test.ts";
const mock =
  "import {read} from '../api';jest.mock('../api',()=>{ class Offline extends Error {} return {read:jest.fn(),Offline:Offline};});";
function check(body: string, original = mock, next = true) {
  return checkNativeDraft(
    { path: "x/entry.ts", original: "export const ready=false;" },
    { suite, original, tests: "it('observes',()=>{" + body + "});" },
    "export const ready=true;",
    ["x/api.ts"],
    next
  );
}
it("shares tested read forms with native generation while preserving v2 policy", () => {
  expect(observationControls()).toBe(true);
  const p = budgetPrompt(
    "/rn",
    { title: "test", prd: "p", decisions: [], pages: [], requests: [], units: [], contract: "host-v2" },
    observationContract.version
  );
  for (const expr of [observationContract.count, observationContract.projection]) {
    expect(check(expr)).toEqual([]);
    expect(check(expr, mock, false)).toContain("jest-setup");
    expect(p).toContain(expr);
  }
});
it("rejects mock escapes, alternate returns, shadowing and arbitrary projections", () => {
  const { count, projection } = observationContract;
  for (const body of [
    count + "leak(n)",
    count.replace("const", "let"),
    count.replace("n + 1", "n++"),
    projection.replace("=> value", "=> value()"),
    projection.replace("=> value", "=> value.id"),
    projection.replace("=> value", "=> other"),
    projection.replace("[value]", "[value=attack()]"),
    projection.replace("toEqual", "toContain"),
    projection.replace(".map(", ".forEach("),
    "const read=local;" + projection,
    "let x=jest.mocked(read).mock.calls.map(([op])=>op);expect(x).toEqual([])",
  ]) {
    expect(check(body)).toContain("jest-setup");
  }
  for (const setup of [
    mock.replace("class Offline", "if(flag)return {}; class Offline"),
    mock.replace("read:jest.fn()", "read:jest.fn(),read:other"),
    mock.replace("read:jest.fn()", "...other,read:jest.fn()"),
    mock.replace("class Offline", "class jest{} class Offline"),
    mock.replace("read:jest.fn()", "read:reference"),
  ]) {
    expect(check(count, setup)).toContain("jest-setup");
  }
});
const token = (role: string) => role.padEnd(40, "-");
function fixture(overrides: Partial<GrantRule> = {}, db = new DatabaseSync(":memory:")) {
  const journal = new GovernanceJournal(db);
  const policy = GrantSchema.parse({
    version: "reference.governance.v1",
    project: "reference",
    organizationMax: "L5",
    projectMax: "L4",
    revision: 2,
    expiresAt: new Date(Date.now() + 3600000).toISOString(),
    reviewMinutes: 5,
    archive: key,
    rules: [
      {
        module: "reference/trial",
        scope: key,
        max: "L5",
        risk: "low",
        capability: "complete",
        proof: key,
        complexity: { crossRequestIdentity: false, asynchronousLifecycle: false },
        pilotCandidate: false,
        sampleRate: 0,
        ...overrides,
      },
    ],
    reviewers: ["rd", "owner", "auditor"].map((role) => ({
      id: "review-" + role,
      role,
      tokenSha256: createHash("sha256").update(token(role)).digest("hex"),
    })),
  });
  const host: GovernanceHost = {
    policy,
    rule: policy.rules[0]!,
    budget: "astra-low",
    spec: key,
    validate: () => true,
    verifyPlan: (p) => p === "valid",
  };
  journal.install(host);
  const r = {
    reqId: "task-1",
    revision: 1,
    title: "卡片",
    targetModule: host.rule.module,
    prdMarkdown: "内容展示",
    platforms: ["ios", "android"],
    clarifications: [],
    testCases: [],
    uiIssues: [],
    qaBugs: [],
  } as unknown as RequirementRecord;
  const j = { jobId: "j1", body: { nativeSpec: key }, action: "dev", reqId: r.reqId, revision: 1 } as unknown as Task;
  const view = () => journal.view(r);
  const review = (action: string, role = "rd", binding = view().binding) =>
    journal.review(r, { revision: r.revision, binding, action, reason: "reviewed" }, "Bearer " + token(role));
  return { journal, view, r, j, host, review, db };
}
it("binds an optional self-report to an authorized decision and keeps missing durations unknown", () => {
  const { journal, r, view, review } = fixture({ risk: "high" });
  const input = { action: "approve", binding: view().binding, revision: r.revision, reason: "checked", reviewSeconds: 12 };
  expect(() => journal.review(r, input, "Bearer " + token("auditor"))).toThrow();
  expect(view().approval?.decisions).toEqual([]);
  journal.review(r, input, "Bearer " + token("rd"));
  expect(view().approval).toMatchObject({resolvedAt:null, decisions:[{seconds:12}]});
  review("approve", "owner");
  const closed = view().approval!;
  expect(closed.decisions.map(d => d.seconds)).toEqual([12, null]);
  expect(closed.resolvedAt).toEqual(closed.decisions[1]!.at);
  r.revision++;
  expect(view().approval?.decisions).toEqual([]);
});
it("requires separate approvals, invalidates changed inputs and prevents a second consumption", () => {
  const { review, journal, r, j, view, host, db } = fixture({ risk: "high" });
  expect(view()).toMatchObject({ level: "L2", status: "pending", required: ["rd", "owner"] });
  expect(() => review("approve", "auditor")).toThrow();
  expect(() => review("approve", "fake")).toThrow();
  expect(() => journal.reserve(r, j)).toThrow();
  const old = view().binding;
  r.revision++;
  expect(() => review("approve", "rd", old)).toThrow();
  review("approve");
  expect(() => review("approve")).toThrow();
  expect(() => journal.reserve(r, j)).toThrow();
  review("approve", "owner");
  expect(view().status).toBe("ready");
  expect(journal.view(r, Date.now() + 6 * 60000).status).toBe("pending");
  journal.reserve(r, j);
  expect(() => journal.reserve(r, j)).toThrow();
  expect(() => journal.consume(r, j, "wrong")).toThrow();
  journal.consume(r, j, "valid");
  expect(() => journal.consume(r, j, "valid")).toThrow();
  expect(journal.current(r, j)).toBe(true);
  expect(() => new GovernanceJournal(db).reserve(r, j)).toThrow();
  const reopened = new GovernanceJournal(db);
  reopened.install(host);
  expect(reopened.current(r, j)).toBe(true);
  expect(() => reopened.install({ ...host, policy: { ...host.policy, revision: 1 } })).toThrow();
  expect(() => db.exec("DELETE FROM delivery_governance")).toThrow();
  expect(() => db.exec("UPDATE delivery_governance SET entry='{}'")).toThrow();
  review("suspend", "owner");
  expect(journal.current(r, j)).toBe(false);
  review("restore", "owner");
  expect(journal.current(r, j)).toBe(false);
  expect(view().approved).toEqual([]);
  expect(view().status).toBe("denied");
  expect(() => journal.reserve(r, j)).toThrow();
  db.close();
});
it("keeps blocked modules fail closed and prevents owner self-approval", () => {
  const { r, view, j, journal, review, db } = fixture({ risk: "standard" });
  r.plan = { owner: "review-rd" } as RequirementRecord["plan"];
  expect(() => review("approve")).toThrow();
  r.plan = undefined;
  review("reject");
  review("suspend", "owner");
  review("restore", "owner");
  expect(view().status).toBe("rejected");
  expect(() => review("approve")).toThrow();
  expect(() => journal.reserve(r, j)).toThrow();
  r.revision++;
  r.title = "登录支付";
  expect(view()).toMatchObject({ level: "L1", status: "denied" });
  expect(() => review("approve")).toThrow();
  db.close();
  for (const [overrides, level] of [
    [{ max: "L1" }, "L1"],
    [{ capability: "missing", proof: null }, "L1"],
    [{ capability: "partial" }, "L2"],
  ] as const) {
    const x = fixture(overrides);
    expect(x.view().level).toBe(level);
    expect(() => x.journal.reserve(x.r, x.j)).toThrow();
    x.db.close();
  }
});
it("samples after a bound machine check and never grants QA or release", () => {
  const { journal, r, j, review, view, db } = fixture({ sampleRate: 1 });
  journal.reserve(r, j);
  journal.consume(r, j, "valid");
  journal.finish(r, j, key, true);
  expect(view().status).toBe("sample");
  expect(() => review("sample-pass")).toThrow();
  review("sample-pass", "auditor");
  expect(view()).toMatchObject({ engineeringAccepted: true, release: "human", readyForQa: false });
  expect(JSON.stringify(view())).not.toContain(token("auditor"));
  db.close();
});
it("tightens permissions on repeated failures and requires explicit restoration", () => {
  const { journal, j, r, view, review, db } = fixture();
  for (let i = 0; i < 4; i++) {
    r.revision++;
    j.jobId = "job-" + i;
    j.revision = r.revision;
    if (i >= 2) {
      expect(view().status).toBe("pending");
      review("approve");
    }
    journal.reserve(r, j);
    journal.finish(r, j, digest(i), false);
  }
  r.revision++;
  expect(view()).toMatchObject({ status: "denied", level: "L1", failures: 4 });
  expect(() => review("restore", "rd")).toThrow();
  review("restore", "owner");
  expect(view()).toMatchObject({ status: "ready", failures: 0 });
  db.close();
});

it("attributes a fulfilled multiline promise only to the exact awaited literal test and paired trace", () => {
  const testSource = "it('missing rejection',async()=>{await expect(save()).rejects.toThrow('bad')});";
  const origin = { testSource, testPath: "/repo/RN/input.test.ts", load: () => undefined };
  const col = testSource.indexOf("expect(") + 1;
  const trace =
    "\n    at expect (/repo/node_modules/expect/build/index.js:113:15)\n    at Object.expect (/repo/RN/input.test.ts:1:" +
    col +
    ")";
  const msg =
    'expect(received).rejects.toThrow()\n\nReceived promise resolved instead of rejected\nResolved to value: {"text":"two\nlines"}';
  const raw = (message = msg, tail = trace) => ({
    fullName: "missing rejection",
    status: "failed",
    failureDetails: [{ message }],
    failureMessages: ["Error: " + message + tail],
  });
  expect(classifyJestFailure(raw(), true, origin, true).kind).toBe("assertion");
  expect(classifyJestFailure(raw(), true, origin).kind).toBe("missing");
  for (const invalid of [
    raw(msg, trace.replace("input", "other")),
    raw(msg, trace.replace(":" + col + ")", ":1)")),
    raw(msg.replace("two", "two\n    at code")),
    raw(msg + "\nextra"),
    { ...raw(), fullName: "wrong" },
    { ...raw(), failureMessages: ["Error: " + msg + "changed" + trace] },
  ])
    expect(classifyJestFailure(invalid, true, origin, true).kind).not.toBe("assertion");
  for (const code of [
    testSource.replace("await", "void "),
    testSource.replace("'bad'", "variable"),
    testSource.replace("toThrow", "toBe"),
  ])
    expect(classifyJestFailure(raw(), true, { ...origin, testSource: code }, true).kind).toBe("missing");
});

it("binds the assignee and invalidates approval if that person changes", () => {
  const { r, review, view, db } = fixture({ risk: "standard" });
  review("approve");
  expect(view().status).toBe("ready");
  r.plan = { owner: "Review-RD" } as RequirementRecord["plan"];
  expect(view().status).toBe("pending");
  expect(() => review("approve")).toThrow();
  db.close();
});
it("suspends on negative sampling and cannot reinstate the failed result", () => {
  const { r, j, journal, review, view, db } = fixture({ sampleRate: 1 });
  journal.reserve(r, j);
  journal.consume(r, j, "valid");
  journal.finish(r, j, key, true);
  review("sample-fail", "auditor");
  expect(view()).toMatchObject({ status: "suspended", level: "L1", engineeringAccepted: false });
  review("restore", "owner");
  expect(view().status).toBe("denied");
  r.revision++;
  expect(view().status).toBe("ready");
  db.close();
});

it("separates a sealed review receipt from an executable lease", () => {
  const { r, j, journal, review, db } = fixture({ sampleRate: 1 });
  journal.reserve(r, j);
  journal.consume(r, j, "valid");
  journal.finish(r, j, key, true);
  j.status = "completed";
  expect(journal.current(r, j)).toBe(false);
  expect(journal.reviewable(r, j)).toBe(false);
  expect(journal.reviewable(r, j, digest("other"))).toBe(false);
  expect(journal.reviewable(r, { ...j, jobId: "another" }, key)).toBe(false);
  expect(journal.reviewable(r, j, key)).toBe(true);
  review("sample-pass", "auditor");
  expect(journal.reviewable(r, j, key)).toBe(true);
  expect(() => journal.consume(r, j, "valid")).toThrow();
  expect(() => journal.reserve(r, j)).toThrow();
  review("suspend", "owner");
  expect(journal.reviewable(r, j, key)).toBe(false);
  review("restore", "owner");
  expect(journal.reviewable(r, j, key)).toBe(false);
  db.close();
});
