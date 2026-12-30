import { expect, it } from "vitest";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { digest } from "@client-agent-os/verifier-engine";
import {
  requiresStableInput,
  type ProductStatus,
  type EnterprisePrincipal,
  type ProductAnalysis,
  type ProductAcceptance,
} from "@client-agent-os/core-types";
import { scopedEdits, validateNewTest } from "../packages/verifier-engine/native/feature-candidate.js";
import { productEdges, inputCheck } from "../packages/verifier-engine/native/product-inspection.js";
import {
  assembleVersion,
  assertVersionPlan,
  type ProductMember,
} from "../apps/control-plane/src/product-version.js";
import { completeRows, type EvidenceHost } from "../apps/control-plane/src/product-evidence.js";
import { ProductReviewBoard } from "../apps/control-plane/src/product-review.js";
import type { ProductDesk } from "../apps/control-plane/src/product-desk.js";

it("checks input preservation on the specified unit and refuses a vacuous test", () => {
  const request = { title: "预览标签", prdMarkdown: "预览不要修改输入列表。" };
  const plan = { rules: [{ quote: request.prdMarkdown, units: [1] }] } as ProductAnalysis;
  expect(requiresStableInput(request.prdMarkdown)).toBe(true);
  expect(requiresStableInput("原地修改输入列表。")).toBe(false);
  const cases = (args: unknown[]) =>
    ({
      cases: [
        { changes: [], preserves: [] },
        { changes: [], preserves: [{ rule: 0, args, path: [], expected: true }] },
      ],
    }) as ProductAcceptance;
  const a = cases([[1, 2]]);
  const edges = productEdges(request, plan, a);
  expect(edges).toEqual([{ unit: 1, unchanged: true, example: a.cases[1].preserves[0] }]);
  expect(() => productEdges(request, plan, cases(["input"]))).toThrow("missing-object-input");
  expect(() => productEdges(request, plan, cases([[]]))).toThrow("missing-object-input");
  expect(() => inputCheck("test", "invalid()", [])).toThrow();
});
it("only accepts unique and non-overlapping edits inside the frozen zone, including deletion", () => {
  const code = "before;\nfunction test(){\n  old();\n  work();\n}\nconst outside=true;";
  const zone = { file: "services/feature.ts", from: "function test()", until: "const outside=" };
  const replace = (before: string, after: string) => ({ before, after });
  expect(scopedEdits(code, zone, [replace("  old();\n", ""), replace("work();", "next();")])).toBe(
    code.replace("  old();\n", "").replace("work();", "next();"),
  );
  expect(() => scopedEdits(code, zone, [replace("old();", "work();"), replace("old()", "work()")])).toThrow(
    "outside-source-zone",
  );
  expect(() => scopedEdits(code, zone, [replace("before;", "next();")])).toThrow("outside-source-zone");
  expect(() => scopedEdits(code, zone, [replace("work()", "console.log()")])).toThrow("outside-capability");
  expect(() => scopedEdits(code, zone, [replace("();", ";")])).toThrow("ambiguous-anchor");
  expect(() =>
    validateNewTest("services/__tests__/foo.test.ts", "", "spec", "});it.skip('x',async()=>{"),
  ).toThrow();
});

