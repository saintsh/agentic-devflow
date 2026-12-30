import { createRequire } from "node:module";
import { describe, expect, it } from "vitest";
import {
  deliveryVerdict,
  type ProductReviewItem,
  type ProductReviewView,
  type ProductStatus,
} from "../packages/core-types/src/index";
import { readLocalArchive } from "./sample-archive";
import { candidateEvidence, productEvidence, versionEvidence } from "../apps/web-workbench/src/lib/evidence";
import {
  matchingArchive,
  nextStep,
  perFirst,
  reviewProgress,
  type ProductDesk,
} from "../apps/web-workbench/src/lib/product";
import { taskQueue } from "../apps/web-workbench/src/lib/tasks";
import { parseRoute, releasePath, requirementsPath } from "../apps/web-workbench/src/lib/router";
import { sectionFor } from "../apps/web-workbench/src/lib/workbench";
import { ProductReadinessPanel, ProductInsights } from "../apps/web-workbench/src/views/ProductResults";
import { ProductReview } from "../apps/web-workbench/src/views/ProductReview";
import type { BuildView } from "../apps/web-workbench/src/views/ReleaseBuildPanel";
import type { DeviceView } from "../apps/web-workbench/src/views/ReleaseDevicePanel";
import type { RequirementView, RoleInboxItem, TaskView } from "../apps/web-workbench/src/types";

// Use the same React instance as the web workspace without a second root dependency.
const web = createRequire(new URL("../apps/web-workbench/package.json", import.meta.url));
const { createElement } = web("react");
const { renderToStaticMarkup } = web("react-dom/server");

function parse(path: string) {
  const url = new URL(path, "http://localhost");
  return parseRoute(url.pathname, url.search);
}

