import { createContext, useContext, useEffect, useMemo, useState } from "react";
import type { RequirementView, RoleInboxItem } from "../types";

type Question = RequirementView["clarifications"][number];
type Owner = RoleInboxItem["targetRole"];

// Drafts live only inside one authenticated Workbench. A new revision, candidate,
// attempt or review round must never inherit an earlier decision.
function scope(req: RequirementView) {
  return JSON.stringify([req.reqId, req.revision, req.candidate?.id, req.candidate?.attemptId,
    req.candidate?.manifestHash, req.native?.scope]) + "/";
}

export function answerKey(req: RequirementView, question: Question,
  role: Owner = question.category === "figma_token" ? "designer" : "pm") {
  return scope(req) + JSON.stringify(["answer", role, question.id, question.status,
    question.answer, question.question, question.aiRecommendation]);
}

export function reviewKey(req: RequirementView, id: string, role: Owner) {
  const issue = req.qaBugs.find(b => b.bugId === id) ?? req.uiIssues.find(i => i.issueId === id);
  return scope(req) + JSON.stringify(["review", role, id, issue?.status, issue?.iterations, issue?.linkedRunId]);
}

export function draftKey(item: RoleInboxItem, req: RequirementView) {
  const question = item.kind === "clarification_needed" && req.clarifications.find(q => q.id === item.itemRefId);
  return question ? answerKey(req, question, item.targetRole) : reviewKey(req, item.itemRefId, item.targetRole);
}

export function clarificationPlan(req: RequirementView, notes: ReadonlyMap<string, string>) {
  const pending = req.clarifications.filter(c => c.status === "pending");
  const edited = pending.filter(c => notes.has(answerKey(req, c)));
  const excluded = req.clarifications.filter(c => c.status === "confirmed" && notes.has(answerKey(req, c)));
  const answers = Object.fromEntries(edited.map(c => [c.id, notes.get(answerKey(req, c))!.trim()]));
  const invalid = pending.some(c => !(answers[c.id] ?? c.answer ?? c.aiRecommendation).trim());
  return { pending, edited, excluded, answers, invalid };
}

export function launchKey(req: RequirementView, driverMode: string) {
  return JSON.stringify([req.reqId, req.revision, driverMode]);
}

export function useInboxDrafts(requirements: RequirementView[]) {
  const [notes, setNotes] = useState(new Map<string, string>());
  // Remember explicit choices across tab changes. A preference is not unsaved text.
  const [launchChoices, setLaunchChoices] = useState(new Map<string, boolean>());
  const keys = useMemo(() => {
    const valid = new Set<string>(["create"]);
    for (const req of requirements) {
      for (const c of req.clarifications) valid.add(answerKey(req, c));
      for (const b of req.qaBugs) valid.add(reviewKey(req, b.bugId, b.status === "escalated_l2" ? "rd" : "qa"));
      for (const i of req.uiIssues) valid.add(reviewKey(req, i.issueId, i.status === "escalated_l2" ? "rd" : "designer"));
      for (const form of forms) valid.add(scope(req) + form);
    }
    return valid;
  }, [requirements]);
  useEffect(() => {
    setNotes(prev => {
      const retained = new Map([...prev].filter(([id]) => keys.has(id)));
      return retained.size === prev.size ? prev : retained;
    });
  }, [keys]);
  useEffect(() => {
    if (!notes.size) return;
    const warn = (event: BeforeUnloadEvent) => { event.preventDefault(); event.returnValue = true; };
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [notes.size]);
  return {
    notes,
    launchChoices,
    rememberLaunch(key: string, enabled: boolean) {
      setLaunchChoices(prev => new Map(prev).set(key, enabled));
    },
    has(req: RequirementView) {
      return [...notes.keys()].some(key => key.startsWith(scope(req)) && keys.has(key));
    },
    write(key: string, note?: string) {
      setNotes(prev => {
        if (!keys.has(key) || prev.get(key) === note) return prev;
        const next = new Map(prev);
        if (note === undefined) next.delete(key);
        else next.set(key, note);
        return next;
      });
    },
  };
}

export const DraftContext = createContext<ReturnType<typeof useInboxDrafts> | null>(null);

export function useDrafts() {
  const drafts = useContext(DraftContext);
  if (!drafts) throw Error("Missing workbench draft provider");
  return drafts;
}

export function useReviewNote(req: RequirementView | undefined, id: string | undefined, role: Owner) {
  const drafts = useDrafts();
  const key = req && id ? reviewKey(req, id, role) : "";
  return [drafts.notes.get(key) ?? "", (value: string) => drafts.write(key, value || undefined)] as const;
}

const forms = ["bug-report", "pin", "native-design", "native-qa", "native-review", "revision", "plan", "create"] as const;
export function useFormDraft<T>(req: RequirementView | undefined, form: typeof forms[number], initial: T) {
  const drafts = useDrafts();
  const key = form === "create" ? "create" : req ? scope(req) + form : "";
  const value = drafts.notes.get(key);
  const data: T = value ? JSON.parse(value) : initial;
  const update = (next: T | undefined) => {
    const serialized = JSON.stringify(next);
    drafts.write(key, serialized === JSON.stringify(initial) ? undefined : serialized);
  };
  return [data, update, !!value] as const;
}
