import { readBenefitHistory } from "@client-agent-os/context-memory";
import { readReplayFile } from "./quality-replay.js";

export function loadDeliveryBenefit(file?: string) {
  if (!file) return;
  try {
    return { reports: readBenefitHistory(readReplayFile(file)) };
  } catch {
    throw Error("交付复盘归档无效，请核对配对、回执及摘要");
  }
}
