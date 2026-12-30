import { createHash } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { FeedbackBatchSchema, FeedbackReceiptSchema } from "@client-agent-os/core-types";
import { feedbackPrompt, runFeedbackCodex } from "@client-agent-os/cli-drivers";
import { prepareFeedback, feedbackView, sealFeedback, feedbackDigest } from "@client-agent-os/release-guardian";

const promptHash = (packet: ReturnType<typeof prepareFeedback>) =>
  createHash("sha256").update(feedbackPrompt(packet)).digest("hex");
export function verifyFeedbackReceipt(input: unknown) {
  const receipt = FeedbackReceiptSchema.parse(input);
  const view = feedbackView(receipt);
  if (view.source === "probe" || promptHash(prepareFeedback(receipt.batch)) !== receipt.turn.promptHash)
    throw Error("反馈来源或输入摘要不匹配");
  return view;
}

// Explicit local ingestion only. A web read never starts an Agent or sends a report.
export async function ingestFeedback(input: unknown, folder: string, signal: AbortSignal, analyze = runFeedbackCodex) {
  const batch = FeedbackBatchSchema.parse(input);
  const packet = prepareFeedback(batch);
  if (batch.rows[0]!.source === "probe") throw Error("技术对照不能进入反馈池");
  signal.throwIfAborted();
  // Claim the run before starting a paid or long-running turn. Keep failed attempts for review.
  mkdirSync(folder, { mode: 0o700 });
  const save = (name: string, value: unknown) =>
    writeFileSync(join(folder, name + ".json"), JSON.stringify(value) + "\n", { flag: "wx", mode: 0o600 });
  const prompt = promptHash(packet);
  save("input", { batchHash: feedbackDigest(batch), promptHash: prompt, batch });
  const first = await analyze(packet, signal);
  signal.throwIfAborted();
  if (first.turn.promptHash !== prompt) throw Error("分析结果不属于当前批次");
  const receipt = sealFeedback(batch, JSON.parse(first.data), first.turn);
  const view = verifyFeedbackReceipt(receipt);
  save("receipt", receipt);
  return { counts: view.counts, digest: view.digest };
}
