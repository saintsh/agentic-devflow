import { createHash } from "node:crypto";
import {
  FeedbackAnalysisSchema,
  FeedbackBatchSchema,
  FeedbackReceiptSchema,
  FeedbackTurnSchema,
  type FeedbackBatch,
  type FeedbackReceipt,
  type FeedbackView,
  type FeedbackTopic,
  type FeedbackPromptData,
} from "@client-agent-os/core-types";

export const feedbackDigest = (value: unknown) => createHash("sha256").update(JSON.stringify(value)).digest("hex");
function ensure(condition: unknown, reason: string): asserts condition {
  if (!condition) throw Error(reason);
}

function indexBatch(batch: FeedbackBatch) {
  const catalog = new Map(batch.catalog.map((c) => [c.ref, c]));
  ensure(catalog.size === batch.catalog.length, "重复关联目录编号");
  const source = batch.rows[0]!.source;
  const rows = new Map<string, FeedbackBatch["rows"][number]>();
  const counts = new Map<string, number>();
  const tokens = new Map<string, string>();
  for (const row of batch.rows) {
    ensure(row.source === source, "不同来源须分批评估");
    ensure(source !== "store" || (row.market && row.day && row.stars), "缺少商店来源");
    const existing = rows.get(row.id);
    const { market, ...body } = row;
    const key = feedbackDigest(body);
    // A storefront mirror adds an observation, never another vote. An edit needs reconciliation.
    if (existing || tokens.has(row.token)) {
      ensure(existing && tokens.get(row.token) === key && existing.token === row.token, "来源冲突或内容变化");
    }
    rows.set(row.id, row);
    tokens.set(row.token, key);
    counts.set(row.id, (counts.get(row.id) ?? 0) + 1);
  }
  ensure(rows.size <= 100, "单批反馈超过上限");
  return { source, rows, counts, catalog };
}
export function prepareFeedback(value: unknown): FeedbackPromptData {
  const batch = FeedbackBatchSchema.parse(value);
  const { rows } = indexBatch(batch);
  return {
    product: batch.product,
    entries: [...rows.values()]
      .map(({ id, version, platform, summary }) => ({ id, version, platform, summary }))
      .sort((a, b) => a.id.localeCompare(b.id)),
    references: batch.catalog.map(({ evidenceHash, ...rest }) => rest).sort((a, b) => a.ref.localeCompare(b.ref)),
  };
}

function project(receipt: FeedbackReceipt): FeedbackView {
  const { batch, analysis, turn, digest } = receipt;
  const { source, rows, counts, catalog } = indexBatch(batch);
  const coverage = new Map<string, number>();
  const names = new Set<string>();
  const topics = analysis.topics.map((t): FeedbackTopic => {
    const name = t.title.normalize("NFKC").replace(/\s/g, "").toLowerCase();
    ensure(!names.has(name), "重复主题");
    names.add(name);
    const actionable = t.kind === "requirement" || t.kind === "defect";
    ensure(
      actionable
        ? t.checks.length >= 2 &&
            new Set(t.checks).size === t.checks.length &&
            t.target.length >= 2 &&
            t.question.length >= 2
        : !t.checks.length && !t.target && !t.links.length && (t.kind === "praise" || t.question.length >= 2),
      "草稿或待补证字段不完整"
    );
    const members = [...t.members].sort();
    ensure(new Set(members).size === members.length, "重复计票");
    for (const id of members) {
      ensure(rows.has(id), "反馈不属于本批");
      coverage.set(id, (coverage.get(id) ?? 0) + 1);
    }
    const links: FeedbackTopic["links"] = [];
    const used = new Set<string>();
    for (const link of t.links) {
      const item = catalog.get(link.ref);
      ensure(item, "未知关联");
      for (const id of link.ids) {
        const key = link.ref + "/" + id;
        ensure(members.includes(id) && !used.has(key), "关联越界或重复");
        used.add(key);
        const row = rows.get(id)!;
        const mismatch =
          (item.platform !== "unknown" && row.platform !== "unknown" && row.platform !== item.platform) ||
          (item.version && row.version && item.version !== row.version);
        // A co-sourced historical document is evidence of a reference, never a causal verdict.
        const status = mismatch
          ? "incompatible"
          : item.kind === "requirement"
          ? "related"
          : source === "case" && row.token === item.evidenceHash
          ? "same-record"
          : "candidate";
        links.push({ id, ref: item.ref, reason: link.reason, status });
      }
    }
    const key = feedbackDigest([
      batch.product,
      source,
      t.kind,
      name,
      members.map((id) => rows.get(id)!.token).sort(),
    ]).slice(0, 16);
    return {
      ...t,
      key,
      members,
      links,
      draft:
        actionable && source !== "probe"
          ? {
              id: (t.kind === "requirement" ? "REQ-" : "BUG-") + key,
              owner: t.kind === "requirement" ? "product" : "qa",
              state: "review",
            }
          : null,
    };
  });
  ensure(coverage.size === rows.size, "未覆盖所有反馈");
  for (const t of topics)
    if (t.kind === "praise")
      ensure(
        t.members.every((id) => coverage.get(id) === 1),
        "纯好评混入治理主题"
      );
  const entries = [...rows.values()]
    .map(({ id, day, platform, version }) => ({ id, day, platform, version, copies: counts.get(id)! }))
    .sort((a, b) => a.id.localeCompare(b.id));
  return {
    product: batch.product,
    source,
    digest,
    turn,
    catalog: batch.catalog,
    entries,
    topics,
    counts: {
      received: batch.rows.length,
      unique: rows.size,
      duplicates: batch.rows.length - rows.size,
      multi: [...coverage.values()].filter((n) => n > 1).length,
      requirements: topics.filter((t) => t.draft?.owner === "product").length,
      defects: topics.filter((t) => t.draft?.owner === "qa").length,
      unresolved: topics.filter((t) => t.kind === "clarify").length,
      praise: topics.filter((t) => t.kind === "praise").length,
    },
  };
}

export function sealFeedback(input: unknown, output: unknown, metrics: unknown): FeedbackReceipt {
  const payload = {
    schema: "feedback-v1" as const,
    batch: FeedbackBatchSchema.parse(input),
    analysis: FeedbackAnalysisSchema.parse(output),
    turn: FeedbackTurnSchema.parse(metrics),
  };
  const receipt = { ...payload, digest: feedbackDigest(payload) };
  project(receipt);
  return receipt;
}
export function feedbackView(value: unknown): FeedbackView {
  const receipt = FeedbackReceiptSchema.parse(value);
  const { digest, ...payload } = receipt;
  ensure(feedbackDigest(payload) === digest, "反馈回执不一致");
  return project(receipt);
}
