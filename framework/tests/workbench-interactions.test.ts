import { describe, expect, it } from "vitest";
import { computeReleaseReadiness, RequirementLifecycleStore } from "@client-agent-os/durable-engine";
import { answerKey, clarificationPlan, draftKey, launchKey, reviewKey } from "../apps/web-workbench/src/lib/inboxDrafts";
import { gateState } from "../apps/web-workbench/src/components/Navigation";
import { nextInboxItem, progressLabel, visibleInbox, workSummary } from "../apps/web-workbench/src/lib/workbench";
import { parseRoute, requirementPath } from "../apps/web-workbench/src/lib/router";
import type { RequirementView } from "../apps/web-workbench/src/types";

function session() {
  const db = new RequirementLifecycleStore(":memory:");
  db.seedCollaborativeWorkspaceIfEmpty(["android", "ios"]);
  const items = db.buildWorkspaceOverview("all").inbox;
  const item = items.find(i => i.itemRefId === "CL-01")!;
  const get = (id: string) => {
    const record = db.getRequirement(id)!;
    return { ...record, readiness: computeReleaseReadiness(record) } as unknown as RequirementView;
  };
  const member = get(item.reqId);
  const checkout = get("REQ-CHECKOUT");
  return { db, items, item, member, checkout, get };
}

describe("v1 review handoff", () => {
  it("submits edited pending answers from the inbox and leaves revisions of confirmed answers untouched", () => {
    const { db, member, item, get } = session();
    try {
      db.updateClarification(member.reqId, "CL-03", "原有口径");
      const req = get(member.reqId);
      const locked = req.clarifications.find(c => c.id === "CL-03")!;
      const notes = new Map([[draftKey(item, req), "  自定义口径  "], [answerKey(req, locked), "尚未提交的修订"]]);
      const plan = clarificationPlan(req, notes);
      expect(plan.answers).toEqual({ "CL-01": "自定义口径" });
      expect(plan.edited).toHaveLength(1);
      expect(plan.pending).toHaveLength(3);
      expect(plan.excluded).toEqual([locked]);
      notes.set(draftKey(item, req), " ");
      expect(clarificationPlan(req, notes).invalid).toBe(true);
      db.confirmClarifications(req.reqId, plan.answers);
      const result = get(member.reqId);
      expect(result.clarifications.find(c => c.id === "CL-03")?.answer).toBe("原有口径");
      expect(result.clarifications.find(c => c.id === "CL-01")?.answer).toBe("自定义口径");
      expect(draftKey(item, result)).not.toBe(draftKey(item, req));
      expect(clarificationPlan(result, notes).excluded).toHaveLength(1);
    } finally { db.close(); }
  });

  it("shares issue drafts only for the current reviewer and review round", () => {
    const { db, checkout, items } = session();
    try {
      for (const id of ["BUG-202", "BUG-201", "UI-101"]) {
        const item = items.find(i => i.itemRefId === id)!;
        expect(draftKey(item, checkout)).toBe(reviewKey(checkout, id, item.targetRole));
      }
      const key = reviewKey(checkout, "BUG-202", "rd");
      expect(key).not.toBe(reviewKey(checkout, "BUG-201", "rd"));
      expect(key).not.toBe(reviewKey(checkout, "BUG-202", "qa"));
      expect(key).not.toBe(reviewKey({ ...checkout, revision: checkout.revision + 1 }, "BUG-202", "rd"));
      expect(key).not.toBe(reviewKey({ ...checkout, qaBugs: checkout.qaBugs.map(b => ({ ...b, iterations: 2 })) }, "BUG-202", "rd"));
    } finally { db.close(); }
  });

  it("continues the same person's queue after the grouped question changes ID", () => {
    const { db, item, member } = session();
    try {
      db.updateClarification(member.reqId, "CL-01", "已答复");
      const queue = db.buildWorkspaceOverview("all").inbox;
      expect(nextInboxItem(queue, item, 3)?.itemRefId).toBe("CL-02");
      expect(nextInboxItem([item], item, 0)).toBeUndefined();
    } finally { db.close(); }
  });

  it("keeps an explicit launch choice isolated by requirement, revision and execution mode", () => {
    const { db, checkout, member } = session();
    try {
      const choices = new Map([[launchKey(member, "mock-triad"), false]]);
      expect(choices.get(launchKey({ ...member }, "mock-triad"))).toBe(false);
      expect(choices.has(launchKey(checkout, "mock-triad"))).toBe(false);
      expect(choices.has(launchKey({ ...member, revision: member.revision + 1 }, "mock-triad"))).toBe(false);
      expect(choices.has(launchKey(member, "triad"))).toBe(false);
    } finally { db.close(); }
  });

  it("continues within the visible filter after a batch retires the original inbox ticket", () => {
    const { db, item, items, checkout, member, get } = session();
    try {
      const byId = new Map([checkout, member].map(r => [r.reqId, r]));
      const question = member.clarifications.find(c => c.id === item.itemRefId)!;
      expect(visibleInbox(items, byId, question.question)).toEqual([item]);
      db.confirmClarifications(member.reqId, {});
      byId.set(member.reqId, get(member.reqId));
      const queue = db.buildWorkspaceOverview("all").inbox;
      expect(nextInboxItem(visibleInbox(queue, byId, question.question), item, 0)).toBeUndefined();
      expect(nextInboxItem(visibleInbox(queue, byId, member.reqId), item, 0)?.kind).toBe("dev_needed");
    } finally { db.close(); }
  });

  it("distinguishes the five checks from the integration outcome and respects role filters", () => {
    const { db, checkout, items } = session();
    try {
      expect(workSummary(checkout, items).first?.itemRefId).toBe("BUG-202");
      expect(workSummary(checkout, []).queue).toEqual([]);
      expect(progressLabel(checkout)).toBe("2/5 项检查通过");
      expect(gateState(checkout, "integration_ready").status).toBe("pending");
      checkout.readiness.readyForIntegration = true;
      expect(gateState(checkout, "integration_ready").status).toBe("passed");
      expect(progressLabel(checkout)).toBe("可集成");
      const url = new URL(requirementPath("qa", checkout.reqId, "design", "contract"), "http://localhost");
      expect(parseRoute(url.pathname, url.search).route).toMatchObject({tab:"design",focus:"contract"});
    } finally { db.close(); }
  });
});
