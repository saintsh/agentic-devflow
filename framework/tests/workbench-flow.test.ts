import { describe, expect, it } from "vitest";
import { computeReleaseReadiness, RequirementLifecycleStore } from "@client-agent-os/durable-engine";
import { actionableItems, detectPlatforms, queueKey, queueRows, reviewMismatch } from "../apps/web-workbench/src/lib/actionQueue";
import { findMatches, workspaceIndex } from "../apps/web-workbench/src/lib/finder";
import { inboxPath, parseRoute, requirementsPath } from "../apps/web-workbench/src/lib/router";
import { gateState, progress } from "../apps/web-workbench/src/lib/progress";
import { deliveryTrend } from "../apps/web-workbench/src/lib/deliveryTrend";
import type { RequirementView } from "../apps/web-workbench/src/types";

function route(path: string) {
  const url = new URL(path, "http://localhost");
  return parseRoute(url.pathname, url.search);
}

function workspace() {
  const store = new RequirementLifecycleStore(":memory:");
  store.seedCollaborativeWorkspaceIfEmpty(["android", "ios"]);
  const get = (id: string) => {
    const req = store.getRequirement(id)!;
    return { ...req, readiness: computeReleaseReadiness(req) } as unknown as RequirementView;
  };
  const inbox = store.buildWorkspaceOverview("all").inbox;
  const pending = get(inbox.find(i => i.itemRefId === "CL-01")!.reqId);
  return { store, get, inbox, pending, checkout: get("REQ-CHECKOUT") };
}

