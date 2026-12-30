import { digest } from "@client-agent-os/verifier-engine";
import {
  mediaCases,
  isMediaKind,
  mediaChecks,
  mediaSpec,
  passedMedia,
  type ProjectRule,
  type EvidenceRow,
  type ReuseProof,
} from "@client-agent-os/verifier-engine/native";
import type { NativeFlow } from "@client-agent-os/core-types";

// Normal joint replay already enforces a single toEqual result for each
// host-owned input. Bind those witnesses to their individual receipts and
// compare their expected bytes across all consumers of the same operation.
type Member = { p: NativeFlow; rule?: ProjectRule; reuse: ReuseProof };
export function mediaComposition(members: Member[], observed: EvidenceRow[]) {
  const values = new Map<string, { value: string; owners: Set<string> }>();
  const records: string[] = [];
  const keys = new Set(
    observed.filter((r) => r.kind === "pass" && !r.sample).map((r) => JSON.stringify([r.suite, r.method]))
  );
  const policies = new Set<string>();
  for (const { p, rule, reuse } of members) {
    const spec = mediaSpec(p, rule);
    if (!spec) {
      if (rule && isMediaKind(rule.kind) && p.units[0]?.shared?.index) throw Error("integration-application-requalify");
      continue;
    }
    if (!passedMedia(p, rule, reuse.application)) throw Error("integration-application-receipt");
    const { kind, app } = spec;
    policies.add(app.policy);
    const cases = mediaCases(kind, app);
    for (const [i, u] of p.units.entries()) {
      for (const [j, c] of mediaChecks(kind, app, i).entries()) {
        if (!keys.has(JSON.stringify([u.test, c.method]))) throw Error("integration-application-unobserved");
        // Different transformations legitimately produce different sizes.
        // Untouched signed bytes must agree regardless of operation.
        const shared = cases[j]!.signed && app.policy === "preserve";
        const key = JSON.stringify([shared ? "signed" : kind, c.input]);
        const prev = values.get(key) ?? { value: c.expected, owners: new Set<string>() };
        if (prev.value !== c.expected) throw Error("integration-application-conflict");
        prev.owners.add(p.module);
        values.set(key, prev);
        records.push(digest([p.module, u.test, c.method, key, c.expected, reuse.application!.contract]));
      }
    }
  }
  if (!records.length) return;
  if (policies.size !== 1) throw Error("integration-application-conflict");
  return {
    policy: [...policies][0]!,
    checks: records.length,
    commonInputs: [...values.values()].filter((v) => v.owners.size >= 2).length,
    proof: digest(records.sort()),
  };
}
