import type { IconName } from "../components/Icon";
import type { navigation } from "../components/Navigation";
import type { RequirementView, RoleInboxItem } from "../types";
import { platformName, priority, roleNames } from "./workbench";
import { requirementsPath, type RequirementTab, type Role } from "./router";
import { taskLabels } from "./tasks";

export interface FindItem<T> {
  id: string;
  group: string;
  icon: IconName;
  title: string;
  detail: string;
  tags?: string;
  target: T;
  suggested?: boolean;
}

export type WorkspaceTarget =
  | { kind: "page"; path: string }
  | { kind: "inbox"; id: string }
  | { kind: "detail"; reqId: string; tab: RequirementTab; focus?: string };

export function workspaceIndex(
  groups: ReturnType<typeof navigation>,
  requirements: RequirementView[],
  inbox: RoleInboxItem[],
  role: Role = "all",
): FindItem<WorkspaceTarget>[] {
  const byId = new Map(requirements.map((req) => [req.reqId, req]));
  const items: FindItem<WorkspaceTarget>[] = [];
  const covered = new Set<string>();
  const queue = inbox
    .filter((i) => byId.has(i.reqId))
    .sort(
      (a, b) =>
        priority(a, byId.get(a.reqId)) - priority(b, byId.get(b.reqId)) || a.createdAt.localeCompare(b.createdAt),
    );
  for (const item of queue) {
    const req = byId.get(item.reqId)!;
    const bug = req.qaBugs.find((b) => b.bugId === item.itemRefId);
    const ui = req.uiIssues.find((u) => u.issueId === item.itemRefId);
    const question = req.clarifications.find((c) => c.id === item.itemRefId);
    const target = bug?.platform ?? ui?.platform;
    const info = [
      item.itemRefId,
      bug?.severity,
      target && platformName(target),
      roleNames[item.targetRole],
      item.reqTitle,
    ];
    items.push({
      id: "inbox/" + item.id,
      group: "待办",
      icon: bug ? "bug" : ui ? "eye" : question ? "message" : "inbox",
      title: question?.question || item.title,
      detail: info.filter(Boolean).join(" · "),
      tags: [item.reqId, item.badge, item.title, target].join(" "),
      target: { kind: "inbox", id: item.id },
      suggested: items.length < 3,
    });
    // A development to-do may share its ID with a job. Its action and execution log are different targets.
    if (bug || ui || question) covered.add(JSON.stringify([item.reqId, item.itemRefId]));
  }
  // Navigation has already applied the session's capabilities, including bookmarked routes.
  for (const group of groups) {
    for (const entry of group.entries) {
      items.push({
        id: "page/" + entry.section,
        group: "页面",
        icon: group.icon,
        title: entry.label,
        detail: group.title + " · 工作台",
        tags: entry.path.split("?")[0],
        target: { kind: "page", path: entry.path },
        suggested: ["tasks", "board", "admission", "diagnostics"].includes(entry.section),
      });
    }
  }
  for (const req of requirements) {
    const { reqId } = req;
    items.push({
      id: "req/" + reqId,
      group: "需求",
      icon: "board",
      title: req.title,
      detail: [reqId, "修订 " + req.revision, req.plan?.version, req.plan?.owner].filter(Boolean).join(" · "),
      tags: [req.targetModule, req.plan?.epic, req.candidate?.id, ...req.platforms.map(platformName)].join(" "),
      target: { kind: "detail", reqId, tab: "overview" },
    });
    const addDetail = (ref: string, title: string, tab: RequirementTab, icon: IconName, extra: string) => {
      if (tab !== "overview" && covered.has(JSON.stringify([reqId, ref]))) return;
      items.push({
        id: JSON.stringify([reqId, tab, ref]),
        group: tab === "overview" ? "执行" : "事项",
        icon,
        title,
        detail: [ref, extra, req.title].join(" · "),
        tags: reqId,
        target: { kind: "detail", reqId, tab, focus: ref },
      });
    };
    for (const bug of req.qaBugs)
      addDetail(bug.bugId, bug.title, "qa", "bug", platformName(bug.platform) + " · " + bug.severity);
    for (const issue of req.uiIssues)
      addDetail(issue.issueId, issue.note, "walkthrough", "eye", platformName(issue.platform) + " · 走查");
    for (const c of req.clarifications) addDetail(c.id, c.question, "prd", "message", "澄清");
    for (const task of req.cockpit?.tasks ?? [])
      addDetail(
        task.jobId,
        task.label,
        "overview",
        "activity",
        "修订 " + task.revision + " · " + taskLabels[task.status],
      );
  }
  const versions = new Set(requirements.flatMap(r => r.plan?.version ? [r.plan.version] : []));
  for (const version of versions) items.push({
    id: "version/" + version, group: "版本", icon: "rocket", title: version,
    detail: "此版本的需求 · " + requirements.filter(r => r.plan?.version === version).length + " 项",
    target: { kind: "page", path: requirementsPath(role, { view: "list", filters: { version } }) },
  });
  return items;
}

const normalize = (text: string) => text.normalize("NFKC").toLowerCase().trim();

export function findMatches<T>(items: FindItem<T>[], query: string, group: string, recent: string[]) {
  const q = normalize(query);
  const words = q.split(/\s+/);
  const scored = [];
  for (const item of items) {
    if (group && item.group !== group) continue;
    const title = normalize(item.title);
    const detail = normalize(item.detail);
    const haystack = title + " " + detail + " " + normalize(item.group + " " + (item.tags ?? ""));
    if (!words.every((word) => haystack.includes(word))) continue;
    const previous = recent.indexOf(item.id);
    const rank = !q
      ? previous >= 0
        ? previous
        : item.suggested
          ? 10
          : 20
      : title === q
        ? 0
        : detail.split(" · ").includes(q)
          ? 1
          : title.startsWith(q)
            ? 2
            : title.includes(q)
              ? 3
              : detail.includes(q)
                ? 4
                : 5;
    scored.push({ item, rank });
  }
  return scored.sort((a, b) => a.rank - b.rank).map((hit) => hit.item);
}
