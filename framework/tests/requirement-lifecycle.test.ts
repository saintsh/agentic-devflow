import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { startControlPlane } from "@client-agent-os/control-plane";
import { MockCliDriver } from "@client-agent-os/cli-drivers";
import { loadAgenticConfig } from "@client-agent-os/core-types";
import {
  RequirementLifecycleStore, SqliteWorkflowStore, computeReleaseReadiness,
  type WorkflowRuntimeContext,
} from "@client-agent-os/durable-engine";

const sale = { title: "商品详情页限时秒杀", prdMarkdown: "倒计时结束后禁止操作", targetModule: "shared/product" };
const ui = { platform: "android", theme: "dark", fontScale: 1.3, pinX: 45, pinY: 33, note: "大字体标题被截断" } as const;
const bug = { title: "过期后仍可下单", description: "恢复前台未刷新", platform: "android" } as const;
const cleanup: Array<() => void | Promise<void>> = [];
afterEach(async () => { while (cleanup.length) await cleanup.pop()!(); });

function fixture() {
  const reqs = new RequirementLifecycleStore(":memory:");
  const store = new SqliteWorkflowStore(":memory:");
  cleanup.push(() => { reqs.close(); store.close(); });
  const ctx: WorkflowRuntimeContext = {
    config: loadAgenticConfig("agentic.config.example.yaml"), store, overrideDriver: "mock",
    registry: { mock: new MockCliDriver() },
  };
  const failed = { ...ctx, registry: { mock: new MockCliDriver({ failCount: 100 }) } };
  const { reqId } = reqs.createRequirement(sale);
  return { reqs, store, ctx, failed, reqId };
}

async function server() {
  const dir = mkdtempSync(join(tmpdir(), "aos-lifecycle-"));
  cleanup.push(() => rmSync(dir, { recursive: true, force: true }));
  const cp = await startControlPlane({
    port: 0,
    configPath: "agentic.config.example.yaml",
    sqlitePath: join(dir, "test.sqlite"),
  });
  cleanup.push(cp.close);
  return async (path: string, data?: unknown, status = 200) => {
    const res = await fetch(cp.url + "/api/" + path, data === undefined ? {} : {
      method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(data),
    });
    const json = await res.json();
    expect(res.status, JSON.stringify(json).slice(0, 150)).toBe(status);
    return json;
  };
}