describe("workbench action queue and delivery context", () => {
  it("splits only the authenticated assignee's questions and keeps the next ticket stable after confirmation", () => {
    const { store, get, pending } = workspace();
    try {
      const pm = () => actionableItems([get(pending.reqId)], store.buildWorkspaceOverview("pm").inbox);
      const before = pm();
      expect(before.map(i => i.itemRefId)).toEqual(["CL-01", "CL-02", "CL-04"]);
      expect(actionableItems([pending], [])).toEqual([]);
      expect(actionableItems([pending], store.buildWorkspaceOverview("designer").inbox).map(i => i.itemRefId)).toEqual(["CL-03"]);
      const key = queueKey(before[1]!, pending);
      store.updateClarification(pending.reqId, "CL-01", "以服务端核价为准");
      const next = pm();
      expect(next.map(i => i.itemRefId)).toEqual(["CL-02", "CL-04"]);
      expect(queueKey(next[0]!, get(pending.reqId))).toEqual(key);
    } finally { store.close(); }
  });

  it("keeps urgent filters separate from decision items and excludes requests outside the workspace", () => {
    const { store, inbox, checkout } = workspace();
    try {
      const items = actionableItems([checkout], inbox);
      const rows = (q: string, group: "urgent" | "decision") =>
        queueRows(items, [checkout], q, group).map(i => i.itemRefId);
      expect(rows("", "urgent")).toEqual(["BUG-202"]);
      expect(rows("bug-", "decision")).toEqual(["BUG-201"]);
      expect(rows("CL-", "decision")).toEqual([]);
      expect(route(inboxPath("rd", undefined, "支付", "urgent")).search).toMatchObject({ q: "支付", queue: "urgent" });
    } finally { store.close(); }
  });

  it("invalidates review links and ticket identities for a different revision, candidate or attempt", () => {
    const { store, inbox, checkout } = workspace();
    try {
      const ticket = inbox.find(i => i.itemRefId === "UI-101")!;
      const candidate = { ...checkout.candidate!, attemptId: "round-1" };
      const req = { ...checkout, candidate };
      const { search } = route("/requirements/REQ-CHECKOUT/walkthrough?revision=" + req.revision +
        "&candidate=" + candidate.id + "&attempt=round-1&item=UI-101");
      expect(reviewMismatch(req, search)).toBe(false);
      for (const changed of [
        { ...req, revision: req.revision + 1 },
        { ...req, candidate: { ...candidate, id: "next" } },
        { ...req, candidate: { ...candidate, attemptId: "round-2" } },
      ]) {
        expect(reviewMismatch(changed, search)).toBe(true);
        expect(queueKey(ticket, changed)).not.toBe(queueKey(ticket, req));
      }
    } finally { store.close(); }
  });

  it("routes an exact version match to its filtered list and preserves stage and text across layout changes", () => {
    const { store, checkout } = workspace();
    try {
      const version = "v2.8.7";
      checkout.plan = { version, owner: "test", epic: "", priority: "P1", due: "", dependsOn: [] };
      const items = workspaceIndex([], [checkout], [], "qa");
      const result = findMatches(items, version, "", [])[0]!;
      expect(result.group).toBe("版本");
      expect(result.target).toEqual({ kind: "page", path: requirementsPath("qa", { view: "list", filters: { version } }) });
      const filtered = route(requirementsPath("qa", { q: "结算", stage: "ui_walkthrough", filters: { version } }));
      expect(filtered.search).toMatchObject({ q: "结算", stage: "ui_walkthrough", version });
    } finally { store.close(); }
  });

  it("does not treat entering the integration stage as formal integration clearance", () => {
    const { store, checkout } = workspace();
    try {
      checkout.currentStage = "integration_ready";
      expect(gateState(checkout, "integration_ready").status).toBe("blocked");
      checkout.readiness.readyForIntegration = true;
      expect(gateState(checkout, "integration_ready").status).toBe("passed");
    } finally { store.close(); }
  });

  it("shows unresolved escalations outside the current stage and keeps integration separate from the five checks", () => {
    const { checkout, store } = workspace();
    try {
      const initial = progress(checkout);
      expect(initial.steps).toHaveLength(6);
      expect(initial.blocked?.stage).toBe("qa_test_bugfix");
      expect(initial.bugs).toBe(2);
      expect(initial.visual).toBe(1);
      checkout.readiness.gates.forEach(g => {g.passed = true;});
      expect(progress(checkout).label).toBe("5/6 阶段完成");
      checkout.readiness.readyForIntegration = true;
      expect(progress(checkout)).toMatchObject({passed:6,label:"可集成",risk:false});
    } finally { store.close(); }
  });

  it("counts autonomous deliveries by local creation week and excludes demo, legacy and inactive records", () => {
    const { checkout, store, pending } = workspace();
    try {
      const now = new Date(2026, 11, 30, 16);
      const current = { ...checkout, liveStarted:true, interventions:[], createdAt:new Date(2026,11,28).toISOString(),
        candidate:{...checkout.candidate!, simulated:false}, readiness:{...checkout.readiness,readyForIntegration:true},
        uiIssues:[], qaBugs:[] };
      const result = deliveryTrend([current,pending,
        {...current, candidate:{...current.candidate,legacy:true}},
        {...current, candidate:{...current.candidate,simulated:true}},
        {...current, liveStarted:false},
        {...current, interventions:[{type:"review",at:"",ref:""}]},
        {...current, createdAt:new Date(2026,11,27,23,59).toISOString(),
          qaBugs:[{...checkout.qaBugs[0]!, humanAssisted:true}]}], now);
      expect(result.at(-1)).toMatchObject({total:2,withoutRd:1,rate:50});
      expect(result.at(-2)).toMatchObject({total:1,withoutRd:0,rate:0});
      expect(result.at(-3)?.rate).toBeUndefined();
    } finally { store.close(); }
  });

  it("preselects explicitly mentioned platforms and leaves an unspecified scope for manual review", () => {
    expect(detectPlatforms("仅 HarmonyOS 收藏页")).toEqual(["harmonyos"]);
    expect(detectPlatforms("安卓和 iOS 账单")).toEqual(["android", "ios"]);
    expect(detectPlatforms("支持 iOS17")).toEqual(["ios"]);
    expect(detectPlatforms("三端登录")).toEqual(["android", "ios", "harmonyos"]);
    expect(detectPlatforms("收藏空态")).toEqual([]);
  });
});