describe("task and release navigation", () => {
  it("preserves search, status and role, with separate admission and guard destinations", () => {
    const task = parse(requirementsPath("qa", { view: "tasks", taskStatus: "active", q: "a + b" }));
    expect(sectionFor(task.route, "")).toBe("tasks");
    expect(task.search).toMatchObject({ role: "qa", taskStatus: "active", q: "a + b" });
    expect(parse("/requirements/tasks?taskStatus=bogus").search.taskStatus).toBe("all");
    for (const [tab, section] of [
      ["overview", "admission"],
      ["guard", "release"],
    ] as const) {
      const target = parse(releasePath("all", tab, "候选 2"));
      expect(sectionFor(target.route, "")).toBe(section);
      expect(target.route).toMatchObject({ version: "候选 2" });
    }
  });

  it("keeps old revisions and retried attempts out of active blockers even during search", () => {
    const base = {
      revision: 2,
      jobId: "first",
      attempt: 1,
      node: "dev",
      inputHash: "original",
      status: "failed",
      createdAt: "2026-01-01T01:00:00Z",
    } as TaskView;
    const tasks: TaskView[] = [
      base,
      { ...base, jobId: "rerun", attempt: 2, status: "running" },
      { ...base, jobId: "unrelated", inputHash: "other" },
      { ...base, jobId: "old", revision: 1, status: "blocked" },
    ];
    const req = { reqId: "A", revision: 2, cockpit: { tasks }, qaBugs: [] } as unknown as RequirementView;
    const inbox = [
      { reqId: "A", itemRefId: "BUG-1" },
      { reqId: "B", itemRefId: "BUG-2" },
    ] as RoleInboxItem[];
    const result = taskQueue([req], inbox, "");
    expect(result.manual.map((r) => r.item.itemRefId)).toEqual(["BUG-1"]);
    expect(result.jobs.filter((j) => j.group === "blocked").map((j) => j.job.jobId)).toEqual(["unrelated"]);
    expect(result.jobs.filter((j) => j.group === "active").map((j) => j.job.jobId)).toEqual(["rerun"]);
    expect(taskQueue([req], [], "FIRST").jobs[0]?.group).toBe("history");
  });

  it("never promotes demo, legacy, JVM or automated visual evidence to human sign-off", () => {
    const candidate = {
      id: "rc",
      revision: 1,
      manifestHash: "m",
      simulated: false,
      origin: "signed-ci",
      attemptId: "run",
      checks: [
        {
          platform: "android",
          status: "PASSED",
          artifactSha256: "a",
          qaReady: true,
          smokePassed: true,
          visualPassed: true,
          build: { platform: "android", version: "rc", reqId: "A", sha256: "a", attemptId: "run" },
        },
      ],
    };
    const evidence = (changes: object) =>
      candidateEvidence({
        reqId: "A",
        revision: 1,
        platforms: ["android", "ios"],
        readiness: { codeVerified: true },
        candidate: { ...candidate, ...changes },
      } as unknown as RequirementView);
    expect(evidence({})).toMatchObject([
      { build: "verified", device: "smoke", designer: "unknown", qa: "unknown" },
      { build: "missing", device: "missing" },
    ]);
    expect(evidence({ simulated: true })[0]?.build).toBe("simulated");
    expect(evidence({ legacy: true })[0]?.device).toBe("expired");
    expect(evidence({ origin: "signed-jvm" })[0]?.build).toBe("missing");
    expect(evidence({ checks: [...candidate.checks, ...candidate.checks] })[0]?.build).toBe("missing");
  });

  it("shows physical smoke independently of pending QA and matches manual sign-off to this exact revision and run", () => {
    const binding = { revision: 1, candidateId: "c", manifestHash: "m", scope: "ok", attemptId: "attempt" };
    const req = {
      revision: 1,
      reqId: "A",
      platforms: ["ios"],
      native: { scope: "ok" },
      readiness: { codeVerified: true, readyForQa: true },
      nativeReviews: [{ ...binding, role: "designer", reviewer: "design", platform: "ios" }],
      candidate: {
        id: "c",
        revision: 1,
        attemptId: "attempt",
        manifestHash: "m",
        native: {},
        origin: "signed-rn",
        checks: [
          {
            platform: "ios",
            status: "BLOCKED",
            artifactSha256: "a",
            packageVerified: true,
            qaReady: true,
            smokePassed: true,
            build: { reqId: "A", platform: "ios", version: "c", sha256: "a", attemptId: "run" },
          },
        ],
        platformReview: {
          receiptHash: "pkg",
          round: { ...binding, reqId: "A", tasks: [{ platform: "ios" }] },
          device: {
            receiptHash: "device",
            round: {
              deviceAttemptId: "run",
              buildReceiptHash: "pkg",
              attemptId: "attempt",
              execution: { mode: "physical" },
            },
          },
        },
      },
    } as unknown as RequirementView;
    expect(candidateEvidence(req)[0]).toMatchObject({ device: "smoke", designer: "signed", qa: "pending" });
    req.native!.scope = "superseded";
    expect(candidateEvidence(req)[0]?.designer).toBe("pending");
    req.candidate!.platformReview!.device!.round.buildReceiptHash = "old";
    expect(candidateEvidence(req)[0]?.device).toBe("missing");
    expect(candidateEvidence({ ...req, revision: 2 })[0]?.build).toBe("expired");
  });

  it("requires a current verified release, valid report and physical smoke receipt per platform", () => {
    const build = {
      status: "verified",
      packagesVerified: true,
      review: { receiptHash: "pkg", receipt: { reports: [{ platform: "ios", artifactSha256: "a" }] } },
    } as BuildView;
    const device = {
      status: "verified",
      readyForQa: true,
      round: { execution: { mode: "physical" } },
      review: { receiptHash: "run", platforms: [{ platform: "ios", smokePassed: true, blockers: [] }] },
    } as unknown as DeviceView;
    expect(versionEvidence(true, build, device).map((row) => row.device)).toEqual(["missing", "smoke"]);
    expect(
      versionEvidence(false, build, device).every((row) => row.build === "missing" && row.device === "missing"),
    ).toBe(true);
    device.round!.execution.mode = "preflight";
    expect(versionEvidence(true, build, device)[1]?.device).toBe("missing");
    expect(versionEvidence(true, build, { ...device, status: "preflight" })[1]?.device).toBe("preflight");
    expect(versionEvidence(true, { ...build, status: "invalid" }, device)[1]?.build).toBe("missing");
  });
});

