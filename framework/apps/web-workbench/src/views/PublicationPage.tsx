import { useEffect, useState } from "react";
import type { PublicationView, PublicationCommand } from "../../../../packages/core-types/src/publication";
import type { RequirementView } from "../types";
import { useOperation } from "./DeliveryStatus";
import { LocalCanaryPanel } from "./LocalCanaryPanel";
import "./publication.css";

type Version = {
  version: string;
  latest?: { ticket: { id: string } };
  message: string;
  blockers: string[];
  releaseNotes: string[];
};
type Props = { initialVersion: string; onVersionChange?: (version: string) => void; requirements: RequirementView[]; back: () => void };
const labels = {
  pending: "待确认",
  approved: "待执行",
  rejected: "已驳回",
  running: "等待恢复",
  completed: "演练完成",
};
const url = (id: string) => "/api/releases/" + id + "/publication";
const short = (v: string) => v.slice(0, 10) + "…" + v.slice(-6);

export function PublicationPage({ initialVersion, onVersionChange, requirements, back }: Props) {
  const [name, choose] = useState(initialVersion),
    [reload, refresh] = useState(0);
  const [data, set] = useState<{ versions: Version[]; current?: Version; state?: PublicationView; message?: string }>();
  useEffect(() => {
    const ctl = new AbortController();
    const get = async (path: string) => {
      const r = await fetch(path, { signal: ctl.signal, redirect: "error" });
      const body = await r.json();
      if (!r.ok) throw Error(body.error ?? "版本复核失败");
      return body;
    };
    async function load() {
      let versions: Version[] = [],
        current: Version | undefined;
      try {
        versions = (await get("/api/releases")).versions;
        current =
          versions.find((v) => v.version === name) ??
          (name ? undefined : versions.find((v) => v.latest) ?? versions[0]);
        const state = current?.latest ? await get(url(current.latest.ticket.id)) : undefined;
        if (!ctl.signal.aborted) set({ versions, current, state });
      } catch (e) {
        if (!ctl.signal.aborted) set({ versions, current, message: e instanceof Error ? e.message : "无法复核归档" });
      }
    }
    void load();
    return () => ctl.abort();
  }, [requirements, name, reload]);
  const current = data?.current;
  return (
    <section className="publication" aria-label="发布守卫">
      <div className="page-head">
        <div>
          <h2>发布守卫</h2>
          <p>核对版本原包，记录本地演练决定与双端回执。</p>
        </div>
        <div className="pub-row">
          {!!data?.versions.length && (
            <select
              className="select"
              aria-label="选择发布版本"
              value={current?.version ?? ""}
              onChange={(e) => {
                choose(e.target.value);
                onVersionChange?.(e.target.value);
                set(undefined);
              }}
            >
              {!current && (
                <option disabled value="">
                  选择版本
                </option>
              )}
              {data.versions.map((v) => (
                <option key={v.version}>{v.version}</option>
              ))}
            </select>
          )}
          <button
            className="btn btn-secondary"
            onClick={() => {
              set(undefined);
              refresh((i) => i + 1);
            }}
          >
            重新核对
          </button>
        </div>
      </div>
      {!data ? (
        <p role="status">正在复核版本、构建与双端原包…</p>
      ) : data.state && current ? (
        <Publication
          key={data.state.manifestHash + data.state.task?.id}
          view={data.state}
          notes={current.releaseNotes}
          reload={() => refresh((i) => i + 1)}
        />
      ) : (
        <div className="card">
          <h3 className="card-title">{current?.message ?? (name ? "请重新选择当前版本" : "等待封版")}</h3>
          {data.message && <p role="alert">{data.message}</p>}
          {current?.blockers.map((b) => (
            <p key={b}>{b}</p>
          ))}
          {current?.latest && (
            <a href={url(current.latest.ticket.id) + "-history"} download>
              下载历史演练记录
            </a>
          )}
        </div>
      )}
      <button className="btn btn-secondary btn-sm" onClick={back}>
        返回版本集成
      </button>
    </section>
  );
}

