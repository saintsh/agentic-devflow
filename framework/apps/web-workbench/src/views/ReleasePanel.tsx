import { useEffect, useState } from "react";
import type { RequirementView } from "../types";
import { useOperation } from "./DeliveryStatus";
import { ReleaseBuildPanel, type BuildView } from "./ReleaseBuildPanel";
import { RestoreRelease, type RestoreTarget, type DeviceView } from "./ReleaseDevicePanel";
import { EvidenceMatrix } from "../components/EvidenceMatrix";
import { versionEvidence } from "../lib/evidence";
import "./release-panel.css";

type Item = {
  reqId: string;
  module: string;
  title: string;
  blocked?: string;
  files: string[];
  owner: string;
  priority: string;
  candidateId?: string;
  dependsOn: string[];
};
type Attempt = {
  restore?: RestoreTarget;
  id: string;
  at: string;
  included: string[];
  deferred: string[];
  reason: string;
  status: string;
};
type Version = {
  version: string;
  snapshot: string;
  integrationHash?: string;
  build?: BuildView;
  device?: DeviceView;
  selection?: { kind: string; reason: string };
  planned: Item[];
  conflicts: string[];
  waves: string[][];
  message: string;
  status: string;
  latest?: {
    ticket: Attempt & { rollback: string; patch: string };
    receipt?: {
      proof: {
        status: string;
        tests: number;
        suites: number;
        treeHash: string;
        probes: { methods: string[] }[];
        ios: { sha256: string };
        android: { sha256: string };
      };
    };
  };
  history: Attempt[];
  blockers: string[];
  releaseNotes: string[];
};
type Props = {
  selectedVersion?: string;
  onSelectVersion?: (version: string) => void;
  onPublish: (version: string) => void; requirements: RequirementView[]; onRefresh: () => Promise<void>; select: (id: string) => void };