describe("product delivery, scoped collaboration and archived evidence", () => {
  const archive = readLocalArchive();
  const desk: ProductDesk = {
    ...archive,
    rows: archive.rows.map((r) => ({ ...r, title: r.id, start: "", turns: 0, codingCalls: 0 })),
    verdict: deliveryVerdict(archive.goal, archive.planned, archive.first, archive.ms!, archive.tokens),
  };
  const item: ProductReviewItem = {
    ticket: "demo",
    revision: 2,
    cursor: "current",
    subject: "revision",
    receipt: "proof",
    phase: "pending",
    allowed: [],
    next: null,
    pending: ["designer", "qa"],
    decisions: [
      { actor: "one", role: "requester", action: "accept", active: true, at: "2026-01-01", note: "已核对" },
    ],
  };
  const team: ProductReviewView = {
    actor: "two",
    role: "qa",
    mode: "isolated",
    module: "module",
    items: [item],
    canRelease: false,
    readiness: null,
  };

  it("binds the opt-in local projection to exact original rows and never applies it to a team session", () => {
    const check = (overrides: Partial<ProductDesk>, host = "127.0.0.1") =>
      matchingArchive({ ...desk, ...overrides }, host, archive);
    expect(check({ rows: desk.rows.slice().reverse() })).toBe(archive);
    expect(check({ team })).toBeUndefined();
    expect(check({}, "example.com")).toBeUndefined();
    expect(check({ pin: "other" })).toBeUndefined();
    expect(check({ verdict: null })).toBeUndefined();
    expect(check({ rows: desk.rows.map((r) => ({ ...r, receipt: "different" })) })).toBeUndefined();
    expect(check({ rows: desk.rows.slice(1) })).toBeUndefined();
    expect(check({ tokens: 123 })).toBeUndefined();
    expect(matchingArchive(desk, "localhost", null)).toBeUndefined();
    expect(JSON.stringify(archive)).not.toMatch(/prdMarkdown|credentials|actor|note|promptHash|patch/);
  });

  it("shows the frozen membership separately from the same-input replay and original cost", () => {
    expect(archive.members.some((m) => m.ticket === archive.replay.ticket)).toBe(false);
    expect(archive.members.filter((m) => m.extraTitle).map((m) => m.revision)).toEqual([2]);
    expect(perFirst(desk)).toBe(1250.25);
    expect(perFirst({ first: 0, tokens: 900 })).toBeNull();
    expect(perFirst({ first: 5, tokens: null })).toBeNull();
    expect(productEvidence(archive.gate).every((r) => r.build === "incomplete" && r.designer === "unknown")).toBe(
      true,
    );
    const results = renderToStaticMarkup(createElement(ProductInsights, { desk, archive }));
    expect(results).toContain("1,250.25");
    expect(results).toContain("80%");
    expect(results).toContain("本版未纳入");
    const gate = renderToStaticMarkup(createElement(ProductReadinessPanel, { desk, archive }));
    expect(gate).toContain("暂不可发布");
    expect(gate).toContain("隔离复核 5 / 5");
    expect(gate).toContain(archive.members.find((m) => m.extraTitle)!.extraTitle);
  });

  it("removes release evidence on a failed live readiness check, even with a local archive", () => {
    const gate = renderToStaticMarkup(createElement(ProductReadinessPanel, { desk: { ...desk, team }, archive }));
    expect(gate).toContain("无法核验版本归档");
    expect(gate).not.toContain(archive.gate.releaseId);
    expect(gate).not.toContain('aria-label="版本准入"');
    const live = renderToStaticMarkup(createElement(ProductInsights, { desk: { ...desk, team }, archive }));
    expect(live).not.toContain("封版后");
    expect(live).not.toContain(archive.replay.receipt.slice(0, 16));
  });

  it("shows only authorized actions and honors invalidated approvals, returns and requester order", () => {
    expect(reviewProgress(item, "requester")).toBe("已确认");
    expect(reviewProgress({ ...item, pending: ["requester", "designer", "qa"] }, "qa")).toBe("待产品");
    expect(
      reviewProgress({ ...item, decisions: [{ ...item.decisions[0]!, active: false }] }, "requester"),
    ).not.toBe("已确认");
    expect(reviewProgress({ ...item, phase: "changes" }, "qa")).toBe("待新稿");
    const view = (allowed: ProductReviewItem["allowed"], disabled = false) =>
      renderToStaticMarkup(
        createElement(ProductReview, { item: { ...item, allowed }, team, disabled, send: async () => {} }),
      );
    expect(view([])).not.toContain("review-note");
    expect(view(["return"])).not.toContain('data-action="accept"');
    expect(view(["return"])).toContain('data-action="return"');
    expect(view(["answer"], true)).toMatch(/textarea[^>]+disabled/);
  });

  it("distinguishes an explicit acceptance-tool gap from product questions without rewriting input", () => {
    const row = {
      status: "clarify",
      stage: "acceptance",
      question: "场景格式只能检查返回值，无法验证原始输入参数",
    } as ProductStatus;
    expect(nextStep(row)?.technical).toBe(true);
    expect(nextStep({ ...row, question: "产品需要保留哪些输入参数？" })?.technical).toBe(false);
    expect(nextStep({ ...row, stage: "analysis" })?.technical).toBe(false);
    expect(nextStep({ ...row, status: "delivered" })).toBeUndefined();
  });
});
