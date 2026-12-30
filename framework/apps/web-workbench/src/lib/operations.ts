import type { FlightEvent } from "../types";

export const driverLabels = {
  "mock-triad": "离线演示 · Triad",
  triad: "真实 CLI · 多引擎协同",
  "agy-cli": "Antigravity CLI",
  "codex-cli": "Codex CLI",
  "gemini-cli": "Gemini CLI",
  "claude-code": "Claude Code",
  "cursor-agent": "Cursor Agent CLI",
};

export function engineMode(mode: string, gradle: boolean) {
  if (mode.startsWith("mock"))
    return {
      label: gradle ? "演示 · JVM 已勾选" : "演示模式",
      hint: "以演示驱动处理样例。演示结果不计入正式验收，勾选 JVM 也不代表已完成验证。",
      warn: false,
    };
  if (!gradle)
    return {
      label: "真实 CLI · 缺 JVM 验证",
      hint: "真实执行要求开启 JVM 验证。请先勾选下方选项，或切回离线演示。",
      warn: true,
    };
  return {
    label: "真实 CLI · " + mode,
    hint: "后续真实执行会调用已配置的 CLI 和 JVM 验证，可能消耗模型额度与本机资源。",
    warn: true,
  };
}

export type CapturePlatform = "ios" | "android";
type CaptureResponse = {
  platform?: string;
  ok?: boolean;
  outputTail?: string;
  error?: string;
  screenshotUrl?: string | null;
};
export function captureOutcome(platform: CapturePlatform, ok: boolean, data: CaptureResponse) {
  const output = data.outputTail || data.error || "";
  const name = platform === "ios" ? "iOS" : "Android";
  const skipped =
    platform === "ios"
      ? output.includes("No booted iOS simulator found")
      : output.includes("no running Android device/AVD attached");
  const image = data.screenshotUrl;
  if (!ok || data.error || data.platform !== platform)
    return { name, output, message: "执行失败，请核对日志", tone: "warn" };
  // Both local scripts may skip installation while a screenshot from an older run still exists on disk.
  if (skipped) return { name, output, message: "未连接可用设备，已跳过安装和截图", tone: "warn" };
  if (
    data.ok !== true ||
    !image ||
    !new RegExp("^/api/devices/screenshot/" + platform + "[.]png([?]t=[0-9]+)?$").test(image)
  )
    return { name, output, message: "未返回本轮有效截图", tone: "warn" };
  return { name, output, message: "已返回截图", tone: "good", image };
}

export const activityKinds: Record<string, string> = {
  session: "会话",
  thought: "分析",
  tool_call: "调用",
  tool_result: "结果",
  file_edit: "文件变更",
  usage: "用量",
  verifier: "验证",
  error: "错误",
  final: "结束",
};

export function matchesEvent(event: FlightEvent, keyword: string, kind: string) {
  const text = [
    event.stepId,
    event.runId,
    event.summary,
    event.driver,
    event.type,
    activityKinds[event.type],
  ].join(" ");
  return (!kind || kind === event.type) && text.toLowerCase().includes(keyword.toLowerCase().trim());
}

export const displayTime = (value: number | string) =>
  new Date(value).toLocaleTimeString("zh-CN", {
    hour12: false,
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  });
