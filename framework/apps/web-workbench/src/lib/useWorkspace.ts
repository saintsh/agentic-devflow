import { useCallback, useEffect, useRef, useState } from "react";
import type { ActivityEvent, ActivitySnapshot, Member, RequirementView, WorkspaceOverviewResponse } from "../types";
import { effectiveRole, sessionMatches, type Session } from "./workbench";

interface Requirements {
  member?: Member;
  space?: string;
  nativeIntake?: boolean;
  nativeModule?: string;
  nativeModules?: string[];
  releases?: boolean;
  requirements: RequirementView[];
}

interface Workspace extends Requirements {
  session: Session;
  overview: WorkspaceOverviewResponse;
}

interface Live {
  identity: string;
  events: ActivityEvent[];
  cursor: number;
  connected: boolean;
  snapshot?: ActivitySnapshot;
  lastEventAt?: number;
}

export async function readJson<T>(path: string): Promise<T> {
  const res = await fetch(path, { cache: "no-store" });
  if (res.status === 401 || res.status === 403) throw Error("当前身份无权访问，请核对登录状态。");
  if (!res.ok) throw Error("服务请求失败（" + res.status + "），请稍后重试。");
  return res.json() as Promise<T>;
}

const HISTORY_LIMIT = 400;

export function useWorkspace() {
  const [data, setData] = useState<Workspace>();
  const [error, setError] = useState("");
  const [refreshing, setRefreshing] = useState(false);
  const [updatedAt, setUpdatedAt] = useState(0);
  const [live, setLive] = useState<Live>();
  const sequence = useRef(0);

  const identityOf = (session: Session, reqs: Requirements) =>
    JSON.stringify([reqs.space, session.member?.id, session.member?.role]);

  const refresh = useCallback(async () => {
    const seq = ++sequence.current;
    setRefreshing(true);
    try {
      const session = await readJson<Session>("/api/session");
      if (seq !== sequence.current) return;
      const [reqs, overview, activity] = await Promise.all([
        readJson<Requirements>("/api/requirements"),
        readJson<WorkspaceOverviewResponse>("/api/workspace/overview?role=" + effectiveRole(session.member)),
        readJson<ActivitySnapshot>("/api/activity").catch(() => undefined),
      ]);
      if (seq !== sequence.current) return;
      if (!sessionMatches(session, reqs)) throw Error("空间身份已变化，请重新加载工作台。");
      const key = identityOf(session, reqs);
      setUpdatedAt(Date.now());
      setData({
        ...reqs, session, overview,
        requirements: reqs.requirements.map(r => ({ ...r, member: session.member })),
      });
      setError("");
      if (activity) setLive(prev => prev?.identity === key ? { ...prev, snapshot: activity } : prev);
    } catch (e) {
      if (seq !== sequence.current) return;
      setError(e instanceof Error ? e.message : "工作台暂不可用。");
      setData(undefined);
      setLive(undefined);
    } finally {
      if (seq === sequence.current) setRefreshing(false);
    }
  }, []);

  const refreshActivity = useCallback(async () => {
    try {
      const activity = await readJson<ActivitySnapshot>("/api/activity");
      setLive(prev => prev ? { ...prev, snapshot: activity } : prev);
    } catch {
      // The next SSE tick or manual refresh retries the snapshot.
    }
  }, []);

  useEffect(() => {
    void refresh();
    return () => { sequence.current++; };
  }, [refresh]);

  const identity = data && JSON.stringify([data.space, data.member?.id, data.member?.role]);
  useEffect(() => {
    if (!identity) return;
    let disposed = false;
    let stream: EventSource | undefined;
    let timeout: number | undefined;
    let cursor = 0;
    setLive({ identity, events: [], cursor: 0, connected: false });

    const schedule = () => {
      window.clearTimeout(timeout);
      timeout = window.setTimeout(refresh, 160);
    };
    const merge = (incoming: ActivityEvent[]) => {
      if (!incoming.length) return;
      cursor = Math.max(cursor, ...incoming.map(e => e.seq));
      setLive(prev => {
        if (!prev || prev.identity !== identity) return prev;
        const known = new Map(prev.events.map(e => [e.seq, e]));
        for (const e of incoming) known.set(e.seq, e);
        const events = [...known.values()].sort((a, b) => a.seq - b.seq).slice(-HISTORY_LIMIT);
        return { ...prev, events, cursor: Math.max(prev.cursor, cursor), lastEventAt: Date.now() };
      });
    };
    // Reconcile any events missed while the stream was disconnected.
    const catchUp = async (from: number) => {
      let at = from;
      for (let page = 0; page < 5 && !disposed; page++) {
        const res = await fetch("/api/events?after=" + at, { cache: "no-store" });
        if (!res.ok) return;
        const payload = (await res.json()) as { events: ActivityEvent[]; cursor: number };
        merge(payload.events);
        at = Math.max(at, payload.cursor, payload.events.at(-1)?.seq ?? 0);
        if (payload.events.length < 100) return;
      }
    };

    void (async () => {
      try {
        const res = await fetch("/api/events?tail=200", { cache: "no-store" });
        if (res.ok) {
          const page = (await res.json()) as { events: ActivityEvent[]; cursor: number };
          if (disposed) return;
          cursor = Math.max(cursor, page.cursor, page.events.at(-1)?.seq ?? 0);
          setLive(prev => prev?.identity === identity
            ? { ...prev, events: page.events, cursor: Math.max(prev.cursor, cursor) } : prev);
        }
      } catch {
        // The stream below will catch up from cursor 0.
      }
      if (disposed) return;
      stream = new EventSource("/api/events/stream?after=" + cursor);
      stream.addEventListener("connected", () => {
        if (disposed) return;
        setLive(prev => prev?.identity === identity ? { ...prev, connected: true } : prev);
        void catchUp(cursor).then(() => { if (!disposed) schedule(); });
      });
      stream.addEventListener("lifecycle_event", event => {
        try {
          const ev = JSON.parse((event as MessageEvent).data) as ActivityEvent;
          if (ev && Number.isSafeInteger(ev.seq)) merge([ev]);
          schedule();
        } catch {
          // Ignore malformed frames; catchUp reconciles on the next connection.
        }
      });
      stream.addEventListener("workspace_changed", schedule);
      stream.onerror = () => setLive(prev => prev?.identity === identity ? { ...prev, connected: false } : prev);
    })();

    return () => {
      disposed = true;
      window.clearTimeout(timeout);
      stream?.close();
    };
  }, [identity, refresh]);

  const current = live && live.identity === identity ? live : undefined;
  return {
    data, error, refreshing, refresh, refreshActivity, updatedAt,
    events: current?.events ?? [], cursor: current?.cursor ?? 0,
    connected: !!current?.connected, lastEventAt: current?.lastEventAt,
    activity: current?.snapshot, identity,
  };
}