function Publication({ view, notes, reload }: { view: PublicationView; notes: string[]; reload: () => void }) {
  const { task, manifest: m, manifestHash, conflicts, history } = view;
  const { version, appVersion, buildId, destination } = m;
  const { busy, run, notice } = useOperation();
  const [reason, explain] = useState(""),
    [confirmed, confirm] = useState(false);
  const post = (action: PublicationCommand["action"]) =>
    run(action, async () => {
      const selected = { version, appVersion, buildId, destination, manifestHash };
      const body: PublicationCommand =
        action === "prepare"
          ? { ...selected, action, previousTaskId: task?.id ?? null }
          : action === "approve"
          ? { ...selected, action, taskId: task!.id, reason, confirmLocalOnly: true }
          : action === "reject"
          ? { ...selected, action, taskId: task!.id, reason }
          : { ...selected, action, taskId: task!.id };
      try {
        const res = await fetch(url(m.releaseId), {
          method: "POST",
          redirect: "error",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(body),
        });
        if (!res.ok)
          throw Error(res.status >= 500 ? "执行中断，请复核已保存的回执。" : (await res.json()).error ?? "提交失败");
      } finally {
        reload();
      }
    });
  const receipts = task?.receipts ?? [];
  const disabled = !!busy;
  return (
    <>
      <div className="card pub-main">
        <div className="pub-row pub-between">
          <div>
            <div className="pub-row">
              <strong>{version}</strong>
              <span className="badge badge-indigo">仅本地演练</span>
            </div>
            <p>
              应用版本 {appVersion}　构建号 {buildId}　含 {m.members.length} 项需求
            </p>
          </div>
          <a href={"/api/releases/" + m.releaseId + "/delivery"} download>
            下载交付清单
          </a>
        </div>
        <ul>
          {notes.map((note, i) => (
            <li key={i}>{note}</li>
          ))}
        </ul>
        <div className="pub-packages">
          {m.packages.map((p) => {
            const result = receipts.find((r) => r.platform === p.platform);
            return (
              <article key={p.platform}>
                <div className="pub-row pub-between">
                  <b>{p.platform === "android" ? "Android · APK" : "iOS · IPA"}</b>
                  <span className={result ? "badge badge-green" : "badge badge-neutral"}>
                    {result ? "已记录回执" : "原包已核验"}
                  </span>
                </div>
                <p>
                  {p.appId} · {(p.size / 1048576).toFixed(1)} MiB
                </p>
                <div>{p.channel}</div>
                <p>
                  SHA-256　<code>{short(p.artifactSha256)}</code>
                </p>
                <details>
                  <summary>包摘要与签名</summary>
                  <p>
                    原包 <code>{p.artifactSha256}</code>
                  </p>
                  <p>
                    签名 <code>{p.signingIdentity}</code>
                  </p>
                  <p>
                    内置 JS <code>{p.embeddedSha256}</code>
                  </p>
                  {result && (
                    <p>
                      本地回执 <code>{result.slot}</code>
                      <br />
                      {new Date(result.at).toLocaleString()}
                    </p>
                  )}
                </details>
              </article>
            );
          })}
        </div>
        <details>
          <summary>查看验收与版本依据</summary>
          <p>
            清单 <code>{manifestHash}</code>
          </p>
          <p>
            构建回执 <code>{m.buildReceiptHash}</code>
          </p>
          <p>
            验收轮次 <code>{m.deviceAttemptId}</code> · {m.deviceVerified ? "运行已验证" : "仅原包预检"}
          </p>
        </details>
      </div>
      <div className="pub-grid">
        <div className="card">
          <div className="pub-row pub-between">
            <h3 className="card-title">本地演练</h3>
            <span role="status" className="badge badge-indigo">
              {busy ? "正在复核…" : conflicts.length ? "重复构建" : task ? labels[task.status] : "待创建"}
            </span>
          </div>
          <p>
            目标 <code>{destination}</code> · {receipts.length} / 2 份回执
          </p>
          <p>仅校验本机归档，不上传、不安装、不触发外部发布。</p>
          {notice}
          {task?.decision && (
            <p>
              {task.decision.actor} · {task.decision.approved ? "确认" : "驳回"} · {task.decision.reason}
            </p>
          )}
          {conflicts.length ? (
            <p role="alert">已有其他任务登记此构建，请查阅历史记录。</p>
          ) : !task || task.status === "rejected" ? (
            <button className="btn" disabled={disabled} onClick={() => post("prepare")}>
              {task ? "重新创建演练" : "创建演练任务"}
            </button>
          ) : task.status === "pending" ? (
            <div className="pub-review">
              <label>
                决定理由
                <input className="input" value={reason} maxLength={256} onChange={(e) => explain(e.target.value)} />
              </label>
              <label>
                <input type="checkbox" checked={confirmed} onChange={(e) => confirm(e.target.checked)} /> 已核对{" "}
                {appVersion}（{buildId}）和双端签名，仅批准本地演练
              </label>
              <div className="pub-row">
                <button
                  className="btn"
                  disabled={disabled || !confirmed || !reason.trim()}
                  onClick={() => post("approve")}
                >
                  确认演练
                </button>
                <button
                  className="btn btn-secondary"
                  disabled={disabled || !reason.trim()}
                  onClick={() => post("reject")}
                >
                  驳回
                </button>
              </div>
            </div>
          ) : task.status === "completed" ? (
            <p>
              演练回执 <code>{task.receiptHash}</code>
            </p>
          ) : (
            <button className="btn" disabled={disabled} onClick={() => post("execute")}>
              {task.status === "running" ? "恢复演练" : "执行本地演练"}
            </button>
          )}
        </div>
        <aside className="card">
          <span className="badge badge-amber">正式发布已阻断</span>
          <ul>
            {m.productionBlockers.map((b) => (
              <li key={b}>{b}</li>
            ))}
          </ul>
        </aside>
      </div>
      {task?.status === "completed" && task.receiptHash && !conflicts.length && (
        <LocalCanaryPanel key={task.receiptHash} publication={view} />
      )}
      {!!history.length && (
        <div className="card">
          <div className="pub-row pub-between">
            <h3 className="card-title">演练记录</h3>
            <a href={url(m.releaseId) + "-history"} download>
              下载演练记录
            </a>
          </div>
          {history.map((h) => (
            <p key={h.id}>
              <code>{short(h.id)}</code> · {new Date(h.requested.at).toLocaleString()} · {labels[h.status]}
              {h.manifestHash !== manifestHash ? " · 历史清单，批准已失效" : ""}
            </p>
          ))}
        </div>
      )}
    </>
  );
}
