import type { RequirementView } from "../types";

// Same inclusion criteria as workspaceOverview. Bucket by local Monday, including across DST changes.
export function deliveryTrend(requirements: RequirementView[], now = new Date()) {
  const monday = new Date(now.getFullYear(), now.getMonth(), now.getDate() - (now.getDay() + 6) % 7);
  const weeks = Array.from({ length:10 }, (_,i) => {
    const start = new Date(monday);
    start.setDate(start.getDate() - 7 * (9-i));
    return { start, total:0, withoutRd:0 };
  });
  for (const req of requirements) {
    if (!req.liveStarted || req.candidate?.legacy || req.candidate?.simulated || !req.createdAt) continue;
    const created = Date.parse(req.createdAt);
    if (!Number.isFinite(created) || created > now.getTime()) continue;
    const week = weeks.find((w,i) => created >= w.start.getTime() && created < (weeks[i+1]?.start.getTime() ?? Infinity));
    if (!week) continue;
    week.total++;
    if (req.readiness.readyForIntegration && req.interventions?.length === 0 &&
        !req.uiIssues.some(i => i.humanAssisted) && !req.qaBugs.some(b => b.humanAssisted)) week.withoutRd++;
  }
  return weeks.map(w => ({ ...w, rate:w.total ? Math.round(100 * w.withoutRd / w.total) : undefined }));
}
