import { createContext, useContext, useEffect, useState } from "react";
import type { ActivityEvent, ActivitySnapshot, RequirementView } from "../types";
import { activeJob, elapsedText, nativeStepLabel, requirementPresence } from "../lib/presence";
import { progress } from "../lib/progress";

export interface PresenceValue {
  snapshot?: ActivitySnapshot;
  events: ActivityEvent[];
  connected: boolean;
  lastEventAt?: number;
  openDrawer: () => void;
}

const PresenceContext = createContext<PresenceValue>({ events: [], connected: false, openDrawer: () => {} });
export const PresenceProvider = PresenceContext.Provider;
export function usePresence() { return useContext(PresenceContext); }

/** Ticking elapsed time. Each instance owns a 1s timer so parent lists never re-render. */
export function Elapsed({ since, prefix = "", className }: { since?: string; prefix?: string; className?: string }) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!since) return;
    setNow(Date.now());
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [since]);
  if (!since) return null;
  return <time className={className} dateTime={since}>{prefix}{elapsedText(now - Date.parse(since))}</time>;
}

/** Ambient one-line presence inside a requirement card or list row. */
export function PresenceLine({ req }: { req: RequirementView }) {
  const pr = requirementPresence(req);
  if (!pr) return null;
  return <span className={"req-presence " + pr.kind}>
    <span className="rp-dot" aria-hidden="true" /><span>{pr.text}</span>
    {pr.since && <Elapsed since={pr.since} prefix={pr.kind === "running" ? "已运行 " : "已等待 "} className="rp-time" />}
  </span>;
}

/** Rich presence strip at the top of a requirement workspace. */
export function PresenceStrip({ req }: { req: RequirementView }) {
  const { snapshot } = usePresence();
  const running = activeJob(req);
  if (running) {
    const live = snapshot?.running.find(j => j.jobId === running.jobId);
    const steps = (live?.steps ?? []).filter(s => !s.kind.endsWith("_outcome")).slice(-4);
    const index = Math.max(0, steps.length - 1);
    return <section className="pr-strip" aria-label="Agent 正在执行">
      <div className="pr-strip-top">
        <span className="rp-dot" aria-hidden="true" />
        <span>Agent 正在执行：{running.label}</span>
        <span className="pr-strip-meta">
          <Elapsed since={running.startedAt ?? running.createdAt} prefix="已运行 " />
          {running.executor ? " · " + running.executor : ""}
        </span>
      </div>
      {!!steps.length && <div className="pr-strip-steps">{steps.map((s, i) => {
        const state = i < index ? "done" : i === index ? "now" : "";
        return <span key={s.at + s.kind} className={state} title={s.detail || nativeStepLabel(s.kind)}>
          <i />{nativeStepLabel(s.kind)}
        </span>;
      })}</div>}
      <progress aria-label={running.label + "进度"} />
    </section>;
  }
  const queued = (req.cockpit?.tasks ?? []).find(t => t.revision === req.revision && t.status === "queued");
  if (queued) {
    return <section className="pr-strip off" aria-label="已排队等待槽位">
      <div className="pr-strip-top">
        <span className="rp-dot amber" aria-hidden="true" />
        <span>已排队等待槽位：{queued.label}</span>
        <span className="pr-strip-meta">
          <Elapsed since={queued.createdAt} prefix="已等待 " />
          {snapshot ? " · 并发上限 " + snapshot.worker.max : ""}
        </span>
      </div>
    </section>;
  }
  if (req.automation?.state === "running") {
    const state = progress(req);
    const hint = state.blocked
      ? "等待人工解除 " + state.blocked.label + " 后自动派发下一步"
      : state.steps.find(s => s.stage === req.currentStage && s.status === "active")
        ? "当前处于 " + state.stage + "，门禁变化时自动派发"
        : "全部门禁通过，等待后续动作";
    return <section className="pr-strip off" aria-label="自动推进中">
      <div className="pr-strip-top">
        <span className="rp-dot teal" aria-hidden="true" /><span>自动推进中</span>
        <span className="pr-strip-meta">{hint}</span>
      </div>
    </section>;
  }
  return null;
}
