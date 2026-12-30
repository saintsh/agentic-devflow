import { createRequire } from "node:module";
import { describe, expect, it } from "vitest";
import { readLocalArchive } from "./sample-archive";
import { navigation } from "../apps/web-workbench/src/components/Navigation";
import { workspaceIndex, findMatches, productIndex } from "../apps/web-workbench/src/lib/finder";
import { draftKey } from "../apps/web-workbench/src/lib/inboxDrafts";
import { captureOutcome, engineMode, matchesEvent } from "../apps/web-workbench/src/lib/operations";
import type { ProductDesk } from "../apps/web-workbench/src/lib/product";
import { parseRoute, settingsPath } from "../apps/web-workbench/src/lib/router";
import { sectionFor, type Session } from "../apps/web-workbench/src/lib/workbench";
import type { RequirementView, RoleInboxItem } from "../apps/web-workbench/src/types";
import { DiagnosticsView } from "../apps/web-workbench/src/views/DiagnosticsView";

const web = createRequire(new URL("../apps/web-workbench/package.json", import.meta.url));
const { createElement } = web("react");
const { renderToStaticMarkup } = web("react-dom/server");

const local: Session = { team: false, projectReplays: 0 };
const req = {
  reqId: "REQ-CHECKOUT",
  title: "结算中心",
  revision: 2,
  candidate: { id: "candidate", attemptId: "attempt1" },
  platforms: ["ios"],
  uiIssues: [],
  clarifications: [],
  qaBugs: [{ bugId: "BUG-202", iterations: 1, title: "支付金额", severity: "P0", platform: "ios" }],
  cockpit: { tasks: [{ jobId: "job-1", label: "构建", revision: 2, status: "queued" }] },
} as unknown as RequirementView;
const item: RoleInboxItem = {
  kind: "rd_l2_escalation",
  targetRole: "rd",
  title: "支付金额",
  reqTitle: req.title,
  reqId: req.reqId,
  itemRefId: "BUG-202",
  priority: "high",
  id: "rd-BUG-202",
  badge: "接管",
  subtitle: "核对支付逻辑",
  createdAt: "2026-06-24",
};

describe("scoped quick find", () => {
  it("prioritizes the actionable ticket, normalizes full-width input and matches across fields", () => {
    const index = workspaceIndex(navigation("all", local), [req], [item]);
    const matches = findMatches(index, "　ＢＵＧ－２０２  ioS  结算 P0 ", "", []);
    expect(matches.map((m) => m.target)).toEqual([{ kind: "inbox", id: item.id }]);
    expect(findMatches(index, "bug-202", "", [])).toHaveLength(1);
    expect(findMatches(index, "job-1", "执行", [])[0]?.target).toEqual({
      kind: "detail",
      reqId: req.reqId,
      tab: "overview",
      focus: "job-1",
    });
    expect(findMatches(index, "REQ-CHECKOUT", "", [])[0]?.group).toBe("需求");
    expect(findMatches(index, "支付金额", "页面", [])).toEqual([]);
    expect(findMatches(index, "", "", ["page/tasks"])[0]?.id).toBe("page/tasks");
  });

  it("preserves access to the execution log when a native development to-do uses the same job ID", () => {
    const task: RoleInboxItem = { ...item, kind: "dev_needed", id: "rd-job-1", itemRefId: "job-1" };
    const index = workspaceIndex(navigation("rd", local), [req], [task]);
    expect(findMatches(index, "job-1", "", []).map((hit) => hit.target)).toEqual([
      { kind: "inbox", id: task.id },
      { kind: "detail", reqId: req.reqId, tab: "overview", focus: "job-1" },
    ]);
  });

  it("never restores unauthorized routes or turns a visible bug into someone else's pending task", () => {
    const team = {
      ...local,
      team: true,
      member: { id: "q", role: "qa" },
      releases: true,
      modelRouting: true,
      governanceModule: "x",
    };
    const visible = workspaceIndex(navigation("qa", team), [req], [{ ...item, reqId: "hidden" }]);
    const recent = [
      "page/diagnostics",
      "page/settings",
      "page/governance",
      "page/routing",
      "page/release",
      "inbox/" + item.id,
    ];
    expect(findMatches(visible, "", "", recent).some((h) => recent.includes(h.id))).toBe(false);
    expect(findMatches(visible, "BUG-202", "", []).map((h) => h.target)).toEqual([
      { kind: "detail", reqId: req.reqId, tab: "qa", focus: "BUG-202" },
    ]);
    expect(findMatches(visible, "", "待办", [])).toEqual([]);
  });

  it("keeps the original settings entry and resolves diagnostic links in the local workspace", () => {
    const index = workspaceIndex(navigation("designer", local), [], []);
    for (const [tab, section] of [
      ["engine", "settings"],
      ["diagnostics", "diagnostics"],
    ] as const) {
      const path = settingsPath("designer", tab);
      const url = new URL(path, "http://localhost");
      expect(sectionFor(parseRoute(url.pathname, url.search).route, "")).toBe(section);
      expect(index.find((m) => m.id === "page/" + section)?.target).toEqual({ kind: "page", path });
    }
  });

  it("binds original receipts, release membership and replays separately, excluding the local archive for a team", () => {
    const archive = readLocalArchive();
    const rows = archive.rows.map((r) => ({ ...r, title: r.id, start: "2026-09-10", turns: 1, codingCalls: 1 }));
    const desk: ProductDesk = { ...archive, rows, verdict: null };
    const index = productIndex(desk, archive);
    const member = archive.members[0]!;
    const original = rows.find((row) => row.receipt)!;
    expect(findMatches(index, original.receipt!, "需求", [])[0]?.target).toEqual({
      page: "batch",
      ticket: original.id,
    });
    expect(findMatches(index, member.receipt, "封版", [])[0]?.target).toEqual({
      page: "release",
      ticket: member.ticket,
    });
    expect(findMatches(index, archive.replay.receipt, "复验", [])[0]?.target).toEqual({
      page: "insights",
      ticket: archive.replay.ticket,
    });
    const team = productIndex(
      {
        ...desk,
        rows: [],
        team: { mode: "enterprise", module: "a", actor: "m", role: "qa", items: [], canRelease: false },
      },
      archive,
    );
    expect(team.every((hit) => hit.group === "页面")).toBe(true);
    expect(findMatches(team, archive.gate.releaseId, "", ["release"])).toEqual([]);
  });
});

