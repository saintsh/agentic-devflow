import type { ActivityEvent, ActivitySnapshot, RequirementView, TaskView } from "../types";
import { GATES, progress } from "./progress";

/** Lifecycle event vocabulary recorded by durable-engine (TaskQueue.record). */
export const eventKinds: Record<string, { label: string; group: "job" | "native" | "req" | "auto" | "sys" }> = {
  created: { label: "需求创建", group: "req" },
  revised: { label: "需求修订", group: "req" },
  planned: { label: "计划生成", group: "req" },
  changed: { label: "需求更新", group: "req" },
  candidate: { label: "候选更新", group: "req" },
  verification: { label: "验证结果", group: "req" },
  review: { label: "评审记录", group: "req" },
  "platform-opened": { label: "平台复核开启", group: "req" },
  "platform-reviewed": { label: "平台复核完成", group: "req" },
  "native-feedback": { label: "原生反馈", group: "native" },
  "device-opened": { label: "真机验证开启", group: "req" },
  "device-reviewed": { label: "真机验证完成", group: "req" },
  "ui-signoff": { label: "UI 签收", group: "req" },
  "qa-signoff": { label: "QA 签收", group: "req" },
  automation: { label: "自动推进", group: "auto" },
  job_queued: { label: "任务入队", group: "job" },
  job_running: { label: "开始执行", group: "job" },
  job_completed: { label: "任务完成", group: "job" },
  job_failed: { label: "任务失败", group: "job" },
  job_blocked: { label: "等待人工", group: "job" },
  job_cancelled: { label: "任务取消", group: "job" },
  job_cancelling: { label: "等待退出", group: "job" },
  job_superseded: { label: "任务过期", group: "job" },
  native_delegated: { label: "委托执行器", group: "native" },
  native_stopped: { label: "执行器退出", group: "native" },
  late_receipt: { label: "延迟回执", group: "sys" },
};

const nativeStepNames: Record<string, string> = {
  plan: "任务规划", design: "页面设计", edit: "代码实现", build: "构建", test: "自检", verify: "验证",
  fix: "修复", review: "审查", delegate: "委派", baseline: "原版基线", outcome: "封存结论",
  physical: "隔离复建与物理回归", independent: "独立验收", runtime: "运行环境验证",
  calibration: "受控校准", "calibrated-public": "校准后对照", business: "业务源码核验",
  repair: "公开修正", "engineering-failure": "工程失败复核", "runtime-parent": "冻结原回执",
  "runtime-feedback": "运行环境问题复现", "origin-public": "原稿行为对照",
  queued: "等待独立复建", running: "独立复建中", failed: "复建失败", verified: "代码回执已核验",
  approved: "研发批准创建正式候选",
};

export function nativeStepLabel(kind: string): string {
  const step = kind.replace(/^native_/, "");
  if (step.startsWith("reserve-")) return "预留调用预算";
  if (step.startsWith("turn-")) return step === "turn-1" ? "执行器出稿" : "执行器修复稿";
  if (step.startsWith("public-")) return "公开检查";
  if (step.startsWith("runtime-")) return "运行环境核验";
  if (step.startsWith("routing-")) return "路由 · " + (nativeStepNames[step.slice(8)] ?? step.slice(8));
  if (step.startsWith("review_")) return "独立复核";
  return nativeStepNames[step] ?? step;
}

export function eventGroup(kind: string): string {
  if (eventKinds[kind]) return eventKinds[kind].group;
  if (kind.startsWith("native_")) return "native";
  if (kind.startsWith("job_")) return "job";
  if (kind.startsWith("version_")) return "sys";
  return "sys";
}

export function kindLabel(kind: string): string {
  if (eventKinds[kind]) return eventKinds[kind].label;
  if (kind.startsWith("native_")) return "原生 · " + nativeStepLabel(kind);
  if (kind.startsWith("version_")) return "版本 · " + kind.slice(8);
  return kind;
}

export function actorMeta(event: Pick<ActivityEvent, "actor" | "kind">): { role: "ai" | "human" | "sys"; roleLabel: string; name: string } {
  const actor = event.actor || "system";
  if (actor === "system" || actor === "scheduler" || actor === "native-delivery" || actor === "rn-verifier" || actor === "native-preflight")
    return { role: "sys", roleLabel: "系统", name: actor };
  if (event.kind.startsWith("native_") && actor === "local") return { role: "ai", roleLabel: "Agent", name: "执行器" };
  if (actor === "local") return { role: "human", roleLabel: "人工", name: "本机" };
  return { role: "human", roleLabel: "人工", name: actor };
}

export function pad2(n: number) { return String(n).padStart(2, "0"); }

