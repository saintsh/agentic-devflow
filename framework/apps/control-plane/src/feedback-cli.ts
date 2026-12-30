import { ingestFeedback, verifyFeedbackReceipt } from "./feedback-intake.js";
import { readReplayFile } from "./quality-replay.js";

const [action, file, folder, ...extra] = process.argv.slice(2);
if (!file || extra.length || (action === "analyze" ? !folder : action !== "verify" || folder)) {
  console.error("feedback-cli analyze <reviewed-batch.json> <new-directory> | verify <receipt.json>");
  process.exitCode = 2;
} else {
  const controller = new AbortController();
  const cancel = () => controller.abort();
  process.once("SIGTERM", cancel);
  process.once("SIGINT", cancel);
  try {
    const input = readReplayFile(file);
    const { digest, counts } =
      action === "analyze" ? await ingestFeedback(input, folder!, controller.signal) : verifyFeedbackReceipt(input);
    console.log(JSON.stringify({ digest, counts }));
  } catch {
    console.error("反馈处理未通过。请检查脱敏输入、本机 CLI、目标目录及回执。");
    process.exitCode = 1;
  } finally {
    process.off("SIGTERM", cancel);
    process.off("SIGINT", cancel);
  }
}
