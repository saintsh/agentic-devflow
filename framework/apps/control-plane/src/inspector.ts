import { ReplaySchema, type ReproBundle } from "@client-agent-os/core-types";
import { computeReleaseReadiness, type RequirementRecord } from "@client-agent-os/durable-engine";

export function matchesIncident(r: RequirementRecord | null, bundle: ReproBundle) {
  const rc = r?.candidate;
  if (!r || !rc || !r.platforms.includes(bundle.platform) || r.activeJob) return false;
  const s = bundle.stateSnapshot;
  if (s.reqId !== undefined && s.reqId !== r.reqId || s.candidateId !== undefined && s.candidateId !== rc.id) return false;
  if (rc.simulated) return !s.buildId && !s.attemptId && !s.artifactSha256;
  const check = rc.checks.find(c => c.platform === bundle.platform);
  return rc.origin === "signed-ci" && computeReleaseReadiness(r).codeVerified && check?.qaReady && !!check.build &&
    s.candidateId === rc.id && s.attemptId === rc.attemptId && s.buildId === check.build.buildId &&
    s.artifactSha256 === check.build.sha256 && (bundle.kind !== "ui_walkthrough" || check.visuals?.some(v =>
      v.slotId === s.slotId && v.theme === bundle.theme && v.fontScale === bundle.fontScale && !!v.actualSha256));
}

export const redact = (text: string) => text.slice(0, 2000)
  .replace(/https?:\/\/\S+/gi, "[URL]")
  .replace(/\b(?:bearer|token|authorization|password|cookie|secret|api[_-]?key)\b[^\n]*/gi, "[REDACTED]")
  .replace(/[\w.+-]+@[\w.-]+|\d{7,}/g, "[REDACTED]");

export function replayOf(b: ReproBundle) {
  return ReplaySchema.parse({
    bundleId: b.bundleId, deviceModel: redact(b.deviceModel), osVersion: redact(b.osVersion),
    theme: b.theme, fontScale: b.fontScale, route: redact(b.route.split(/[?#]/)[0]!),
    sequence: b.recentIntents.slice(-40).map(({ name, offsetMs }) => ({ name, offsetMs })),
    requests: b.networkHar.slice(-20).map(({ method, status, durationMs }) => ({ method, status, durationMs })),
    flags: Object.fromEntries(Object.entries(b.stateSnapshot)
      .filter(([k, v]) => /^(is|has)[A-Z]\w{0,39}$/.test(k) && typeof v === "boolean").slice(0, 24)),
  });
}