export function clockTime(iso: string) {
  const d = new Date(iso);
  return pad2(d.getHours()) + ":" + pad2(d.getMinutes()) + ":" + pad2(d.getSeconds());
}

export function dayLabel(iso: string) {
  const d = new Date(iso);
  const t = new Date();
  const y = new Date(t.getFullYear(), t.getMonth(), t.getDate() - 1);
  if (d.toDateString() === t.toDateString()) return "今天";
  if (d.toDateString() === y.toDateString()) return "昨天";
  return (d.getMonth() + 1) + " 月 " + d.getDate() + " 日";
}

export function elapsedText(ms: number) {
  const total = Math.max(0, Math.floor(ms / 1000));
  if (total < 60) return total + "s";
  return Math.floor(total / 60) + "m" + pad2(total % 60) + "s";
}

export interface ReqPresence {
  kind: "running" | "queued" | "blocked" | "auto";
  text: string;
  since?: string;
}

function latestTask(req: RequirementView, match: (task: TaskView) => boolean) {
  const tasks = (req.cockpit?.tasks ?? []).filter(t => t.revision === req.revision && match(t));
  return tasks.sort((a, b) => b.createdAt.localeCompare(a.createdAt))[0];
}

/** One-line ambient summary for requirement cards and list rows. */
export function requirementPresence(req: RequirementView): ReqPresence | null {
  const running = latestTask(req, t => t.status === "running" || t.status === "cancelling");
  if (running) return { kind: "running", text: "Agent 正在执行 · " + running.label, since: running.startedAt ?? running.createdAt };
  const queued = latestTask(req, t => t.status === "queued");
  if (queued) return { kind: "queued", text: "排队中 · " + queued.label, since: queued.createdAt };
  const blocked = latestTask(req, t => t.status === "blocked");
  if (blocked) return { kind: "blocked", text: "等待人工 · " + blocked.label };
  if (req.automation?.state === "running") {
    const gate = progress(req).blocked;
    return { kind: "auto", text: gate ? "自动推进中 · 等" + gate.label : "自动推进中 · 监控门禁" };
  }
  return null;
}

export function activeJob(req: RequirementView) {
  return latestTask(req, t => t.status === "running" || t.status === "cancelling");
}

export function waitingItems(requirements: RequirementView[]) {
  return requirements.flatMap(req => {
    const blocked = progress(req).blocked;
    if (!blocked) return [];
    const job = latestTask(req, t => t.status === "blocked");
    return [{
      reqId: req.reqId, title: req.title, gateKey: blocked.key, gateLabel: blocked.label,
      tab: blocked.tab, focus: blocked.focus, detail: job ? (job.error || job.label) : blocked.detail,
    }];
  });
}

const gateByKey = new Map(GATES.map(g => [g.key, g]));
export function gateMeta(key: string) {
  return gateByKey.get(key) ?? GATES[0]!;
}

export function automationItems(requirements: RequirementView[]) {
  return requirements.flatMap(req => {
    const state = req.automation?.state;
    if (state !== "running" && state !== "paused") return [];
    return [{ req, state }];
  });
}

export function presenceCounts(requirements: RequirementView[], snapshot?: ActivitySnapshot) {
  const running = snapshot?.counts.running ?? 0;
  const queued = snapshot?.counts.queued ?? 0;
  const waiting = waitingItems(requirements).length;
  const auto = requirements.filter(r => r.automation?.state === "running").length;
  return { running, queued, waiting, auto, max: snapshot?.worker.max ?? 4 };
}

export function pillSummary(requirements: RequirementView[], snapshot: ActivitySnapshot | undefined, connected: boolean) {
  const pc = presenceCounts(requirements, snapshot);
  const cls = !connected ? "offline" : pc.running > 0 ? "running" : "idle";
  const text = !connected ? "正在重连" : pc.running > 0 ? `${pc.running} 个 Agent 执行中` : "Agent 空闲";
  const label = !connected ? "SSE 正在重连" : `${text}${pc.queued ? " · " + pc.queued + " 个排队" : ""}${pc.waiting ? " · " + pc.waiting + " 项等待你" : ""}`;
  return { ...pc, cls, text, label };
}

/** Filter the persisted lifecycle history by type chip and free-text keyword. */
export function filterHistory(events: ActivityEvent[], kind: string, query: string) {
  const q = query.trim().toLowerCase();
  return events.filter(e => {
    if (kind !== "all" && eventGroup(e.kind) !== kind) return false;
    if (!q) return true;
    return [e.reqId, e.jobId, e.detail, e.actor, kindLabel(e.kind), e.candidateId].join(" ").toLowerCase().includes(q);
  }).slice().reverse();
}