describe("session draft identity", () => {
  it("keeps notes across ordinary refreshes but invalidates at a change of owner, version, candidate, attempt or issue round", () => {
    const key = draftKey(item, req);
    expect(draftKey({ ...item }, { ...req, detail: "progress" })).toBe(key);
    const candidate = req.candidate!;
    for (const change of [
      { revision: 3 },
      { candidate: { ...candidate, id: "new" } },
      { candidate: { ...candidate, attemptId: "second" } },
      { qaBugs: [{ ...req.qaBugs[0]!, iterations: 2 }] },
    ])
      expect(draftKey(item, { ...req, ...change })).not.toBe(key);
    expect(draftKey({ ...item, targetRole: "qa" }, req)).not.toBe(key);
    expect(draftKey({ ...item, itemRefId: "BUG-999" }, req)).not.toBe(key);
  });
});

describe("environment and activity feedback", () => {
  it("renders each probe independently without reporting a 0 score or 0 devices before inspection", () => {
    const render = (props: object) => renderToStaticMarkup(createElement(DiagnosticsView, props));
    const idle = { state: { status: "idle" } };
    const html = render({ kmp: idle, doctor: idle, devices: idle });
    expect(html.match(/尚未检查/g)).toHaveLength(3);
    expect(html).not.toMatch(/0 ?\/ ?100|0 台|确认安装并截图/);
    const next = render({
      kmp: { state: { status: "failed", error: "检查请求失败" } },
      doctor: {
        state: {
          status: "done",
          at: 1,
          result: {
            cliDrivers: [{ driverId: "codex-cli", installed: true, ready: false, note: "需重新登录" }],
            toolchains: [],
          },
        },
      },
      devices: { state: { status: "loading" } },
    });
    expect(next).toContain("重试 KMP 架构契约");
    expect(next).toContain("需重新登录");
    expect(next).toContain("正在读取");
  });

  it.each([
    ["ios", "No booted iOS simulator found"],
    ["android", "no running Android device/AVD attached"],
  ] as const)("rejects skipped %s runs even when a previous screenshot is returned", (platform, outputTail) => {
    const screenshotUrl = "/api/devices/screenshot/" + platform + ".png?t=123";
    const data = { platform, ok: true, screenshotUrl };
    expect(captureOutcome(platform, true, { ...data, outputTail }).message).toContain("跳过");
    expect(captureOutcome(platform, true, { ...data, outputTail }).image).toBeUndefined();
    expect(captureOutcome(platform, false, data).tone).toBe("warn");
    expect(captureOutcome(platform, true, { ...data, error: "失败" }).image).toBeUndefined();
    expect(captureOutcome(platform, true, { ...data, ok: false }).image).toBeUndefined();
    expect(
      captureOutcome(platform, true, { ...data, screenshotUrl: "/api/devices/screenshot/other.png" }).image,
    ).toBeUndefined();
    expect(captureOutcome(platform, true, data).image).toBe(screenshotUrl);
  });

  it("does not present an enabled validation flag as evidence and combines event text with a type filter", () => {
    expect(engineMode("mock-triad", true).label).not.toMatch(/实测|通过/);
    expect(engineMode("triad", false).hint).toContain("要求开启 JVM");
    const event = {
      timestamp: "2026-02-22T02:02:02Z",
      driver: "codex-cli",
      stepId: "BUILD",
      runId: "r-24",
      summary: "初次执行",
      type: "tool_result",
    };
    for (const word of ["R-24", "codex", "build", "初次", "结果"])
      expect(matchesEvent(event, word, "tool_result")).toBe(true);
    expect(matchesEvent(event, "build", "error")).toBe(false);
  });
});
