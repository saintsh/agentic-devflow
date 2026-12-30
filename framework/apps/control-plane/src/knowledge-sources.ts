import { closeSync, constants, fstatSync, openSync, readFileSync, realpathSync } from "node:fs";
import { createHash } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import { resolve, join } from "node:path";
import {
  KnowledgeItemSchema,
  KnowledgePlanSchema,
  DiagnosisSchema,
  type KnowledgeItem,
} from "@client-agent-os/core-types";
import { incidentDigest, incidentView } from "@client-agent-os/release-guardian";
import { knowledgeHash } from "@client-agent-os/context-memory";
import { verifyFeedbackReceipt } from "./feedback-intake.js";

function check(value: unknown): asserts value {
  if (!value) throw Error("知识来源、关联或证据校验失败");
}
export function knowledgeFile(file: string) {
  check(resolve(file) === file && realpathSync(file) === file);
  const fd = openSync(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const s = fstatSync(fd);
    check(s.isFile() && s.size > 0 && s.size <= 8 * 1024 * 1024);
    const bytes = readFileSync(fd);
    check(bytes.length === s.size);
    return { hash: createHash("sha256").update(bytes).digest("hex"), content: bytes.toString("utf8") };
  } finally {
    closeSync(fd);
  }
}
const time = (observedAt: string, days: number) => ({
  observedAt,
  expiresAt: new Date(Date.parse(observedAt) + days * 86400000).toISOString(),
});
type Proof = { label: string; path: string; hash: string };
export interface KnowledgeArchive {
  plan: ReturnType<typeof KnowledgePlanSchema.parse>;
  items: KnowledgeItem[];
  dependencies: Record<string, string[]>;
  pins: Record<string, string>;
}
const list = (s: string[]) => [...new Set(s)].sort();
export function collectKnowledge(input: unknown): KnowledgeArchive {
  const plan = KnowledgePlanSchema.parse(input);
  const items = new Map<string, KnowledgeItem>();
  const pins = new Map<string, string>();
  const dependencies: Record<string, string[]> = {};
  function read(path: string, label: string, expected?: string) {
    const { hash, content } = knowledgeFile(path);
    check((!expected || hash === expected) && (!pins.has(path) || pins.get(path) === hash));
    pins.set(path, hash);
    return { path, label, hash, content };
  }
  function put(fields: Omit<KnowledgeItem, "evidence">, proof: Proof[], extra: KnowledgeItem["evidence"] = []) {
    const item = KnowledgeItemSchema.parse({
      ...fields,
      evidence: [...proof.map(({ label, hash }) => ({ label, hash })), ...extra],
    });
    check(!items.has(item.id) && Date.parse(item.observedAt) < Date.parse(item.expiresAt));
    items.set(item.id, item);
    dependencies[item.id] = list(proof.map((p) => p.path));
  }
  if (plan.delivery) {
    const p = plan.delivery;
    const summary = read(p.receipt, "delivery/result", p.expected),
      result = JSON.parse(summary.content);
    const pin = read(join(p.root, "frozen.json"), "delivery/frozen", result.freeze),
      freeze = JSON.parse(pin.content);
    const seal = read(join(p.root, "finished.json"), "delivery/finished", result.seal),
      finished = JSON.parse(seal.content);
    const archive = read(p.holdout, "delivery/holdout", p.holdoutHash),
      holdout = JSON.parse(archive.content);
    check(
      finished.pin === pin.hash &&
        holdout.pin === pin.hash &&
        holdout.seal === seal.hash &&
        isDeepStrictEqual(freeze.snapshot, result.snapshot) &&
        freeze.members.length === result.results.length &&
        finished.members.length === freeze.members.length &&
        freeze.members.length <= 100
    );
    const used = new Set<string>();
    for (const [i, m] of freeze.members.entries()) {
      const r = result.results[i],
        q = m.request;
      check(
        /^[a-z0-9-]+$/.test(m.id) &&
          r.id === m.id &&
          r.title === q.title &&
          r.profile === m.profile &&
          r.policy === m.policy &&
          r.baselineId === m.baselineId &&
          r.holdoutBaseline === m.holdout
      );
      const dir = join(p.root, m.id);
      const prof = read(join(dir, "profile.json"), m.id + "/profile", m.profile),
        profile = JSON.parse(prof.content);
      const done = read(join(dir, "finished.json"), m.id + "/finished", finished.members[i]),
        completion = JSON.parse(done.content);
      check(
        profile.module === q.targetModule &&
          profile.head === freeze.snapshot.head &&
          profile.tree === freeze.snapshot.tree &&
          completion.id === m.id &&
          completion.jobId === r.jobId &&
          completion.status === r.status &&
          completion.outcome === r.outcome
      );
      const proofs = [summary, pin, seal, archive, prof, done];
      const row = holdout.rows.find((x: { id: string }) => x.id === m.id);
      let confirmed = false;
      if (row) {
        used.add(m.id);
        const test = read(join(p.root, "../holdout", m.id + ".json"), m.id + "/independent", row.evidence);
        const report = JSON.parse(test.content);
        check(
          row.baseline === m.holdout &&
            row.first === r.first.delivery &&
            isDeepStrictEqual(row.sources, report.sources) &&
            isDeepStrictEqual(row.sources, r.turns.at(-1)?.sources)
        );
        proofs.push(test);
        confirmed =
          row.verdict === "confirmed" &&
          report.status === "complete" &&
          report.rows.length > 0 &&
          report.rows.every((t: { kind: string }) => t.kind === "pass") &&
          r.status === "completed" &&
          r.business.status === "pass" &&
          r.outcome === "review" &&
          r.after.delivery === true &&
          r.business.independent?.passed > 0 &&
          r.business.independent.passed === r.business.independent.total;
      }
      // Project only public PRD/paths. Hidden tests, verifier answers and generated files stay private.
      put(
        {
          id: "requirement/" + m.id,
          kind: "requirement",
          title: q.title,
          requirementId: r.reqId,
          scope: q.targetModule,
          platforms: q.platforms,
          versions: [],
          head: profile.head,
          tree: profile.tree,
          owner: "engineering",
          basis: confirmed ? "holdout" : "incomplete",
          ...time(r.finishedAt, 30),
          detail: q.prdMarkdown.replace(/\s+/g, " "),
          interfaces: list([...profile.pages, ...profile.requests]),
          files: profile.units.map((u: { source: string }) => u.source),
          related: [],
        },
        proofs
      );
    }
    check(used.size === holdout.rows.length);
  }
  if (plan.incidents) {
    const p = plan.incidents;
    const evidence = read(p.receipt, "incidents/result", p.expected);
    const history = incidentView(JSON.parse(evidence.content));
    const frozen = read(p.frozen, "incidents/frozen"),
      origin = JSON.parse(frozen.content);
    check(
      incidentDigest(origin) === history.freezeHash &&
        isDeepStrictEqual(
          origin.plans,
          history.cases.map((c) => c.record.plan)
        )
    );
    for (const { record: r, stage } of history.cases) {
      check(stage === "review" && r.diagnosis && r.candidate && r.regression);
      const k = r.plan.kind,
        dir = join(p.root, k);
      const raw = read(join(dir, "diagnosis.json"), k + "/diagnosis"),
        d = DiagnosisSchema.parse(JSON.parse(raw.content));
      check(
        incidentDigest(d.cause) === r.diagnosis.causeHash &&
          d.source === r.plan.source &&
          d.line === r.diagnosis.line &&
          isDeepStrictEqual(d.scenario, r.diagnosis.scenario)
      );
      const candidate = read(join(dir, "candidate.txt"), k + "/candidate", r.candidate.sourceHash);
      const patch = read(join(dir, "candidate.patch"), k + "/patch", r.candidate.patchHash);
      const symbols = list(
        patch.content
          .split("\n")
          .filter((l) => l.startsWith("+") && !l.startsWith("+++"))
          .flatMap((l) => l.match(/\b(?:[A-Za-z]+[A-Z][A-Za-z0-9]+|[a-zA-Z]+\.[A-Za-z]+)\b/g) ?? [])
      ).slice(0, 14);
      const scope = {
        scope: "reference/" + k,
        platforms: [r.plan.platform],
        owner: "engineering" as const,
        versions: [r.plan.version],
        files: [d.source],
        ...time(p.observedAt, 30),
      };
      const name = d.source.split("/").at(-1)!;
      const trace = [{ label: "production/evidence", hash: r.plan.evidenceHash }];
      put(
        {
          ...scope,
          id: "incident/" + k,
          kind: "incident",
          title: name + " 历史故障",
          detail: d.cause.replace(/\s+/g, " "),
          interfaces: [name + " L" + d.line],
          related: ["repair/" + k],
          basis: "reproduced",
        },
        [evidence, frozen, raw],
        trace
      );
      put(
        {
          ...scope,
          id: "repair/" + k,
          kind: "repair",
          title: name + " 修复候选",
          detail:
            "原版复现并通过独立回归。" +
            r.regression.checks +
            " 个回归检查，" +
            r.regression.controls +
            " 个对照。尚未合入。变更涉及 " +
            symbols.join("、"),
          interfaces: symbols,
          related: ["incident/" + k],
          basis: "candidate",
        },
        [evidence, frozen, raw, candidate, patch],
        trace
      );
    }
  }
  for (const p of plan.feedback) {
    const receipt = read(p.receipt, "feedback/receipt", p.expected),
      report = verifyFeedbackReceipt(JSON.parse(receipt.content));
    check(report.product === plan.product);
    // Only enrich an incident title when the historical evidence fingerprint also agrees.
    for (const ref of report.catalog.filter((c) => c.kind === "incident")) {
      const fault = items.get("incident/" + ref.ref);
      if (!fault || fault.evidence.some((e) => e.label === "catalog/" + ref.ref)) continue;
      check(
        fault.evidence.some((e) => e.label === "production/evidence" && e.hash === ref.evidenceHash) &&
          ref.version &&
          fault.versions.includes(ref.version) &&
          ref.platform === "android"
      );
      for (const entry of [fault, items.get("repair/" + ref.ref)!]) {
        entry.title = ref.title + (entry.kind === "repair" ? " · 修复候选" : "");
        entry.evidence.push({ label: "catalog/" + ref.ref, hash: receipt.hash });
        dependencies[entry.id]!.push(receipt.path);
      }
    }
    const dates = report.entries.flatMap((e) => (e.day ? [e.day] : [])).sort();
    check(dates.length === report.entries.length);
    for (const t of report.topics) {
      if (!t.draft) continue;
      const rows = report.entries.filter((e) => t.members.includes(e.id));
      const related = new Set<string>();
      for (const link of t.links) {
        if (link.status === "incompatible") continue;
        const ref = report.catalog.find((c) => c.ref === link.ref)!;
        const key = "reference/" + ref.ref;
        const existing = items.get(key);
        if (existing) {
          check(
            existing.evidence.some((e) => e.hash === ref.evidenceHash) &&
              existing.title === ref.title &&
              existing.detail === ref.scope
          );
        } else {
          put(
            {
              id: key,
              kind: "reference",
              title: ref.title,
              detail: ref.scope,
              scope: "reference/" + ref.ref,
              platforms: ref.platform === "unknown" ? [] : [ref.platform],
              versions: ref.version ? [ref.version] : [],
              owner: ref.kind === "requirement" ? "product" : "engineering",
              basis: "historical",
              ...time(dates.at(-1)! + "T00:00:00.000Z", 30),
              files: [],
              interfaces: [],
              related: [],
            },
            [receipt],
            [{ label: "catalog/" + ref.ref, hash: ref.evidenceHash }]
          );
        }
        related.add(key);
      }
      const versions = list(rows.map((e) => e.version ?? ""));
      put(
        {
          id: "feedback/" + report.source + "/" + t.key,
          kind: "feedback",
          title: t.title,
          detail: t.observation + " 待核实。" + t.question + "（" + rows.length + " 条反馈）",
          scope: "reference/feedback",
          platforms: [...new Set(rows.flatMap((e) => (e.platform === "unknown" ? [] : [e.platform])))],
          versions: versions.filter(Boolean),
          owner: t.draft.owner,
          basis: "signal",
          ...time(
            rows
              .map((e) => e.day!)
              .sort()
              .at(-1)! + "T00:00:00.000Z",
            30
          ),
          files: [],
          interfaces: [],
          related: list([...related]),
        },
        [receipt],
        [{ label: t.draft.id, hash: knowledgeHash([report.digest, t.key]) }]
      );
    }
  }
  check(items.size > 0 && items.size <= 1000);
  return {
    plan,
    items: [...items.values()].sort((a, b) => a.id.localeCompare(b.id)),
    dependencies,
    pins: Object.fromEntries(pins),
  };
}
