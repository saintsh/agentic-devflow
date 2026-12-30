import { methodKey, type JestReport, type Method } from "./evidence.js";

export type Origin = "module" | "caller" | "concurrency" | "agent";
export type Selection = {
  required: string[]; affected: string[]; selected: string[];
  unresolved: string[]; maxSuites: number; maxSelected: number;
};

// The agent's selection budget is independent of the platform's required set.
// Keep the entire plan even when the execution budget cannot cover it.
export function planNativeRegression(s: Selection) {
  const suites = new Map<string, Set<Origin>>();
  const gaps: string[] = [];
  function add(items: string[], origin: Origin) {
    for (const suite of items) {
      if (!suite.trim()) gaps.push("invalid-suite");
      const roles = suites.get(suite) ?? new Set();
      roles.add(origin);
      suites.set(suite, roles);
    }
  }
  add(s.required, "module");
  add(s.affected, "caller");
  add(s.selected, "agent");
  if (!s.required.length) gaps.push("missing-required");
  if (!Number.isSafeInteger(s.maxSelected) || new Set(s.selected).size > s.maxSelected) gaps.push("agent-budget");
  if (!Number.isSafeInteger(s.maxSuites) || suites.size > s.maxSuites) gaps.push("suite-budget");
  if (s.unresolved.length) gaps.push("unknown-caller");
  return { suites: [...suites].map(([suite, roles]) => ({ suite, roles: [...roles] })), gaps,
    unresolved: s.unresolved, ready: !gaps.length };
}

export type VersionEvidence = JestReport & {
  // Observed by the host, never copied from the submitted proposal.
  implementation: string | null; fixture: string | null;
  urlDifferences?: import("./target-runtime.js").UrlDifference[];
  missingBinding?: "storage.getString" | "languagePreference.getEffectiveLanguage";
};
type Versions = { original: string; candidate: string };
export type ImpactPlan = Versions & { fixture: string; methods: Method[] };
export type Impact = Versions & {
  fixture: string;
  status: "inconclusive" | "regression" | "unresolved" | "pass";
  fixed: Method[]; preserved: Method[]; lost: Method[]; remaining: Method[]; gaps: string[];
};

function index<T extends Method>(rows: T[]) {
  const map = new Map<string, T>();
  for (const row of rows) {
    if (typeof row?.suite !== "string" || !row.suite.trim() || typeof row.method !== "string" ||
        !row.method.trim() || (row.sample !== undefined &&
          (typeof row.sample !== "string" || !row.sample.trim()))) return;
    const key = methodKey(row);
    if (map.has(key)) return;
    map.set(key, row);
  }
  return map.size ? map : undefined;
}

export function compareNativeImpact(plan: ImpactPlan, before: VersionEvidence, after: VersionEvidence): Impact {
  const { original, candidate, fixture } = plan;
  const impact: Impact = { original, candidate, fixture, status: "inconclusive",
    fixed: [], preserved: [], lost: [], remaining: [], gaps: [] };
  if (![original, candidate, fixture].every(x => /^[a-f0-9]{64}$/.test(x)) || original === candidate)
    impact.gaps.push("invalid-binding");
  const planned = index(plan.methods);
  if (!planned) impact.gaps.push("invalid-plan");
  const read = (stage: string, evidence: VersionEvidence, expected: string) => {
    if (evidence.status !== "complete") impact.gaps.push(stage + "/" + evidence.status);
    if (evidence.implementation !== expected || evidence.fixture !== fixture) impact.gaps.push(stage + "/unbound");
    const map = index(evidence.rows);
    if (!map || map.size !== planned?.size || [...map].some(([key, value]) =>
        !planned.has(key) || !["pass", "assertion"].includes(value.kind))) impact.gaps.push(stage + "/methods");
    return map;
  };
  const old = read("original", before, original), next = read("candidate", after, candidate);
  if (!planned || !old || !next || impact.gaps.length) return impact;
  for (const [key, { suite, method, sample }] of planned) {
    const passed = old.get(key)!.kind === "pass", passes = next.get(key)!.kind === "pass";
    const list = passed ? (passes ? impact.preserved : impact.lost) : (passes ? impact.fixed : impact.remaining);
    list.push({ suite, method, sample });
  }
  impact.status = impact.lost.length ? "regression" : impact.remaining.length ? "unresolved" : "pass";
  return impact;
}

export function classifyReproduction(report: JestReport) {
  if (report.status !== "complete" || !index(report.rows) ||
      report.rows.some(r => !["pass", "assertion"].includes(r.kind))) return "inconclusive";
  return report.rows.some(r => r.kind === "assertion") ? "reproduced" : "not-reproduced";
}

// An assertion from an existing test must never be credited to the new probe.
// Retain the new rows for diagnosis even on an incomplete or mixed run.
export function addedEvidence(report: VersionEvidence, existing: Method[]): VersionEvidence {
  const old = index(existing), all = index(report.rows);
  const rows = report.rows.filter(r => !old?.has(methodKey(r)));
  if (!old || !all || !rows.length || [...old.keys()].some(k => all.get(k)?.kind !== "pass"))
    return { ...report, rows, status: report.status === "complete" ? "missing" : report.status };
  return { ...report, rows };
}

// Plan and reports are supplied separately. No check can opt itself out by
// omitting its report. A known regression remains visible alongside other gaps.
export function decideNativeVerification(plan: Versions & { required: string[] },
    reports: ReadonlyMap<string, Impact>, gaps: string[] = []) {
  const { required } = plan;
  const failed: string[] = [], missing = [...gaps];
  if (!required.length || new Set(required).size !== required.length) missing.push("invalid-plan");
  for (const key of required) {
    const impact = reports.get(key);
    if (!impact || impact.original !== plan.original || impact.candidate !== plan.candidate ||
        impact.status === "inconclusive" || impact.gaps.length) missing.push(key);
    else if (impact.status !== "pass") failed.push(key);
  }
  return { status: failed.length ? "blocked" : missing.length ? "inconclusive" : "pass", failed, missing };
}