describe("Requirement delivery", () => {
  it("keeps the collaborative demo usable without manufacturing release evidence", async () => {
    const api = await server();
    const create = { ...sale, requestId: "create-once" };
    const { requirement: initial } = await api("requirements", create);
    const path = "requirements/" + initial.reqId;
    expect((await api("requirements", create)).requirement.reqId).toBe(initial.reqId);
    await api("requirements", { ...create, title: "different" }, 409);
    expect(initial.clarifications[0].question).toMatch(/活动结束/);
    await api(path + "/dev", {}, 409);
    await api(path + "/clarifications/missing", {}, 404);
    const { requirement: plan } = await api(path + "/clarify", {});
    expect(plan.currentStage).toBe("design_contract");
    expect(plan.techDesign.analyticsEvents.length).toBeGreaterThanOrEqual(3);
    expect(plan.testCases.length).toBeGreaterThanOrEqual(6);
    expect(JSON.stringify(plan)).not.toMatch(/优惠券|checkout/i);
    const { requirement: dev } = await api(path + "/dev", { driverMode: "mock-triad" });
    expect(dev.execution).toBe("SIMULATED");
    await api(path + "/candidate", undefined, 409);
    expect((await api("roi")).metrics.totalRuns).toBe(0);
    expect(dev.codeReview).toMatchObject({ passed: false, tier0GradlePassed: false });
    const inbox = await api("workspace/overview?role=all");
    expect(inbox.inbox.filter((i: { reqId: string }) => i.reqId === dev.reqId)
      .map((i: { kind: string }) => i.kind)).toEqual(expect.arrayContaining(["rd_pr_review", "visual_review", "qa_review"]));
    expect(inbox.metrics.total).toBe(0);
    expect(inbox.previewBuilds).toEqual([]);

    const { issue, requirement: rc2 } = await api(path + "/ui-issues", ui);
    expect(issue.status).toBe("ready_for_designer");
    expect(rc2.candidate.parentId).toBe(dev.candidate.id);
    const accept = path + "/ui-issues/" + issue.issueId + "/accept";
    await api(accept, { candidateId: dev.candidate.id }, 409);
    await api(accept, { candidateId: rc2.candidate.id });
    const { bug: fixed, requirement: rc3 } = await api(path + "/qa/bugs", { ...bug, simulateCheatingFallback: true });
    expect(fixed.status).toBe("ready_for_qa");
    expect(fixed.driverUsed).toBe("codex-cli");
    expect(fixed.reproTransition).toBe("NONE");
    expect(rc3.uiIssues[0].status).toBe("ready_for_designer");
    const token = { candidateId: rc3.candidate.id };
    await api(accept, token);
    await api(path + "/qa/bugs/" + fixed.bugId + "/close", token);
    const { requirement: demo } = await api(path + "/qa/run-tests", { ...token, passed: true });
    expect(demo.readiness.readyForRelease).toBe(false);
    expect(demo.readiness.autoResolvedBugRatePct).toBeNull();
    expect(demo.testCases.every((t: { status: string }) => t.status === "pending")).toBe(true);
  });

  it("can auto-start after the last individual confirmation and invalidates old approvals on amendment", async () => {
    const api = await server();
    const { requirement: r } = await api("requirements", sale);
    const path = "requirements/" + r.reqId;
    let result;
    for (const c of r.clarifications) {
      result = await api(path + "/clarifications/" + c.id, { confirm: true, autoDevelop: true });
    }
    expect(result.requirement.candidate.id).toContain("v1-rc1");
    const token = { candidateId: result.requirement.candidate.id };
    await api(path + "/approve", token);
    const { requirement } = await api(path + "/clarifications/CL-01", { answer: "必须联网重新核价" });
    expect(requirement.revision).toBe(2);
    expect(requirement.candidate).toBeUndefined();
    expect(requirement.codeReview).toBeNull();
    expect(JSON.stringify(requirement.testCases)).toContain("必须联网重新核价");
    await api(path + "/approve", token, 409);
  });

  it("does not promote a failed plan or failed retry and correctly routes UI escalations", async () => {
    const { reqs, failed, reqId } = fixture();
    reqs.confirmClarifications(reqId);
    const { card, requirement } = await reqs.executeKmpDevAndReview(reqId, failed);
    expect(card.decision).toBe("ESCALATED_L2");
    expect(requirement.codeReview?.passed).toBe(false);
    expect(requirement.candidate).toBeUndefined();
    await expect(reqs.runQaTestSuite(reqId, ".")).rejects.toThrow();
    expect(computeReleaseReadiness(requirement).readyForRelease).toBe(false);
    const api = await server();
    await api("requirements/REQ-CHECKOUT/qa/bugs/BUG-202/rd-resolve", {}, 400);
    const { reqs: seeded, ctx } = fixture();
    const id = seeded.listRequirements()[0]!.reqId;
    seeded.confirmClarifications(id);
    await seeded.executeKmpDevAndReview(id, ctx);
    const { issue } = await seeded.submitAndAutoFixUiIssue(id, ui, ctx);
    const { bug: b } = await seeded.submitAndAutoFixQaBug(id, bug, ctx);
    const a = await seeded.rejectAndRefixUiIssue(id, issue.issueId, "仍然溢出", failed);
    const q = await seeded.rejectAndRefixQaBug(id, b.bugId, "仍然复现", failed);
    expect(a.issue.status).toBe("escalated_l2");
    expect(a.issue.visualScore).toBeUndefined();
    expect(q.bug).toMatchObject({ status: "escalated_l2", reproTransition: "FAILED_TO_REPRO" });
    expect(seeded.buildWorkspaceOverview("rd").inbox.map(i => i.kind)).toContain("rd_ui_escalation");
  });

  it("tracks human handoff and requires new evidence instead of fabricating a merged diff", async () => {
    const api = await server();
    const path = "requirements/REQ-CHECKOUT/qa/bugs/BUG-201/";
    const first = await api(path + "reject", { feedback: "弱网失败" });
    expect(first.bug.iterations).toBe(2);
    const next = await api(path + "reject", { feedback: "依然复现" });
    expect(next.bug.status).toBe("escalated_l2");
    await api(path + "close", { candidateId: next.requirement.candidate.id }, 409);
    const rd = await api(path + "rd-resolve", { rdSummary: "检查并发竞态" });
    expect(rd.bug.humanAssisted).toBe(true);
    expect(rd.bug.status).toBe("ready_for_qa");
    expect(rd.bug.reproTransition).toBe("NONE");
    expect(rd.requirement.interventions).toHaveLength(1);
    expect(rd.distilledPitfallTitle).toBeUndefined();
    const ui2 = await api("requirements/REQ-CHECKOUT/ui-issues/UI-101/reject", { feedback: "行高再加 4dp" });
    expect(ui2.issue.comments.length).toBeGreaterThanOrEqual(4);
    expect(ui2.issue.status).toBe("ready_for_designer");
  });

  it("preserves both concurrent submissions and serializes candidate ancestry", async () => {
    const { reqs, reqId, ctx } = fixture();
    reqs.confirmClarifications(reqId);
    await reqs.executeKmpDevAndReview(reqId, ctx);
    for (let i = 0; i < 10; i++) {
      const [u, b] = await Promise.all([
        reqs.submitAndAutoFixUiIssue(reqId, ui, ctx), reqs.submitAndAutoFixQaBug(reqId, bug, ctx),
      ]);
      expect(b.requirement.candidate?.parentId).toBe(u.requirement.candidate?.id);
    }
    const record = reqs.getRequirement(reqId)!;
    expect(record.uiIssues).toHaveLength(10);
    expect(record.qaBugs).toHaveLength(10);
    expect(record.sequence).toBe(21);
    for (let i = 0; i < 35; i++) reqs.createRequirement(sale);
    expect(reqs.buildWorkspaceOverview("qa").inbox.filter(i => i.reqId === reqId)).toHaveLength(10);
  });

  it("rejects the result of a pending job if the PM changes the contract meanwhile", async () => {
    const { reqs, reqId, ctx } = fixture();
    reqs.confirmClarifications(reqId);
    const pending = reqs.executeKmpDevAndReview(reqId, ctx);
    await Promise.resolve();
    expect(reqs.getRequirement(reqId)?.execution).toBe("RUNNING");
    reqs.updateClarification(reqId, "CL-01", "结束后隐藏卡片");
    await expect(pending).rejects.toThrow(/作废/);
    expect(reqs.getRequirement(reqId)).toMatchObject({ revision: 2, execution: "NOT_RUN", codeReview: null });
  });
});