export function ReleasePanel(props: Props) {
  const [versions, setVersions] = useState<Version[]>(),
    [name, choose] = useState("");
  const [error, show] = useState(false);
  useEffect(() => {
    const ctl = new AbortController();
    fetch("/api/releases", { signal: ctl.signal, cache: "no-store" })
      .then(async (res) => {
        if (!res.ok) throw Error();
        const data = await res.json();
        if (!ctl.signal.aborted) {
          setVersions(data.versions);
          show(false);
        }
      })
      .catch(() => {
        if (!ctl.signal.aborted) show(true);
      });
    return () => ctl.abort();
  }, [props.requirements]);
  const selected = props.selectedVersion ?? name;
  const current = selected ? versions?.find(v => v.version === selected) : versions?.[0];
  return (
    <section className="card release-panel" aria-label="版本集成">
      <div className="release-head">
        <h3>版本集成</h3>
        {!!versions?.length && !error && (
          <select
            className="select"
            aria-label="集成版本"
            value={current?.version ?? ""}
            onChange={e => (props.onSelectVersion ?? choose)(e.target.value)}
          >
            {!current && <option value="" disabled>请选择有效版本</option>}
            {versions.map((v) => (
              <option key={v.version}>{v.version}</option>
            ))}
          </select>
        )}
        <span className="badge badge-amber">内部验证 · 不可发布</span>
      </div>
      {error ? (
        <p role="alert">无法复核版本记录，请刷新。</p>
      ) : !versions ? (
        <p role="status">正在核对封版记录…</p>
      ) : current ? (
        <Scope key={current.version + current.snapshot + (current.latest?.ticket.id ?? "")} view={current} {...props} />
      ) : selected ? (
        <p>未找到该版本的集成记录。请选择有效版本，或检查需求的版本计划。</p>
      ) : (
        <p>在需求驾驶舱的「版本计划」填写相同版本和负责人，然后在这里选择并行开发的需求。</p>
      )}
    </section>
  );
}
function Scope({ view: v, requirements, onRefresh, select, onPublish }: Props & { view: Version }) {
  const ticket = v.latest?.ticket,
    proof = v.latest?.receipt?.proof;
  const [include, set] = useState(() =>
    v.planned.filter((m) => !ticket || ticket.included.includes(m.reqId)).map((m) => m.reqId)
  );
  const [rid] = useState(() => crypto.randomUUID());
  const { busy, run, notice } = useOperation();
  const rows = v.planned.filter((m) => include.includes(m.reqId));
  const submit = (action: string, fields?: object) =>
    run(action, async () => {
      const res = await fetch("/api/releases", {
        method: "POST",
        redirect: "error",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action, version: v.version, snapshot: v.snapshot, include, ...fields }),
      });
      const result = await res.json();
      if (!res.ok) throw Error(result.error ?? "版本操作失败");
      await onRefresh();
    });
  const titles = (ids: string[]) =>
    ids.map((id) => v.planned.find((m) => m.reqId === id)?.title ?? id).join("、") || "无";
  const verified = v.status === "verified" && proof?.status === "verified";
  const selectionChanged = !!ticket && (include.length !== ticket.included.length || include.some(id => !ticket.included.includes(id)));
  const disabled = !!busy || !rows.length || rows.some((r) => !!r.blocked || !r.owner);
  return (
    <>
      <div className="release-head">
        <strong>{v.message}</strong>
        <span>
          计划 {v.planned.length} · 已选 {rows.length} · 本轮封版 {ticket?.included.length ?? 0} · 已通过集成回归{" "}
          {verified ? ticket!.included.length : 0}
        </span>
      </div>
      {notice}
      {v.planned.map((m) => {
        const task = requirements
          .find((r) => r.reqId === m.reqId)
          ?.cockpit?.tasks.find((t) => t.verifier === "native-jest");
        return (
          <div className="release-item" key={m.reqId}>
            <input
              type="checkbox"
              aria-label={"纳入 " + m.title}
              checked={include.includes(m.reqId)}
              onChange={(e) => set(e.target.checked ? [...include, m.reqId] : include.filter((id) => id !== m.reqId))}
            />
            <div>
              <button className="release-link" onClick={() => select(m.reqId)}>
                {m.title}
              </button>
              <small>
                {m.priority} · {m.owner || "未指定负责人"} · {m.module} · {m.reqId}
                {m.dependsOn.length ? " · 依赖 " + titles(m.dependsOn) : ""}
              </small>
            </div>
            <span className={"badge " + (m.candidateId && !m.blocked ? "badge-green" : "badge-neutral")}>
              {m.blocked ??
                (m.candidateId
                  ? "候选 " + m.candidateId.slice(-8)
                  : task?.summary ?? task?.error ?? (task ? "执行中" : "待开发"))}
            </span>
          </div>
        );
      })}
      {v.conflicts.map((c) => (
        <p key={c} role="alert">
          {c}
        </p>
      ))}
      <div className="release-head">
        <button
          className="btn btn-sm"
          disabled={disabled || rows.every((m) => m.candidateId)}
          onClick={() => void submit("develop")}
        >
          并行开发就绪需求
        </button>
        <small>同一基线 · 最多 4 个任务并发 · 不写入业务工作区</small>
      </div>
      <details>
        <summary>冻结所选候选{ticket ? "并创建新一轮" : ""}</summary>
        <form
          onSubmit={(e) => {
            e.preventDefault();
            const data = new FormData(e.currentTarget);
            void submit("freeze", {
              requestId: rid,
              previous: ticket?.id ?? null,
              reason: data.get("reason"),
              rollback: data.get("rollback"),
            });
          }}
        >
          <label>
            范围与变更原因
            <input className="input" name="reason" required maxLength={256} />
          </label>
          <label>
            恢复预案
            <input className="input" name="rollback" required maxLength={256} />
          </label>
          <button className="btn btn-sm" disabled={disabled || rows.some((m) => !m.candidateId)}>
            确认封版
          </button>
        </form>
      </details>
      {ticket && (
        <div className="release-result">
          <strong>本轮 {ticket.id}</strong>
          {v.selection?.kind === "restore" && <p>已恢复历史版本 · {v.selection.reason}</p>}
          {verified && (
            <p>
              {proof!.suites} 组套件 · {proof!.tests} 项集成回归 · {proof!.probes.flatMap((p) => p.methods).length}{" "}
              项跨需求用例 ·{" "}
              <a href={"/api/releases/" + ticket.id + "/manifest"} download={ticket.id + ".json"}>
                下载集成清单
              </a>
            </p>
          )}
          <p>
            版本内容 · {v.releaseNotes.join("、")}
            <br />
            顺延 · {titles(ticket.deferred)}
          </p>
          {selectionChanged ? <p role="status">所选范围与本轮封版不同。以下原包证据仅适用于已封版成员。</p> :
            <EvidenceMatrix label="封版原包证据" rows={versionEvidence(!!(verified && v.integrationHash), v.build, v.device)} />}
          {verified && v.integrationHash && v.build && (
            <ReleaseBuildPanel
              releaseId={ticket.id}
              integrationHash={v.integrationHash}
              build={v.build}
              device={v.device}
              selectionChanged={selectionChanged}
              onRefresh={onRefresh}
            />
          )}
          {verified && v.build?.packagesVerified && (
            <button className="btn btn-secondary btn-sm" onClick={() => onPublish(v.version)}>在发布守卫核对已封版原包</button>
          )}
          <details>
            <summary>产物摘要与版本记录</summary>
            <p>恢复预案 · {ticket.rollback}</p>
            {verified && (
              <code>
                源码树 {proof!.treeHash}
                <br />
                iOS JS {proof!.ios.sha256}
                <br />
                Android JS {proof!.android.sha256}
              </code>
            )}
            {v.history.map((a) => (
              <div key={a.id}>
                <p>
                  <a href={"/api/releases/" + a.id} target="_blank" rel="noreferrer">
                    {a.id}
                  </a>{" "}
                  · {a.reason} · 纳入 {a.included.length} 项 · 顺延 {a.deferred.length} 项
                </p>
                {a.restore && (
                  <RestoreRelease target={a.restore} id={a.id} items={titles(a.included)} onRefresh={onRefresh} />
                )}
              </div>
            ))}
          </details>
        </div>
      )}
      <p>{v.blockers.join(" · ")}</p>
    </>
  );
}
