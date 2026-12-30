import { closeSync, constants, fstatSync, openSync, readFileSync } from "node:fs";
import type { IncomingMessage } from "node:http";
import { verifyFeedbackReceipt } from "./feedback-intake.js";
import { incidentView, replayQuality } from "@client-agent-os/release-guardian";

export function readReplayFile(path: string): unknown {
  const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const stat = fstatSync(fd);
    if (!stat.isFile() || stat.size > 8 * 1024 * 1024) throw Error("Invalid replay file");
    return JSON.parse(readFileSync(fd, "utf8"));
  } finally {
    closeSync(fd);
  }
}

// Bind once on local startup. No API path, request body or team can select the input.
export function loadQualityReport(archive?: string, reviews?: string) {
  if (!archive && !reviews) return;
  try {
    if (!archive) throw Error();
    return replayQuality(readReplayFile(archive), reviews ? readReplayFile(reviews) : []);
  } catch {
    throw Error("质量回放归档或复核记录不符合只读格式");
  }
}

export function loadIncidentView(path?: string) {
  if (!path) return;
  try {
    return incidentView(readReplayFile(path));
  } catch {
    throw Error("故障修复回执摘要或步骤不完整");
  }
}

export function loadFeedbackView(path?: string) {
  if (!path) return;
  try {
    return verifyFeedbackReceipt(readReplayFile(path));
  } catch {
    throw Error("用户反馈回执无效，技术对照不能进入反馈池");
  }
}

export function localQualityRequest(req: IncomingMessage) {
  const { host, origin } = req.headers;
  return (
    ["127.0.0.1", "::1", "::ffff:127.0.0.1"].includes(req.socket.remoteAddress ?? "") &&
    /^(?:127\.0\.0\.1|localhost|\[::1\])(?::\d+)?$/.test(host ?? "") &&
    (origin === undefined || origin === "http://" + host) &&
    [undefined, "none", "same-origin"].includes(req.headers["sec-fetch-site"] as string | undefined)
  );
}
