import type { RequirementView, RoleInboxItem } from "../types";
import { draftKey } from "./inboxDrafts";
import { priority, visibleInbox } from "./workbench";

export type QueueGroup = "urgent" | "decision" | "running";

// The API groups unanswered questions by assignee. Only split tickets the session received.
export function actionableItems(requirements: RequirementView[], inbox: RoleInboxItem[]) {
  const byId = new Map(requirements.map(r => [r.reqId, r]));
  return inbox.flatMap(item => {
    const req = byId.get(item.reqId);
    if (!req) return [];
    if (item.kind !== "clarification_needed") return [item];
    const questions = req.clarifications.filter(q => q.status === "pending" &&
      (q.category === "figma_token" ? "designer" : "pm") === item.targetRole);
    if (!questions.some(q => q.id === item.itemRefId)) return [];
    return questions.map(q => ({
      ...item, id: q.id === item.itemRefId ? item.id : [req.reqId, item.kind, q.id].join("-"),
      title: q.question, subtitle: q.answer ?? q.aiRecommendation, itemRefId: q.id,
    }));
  });
}

export function queueGroup(item: RoleInboxItem, req: RequirementView) {
  return priority(item, req) <= 1 || req.plan?.priority === "P0" ? "urgent" : "decision";
}

export function queueRows(items: RoleInboxItem[], requirements: RequirementView[], search: string, group?: QueueGroup) {
  const byId = new Map(requirements.map(r => [r.reqId, r]));
  const rows = visibleInbox(items, byId, search).filter(i => byId.has(i.reqId));
  const category = (i: RoleInboxItem) => queueGroup(i, byId.get(i.reqId)!);
  return rows.filter(i => !group || group === category(i))
    .sort((a,b) => Number(category(b) === "urgent") - Number(category(a) === "urgent"));
}

// Replacing a review round must never silently retarget an in-progress queue.
export function queueKey(item: RoleInboxItem, req: RequirementView) {
  return JSON.stringify([item.id, item.itemRefId, draftKey(item, req)]);
}

export function reviewMismatch(req: RequirementView, search: { revision?: string; candidate?: string; attempt?: string }) {
  return !!((search.revision && search.revision !== String(req.revision)) ||
    (search.candidate && search.candidate !== req.candidate?.id) ||
    (search.attempt && search.attempt !== req.candidate?.attemptId));
}

export function detectPlatforms(text: string) {
  if (/三端|全平台/.test(text)) return ["android", "ios", "harmonyos"];
  const platforms: string[] = [];
  if (/Android|安卓/i.test(text)) platforms.push("android");
  if (/\biOS(?![a-z])|苹果|iPhone/i.test(text)) platforms.push("ios");
  if (/HarmonyOS|鸿蒙/i.test(text)) platforms.push("harmonyos");
  return platforms;
}
