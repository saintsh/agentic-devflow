import { describe, expect, it } from "vitest";
import { RequirementLifecycleStore } from "@client-agent-os/durable-engine";
import { inboxPath, parseRoute, requirementPath, requirementsPath } from "../apps/web-workbench/src/lib/router";
import {
  availableSections, canAcceptVisual, canCloseBug, destination, effectiveRole, matchesCanvas,
  priority, sectionFor, sessionMatches, type Session,
} from "../apps/web-workbench/src/lib/workbench";
import type { RequirementView } from "../apps/web-workbench/src/types";

function parse(path: string) {
  const u = new URL(path, "http://localhost");
  return parseRoute(u.pathname, u.search);
}

function seeded() {
  const store = new RequirementLifecycleStore(":memory:");
  try {
    store.seedCollaborativeWorkspaceIfEmpty(["android", "ios"]);
    const overview = store.buildWorkspaceOverview("all");
    const req = store.getRequirement("REQ-CHECKOUT")! as unknown as RequirementView;
    return { req, inbox: overview.inbox };
  } finally {
    store.close();
  }
}

describe("collaborative workbench navigation", () => {
  it("round-trips the selected task, search, role, and all board filters", () => {
    const link = parse(inboxPath("designer", "reqA-ui_verify_ready-UI-101", "字号 & 颜色"));
    expect(link.route).toEqual({ name: "inbox", item: "reqA-ui_verify_ready-UI-101" });
    expect(link.search.q).toBe("字号 & 颜色");
    expect(link.role).toBe("designer");
    const filters = { epic: "入口 / 搜索", owner: "team A", platform: "ios", version: "2.1", risk: true, dependency: true };
    const board = parse(requirementsPath("rd", { view: "list", filters }));
    expect(board.route).toEqual({ name: "requirements", view: "list", filters });
    expect(board.role).toBe("rd");
    expect(parse(requirementsPath("all")).route).toMatchObject({ view: "board", filters: { risk: false, dependency: false } });
  });

  it("routes the actual seeded queue without confusing first reviews with individual tickets", () => {
    const { req, inbox } = seeded();
    const sorted = inbox.sort((a, b) => priority(a, req) - priority(b, req));
    expect(sorted[0]?.itemRefId).toBe("BUG-202");
    for (const [id, tab] of [["CL-03", "prd"], ["UI-101", "walkthrough"], ["BUG-201", "qa"], ["BUG-202", "qa"]]) {
      const item = inbox.find(i => i.itemRefId === id)!;
      const dest = destination(item);
      expect(dest).toEqual({ tab, focus: id });
      expect(parse(requirementPath(item.targetRole, item.reqId, dest.tab, dest.focus)).route)
        .toEqual({ name: "requirement", reqId: item.reqId, tab, focus: id });
    }
    expect(destination({ kind: "visual_review", itemRefId: "rc1" })).toEqual({ tab: "walkthrough" });
    expect(destination({ kind: "qa_review", itemRefId: "rc1" })).toEqual({ tab: "qa" });
  });

  it("preserves legacy module links and never turns malformed focus into the first issue", () => {
    const root = parse("/").route;
    expect(sectionFor(root, "#project-replays/abc")).toBe("replays");
    expect(sectionFor(root, "#engineering-knowledge")).toBe("knowledge");
    expect(sectionFor(parse("/insights/cycle").route, "")).toBe("cycle");
    expect(sectionFor(parse("/settings/governance").route, "")).toBe("governance");
    expect(parse("/requirements/%FF/qa").route.name).toBe("not-found");
    expect(parse("/requirements/req-Ab/qa?role=nope&item=BUG-missing").route).toMatchObject({ reqId: "req-Ab", focus: "BUG-missing" });
    expect(parse("/inbox?item=" + "z".repeat(400)).route.name).toBe("not-found");
  });

  it("keeps authenticated roles independent of local filters and gates even bookmarked views", () => {
    const session: Session = { team: true, member: { id: "review", role: "qa" }, space: "pilot", projectReplays: 1,
      releases: true, modelRouting: true, governanceModule: "x", qualityReplay: true };
    expect(sessionMatches(session, session)).toBe(true);
    expect(sessionMatches(session, {})).toBe(false);
    expect(sessionMatches({ ...session, team: false }, session)).toBe(false);
    expect(sessionMatches(session, { ...session, space: "other" })).toBe(false);
    expect(effectiveRole(session.member, "rd")).toBe("qa");
    expect(effectiveRole({ id: "reader", role: "viewer" }, "pm")).toBe("all");
    expect(availableSections(session)).toEqual(["inbox", "board", "tasks", "walkthrough", "qa", "builds", "replays"]);
    expect(availableSections({ team: false, projectReplays: 0 })).not.toContain("replays");
    expect(availableSections({ ...session, team: false, member: undefined })).toEqual(
      expect.arrayContaining(["release", "roi", "routing", "governance", "quality"]));
  });
});

describe("workbench evidence and sign-off", () => {
  it("requires the platform, theme, scale and signed slot to match", () => {
    const { req } = seeded();
    const issue = { ...req.uiIssues[0]!, slotId: "checkout" };
    const canvas = { platform: "ios", theme: "light", fontScale: 1.3, slotId: "checkout" };
    expect(matchesCanvas(issue, canvas, true)).toBe(true);
    for (const change of [{ platform: "android" }, { theme: "dark" }, { fontScale: 1 }, { slotId: "other" }]) {
      expect(matchesCanvas(issue, { ...canvas, ...change }, true)).toBe(false);
    }
    expect(canAcceptVisual(req, issue)).toBe(true);
    req.candidate!.legacy = true;
    expect(canAcceptVisual(req, issue)).toBe(false);
  });

  it("keeps signed acceptance on a verified matching slot and a current successful retest", () => {
    const { req } = seeded();
    const issue = { ...req.uiIssues[0]!, slotId: "checkout" };
    const bug = req.qaBugs.find(b => b.bugId === "BUG-201")!;
    const rc = req.candidate!;
    rc.simulated = false;
    rc.origin = "signed-ci";
    rc.attemptId = "attempt-2";
    req.readiness = { ...req.readiness, codeVerified: true };
    const slot = { slotId: "checkout", theme: "light", fontScale: 1.3, screen: "checkout", stateVariant: "ready",
      locale: "zh", deviceProfile: "phone", actualSha256: "actual", referenceSha256: "expected", status: "passed", reason: "" };
    rc.checks = [{ platform: "ios", status: "PASSED", detail: "", qaReady: true, visualPassed: true, visuals: [slot] },
      { platform: "android", status: "PASSED", detail: "" }];
    expect(canAcceptVisual(req, issue)).toBe(true);
    slot.status = "failed";
    expect(canAcceptVisual(req, issue)).toBe(false);
    bug.reproduction = { testPatchSha256: "test", methods: [] };
    bug.retest = { passed: true, missing: [], attemptId: "attempt-1" };
    expect(canCloseBug(req, bug)).toBe(false);
    bug.retest.attemptId = "attempt-2";
    expect(canCloseBug(req, bug)).toBe(true);
    slot.status = "passed";
    rc.origin = "diagnostic";
    expect(canCloseBug(req, bug)).toBe(false);
    expect(canAcceptVisual(req, issue)).toBe(false);
  });
});