const host = {
  snapshot: { head: "1".repeat(40), tree: digest(1) },
  runtime: { fingerprint: digest(2) },
} as EvidenceHost;
function member(k: number): ProductMember {
  const path = "services/group/unit" + k + ".ts",
    suite = "services/group/__tests__/unit" + k + ".test.ts";
  return {
    ticket: "prd-" + digest(k).slice(0, 24),
    module: "group",
    receipt: digest(k + 10),
    revision: 1,
    contract: digest(k + 20),
    evidence: digest(k + 30),
    baseline: digest(host.snapshot),
    environment: digest(host.runtime),
    files: { sources: new Map([[path, "source"]]), tests: new Map([[suite, "test"]]), regression: [] },
    expected: [{ suite, method: "old", kind: "pass" }],
    checks: [{ suite, methods: ["unused"], code: "independent test" }],
  };
}
it("holds the version across ordering changes but invalidates it for a new contract, missing method or a modified test", () => {
  const a = member(1),
    b = member(2),
    plan = assembleVersion(host, [a, b]);
  expect(assembleVersion(host, [b, a]).ticketHash).toEqual(plan.ticketHash);
  expect(assembleVersion(host, [{ ...a, contract: digest("correction") }, b]).ticketHash).not.toEqual(
    plan.ticketHash,
  );
  expect(() => assembleVersion(host, [a, { ...b, receipt: a.receipt }])).toThrow("invalid-roster");
  expect(() => assembleVersion(host, [a, { ...b, environment: digest("other") }])).toThrow("mixed-baseline");
  expect(() => assembleVersion(host, [a, { ...a, ticket: b.ticket, receipt: b.receipt }])).toThrow(
    "file-collision",
  );
  expect(() => assembleVersion(host, [{ ...a, checks: [...a.checks, ...a.checks] }])).toThrow("probe-collision");
  expect(() => completeRows(plan.expected, plan.expected, plan.checks)).toThrow("method-drift");
  expect(() =>
    completeRows(
      [...plan.expected, ...plan.checks.map((r) => ({ ...r, kind: "runtime" as const }))],
      plan.expected,
      plan.checks,
    ),
  ).toThrow("failed-regression");
  plan.inputs.tests.set(a.expected[0]!.suite, "changed");
  expect(() => assertVersionPlan(plan)).toThrow("version-drift");
});

it("binds a revision to its parent, keeps a returned issue through revocation and detects missing events after restart", async () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "aos-review-test-")));
  const file = join(root, "events.sqlite");
  const m = member(5);
  let current = {
    receipt: m.receipt,
    revision: 1,
    contract: m.contract,
    evidence: m.evidence,
    previous: undefined as string | undefined,
  };
  const row: ProductStatus = {
    id: m.ticket,
    title: "回归",
    stage: "receipt",
    start: "now",
    finish: "later",
    status: "delivered",
    contract: m.contract,
    receipt: m.receipt,
    recovered: true,
    turns: 2,
    codingCalls: 1,
    tokens: 300,
  };
  const desk = { view: () => ({ rows: [row] }) } as unknown as ProductDesk;
  let principal: EnterprisePrincipal;
  const revoked = new Set<string>();
  const authority: ConstructorParameters<typeof ProductReviewBoard>[0] = {
    pin: digest("test"),
    isolated: true,
    supportsProductReview: () => true,
    request: async (_module, token, fn) => {
      principal = {
        id: "lab-" + token,
        role: token as EnterprisePrincipal["role"],
        epoch: 1,
        expires: Date.now() + 5000,
        credential: digest("test"),
      };
      return fn(principal);
    },
    active: (_module, id) => !revoked.has(id),
    require: (_module, ...roles) => {
      if (!roles.includes(principal.role) || revoked.has(principal.id)) throw Error("role");
      return principal;
    },
  };
  const open = () => new ProductReviewBoard(authority, "team", file, "isolated", () => current);
  let board: ProductReviewBoard | undefined;
  try {
    expect(() => new ProductReviewBoard(authority, "team", file, "enterprise", () => current)).toThrow();
    board = open();
    const item = () => board!.status([row]).items[0]!;
    const payload = () => {
      const { ticket, subject, cursor } = item();
      return { ticket, subject, cursor, note: "复核通过", action: "accept" };
    };
    const post = (token: string, body = payload()) => board!.respond(desk, token, "review", body);
    const old = payload();
    await expect(post("qa")).rejects.toThrow();
    await post("requester");
    await expect(post("designer", old)).rejects.toThrow();
    await post("designer");
    await post("qa", { ...payload(), action: "return", note: "缺复现条件" });
    const id = item().next?.id;
    expect(id).toBeTruthy();
    revoked.add("lab-qa");
    board.close();
    board = open();
    expect(item().next?.id).toBe(id);
    expect(item().phase).toBe("changes");
    current = { ...current, revision: 2, receipt: digest(60), previous: digest(999) };
    expect(item).toThrow();
    current.previous = m.receipt;
    expect(item().pending).toEqual(["requester", "designer", "qa"]);
    await expect(post("requester", old)).rejects.toThrow();
    await post("requester");
    await expect(post("qa")).rejects.toThrow();
    board.close();
    board = undefined;
    const db = new DatabaseSync(file);
    db.exec("DELETE FROM reviews WHERE seq=2");
    db.close();
    expect(open).toThrow(/协作记录/);
  } finally {
    board?.close();
    rmSync(root, { recursive: true, force: true });
  }
});
