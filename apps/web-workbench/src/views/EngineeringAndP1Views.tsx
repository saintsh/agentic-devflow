import { useConfirm } from "../components/Feedback";
import { useState } from "react";
import type {
  BenchmarkResponse,
  ReleaseOverviewResponse,
  RoiResponse,
} from "../types";

export function RoiAndMemoryView(props: {
  roi: RoiResponse | null;
  benchmark: BenchmarkResponse | null;
  onRunBenchmark: () => Promise<void>;
}) {
  const [busy, setBusy] = useState<string | null>(null);

  return (
    <div>
      <div className="page-head">
        <div>
          <h2>运行效能与工程知识</h2>
          <p>以下按执行次数统计，工时和成本为估算值。</p>
        </div>
      </div>

      <div className="grid-4">
        <div className="stat-card">
          <span className="badge badge-green">单次运行自主处理比例</span>
          <div className="stat-value">{props.roi?.metrics.totalRuns ? props.roi.metrics.autonomousResolutionRatePct + "%" : "—"}</div>
          <div className="stat-label">
            策略允许直接交付或送验（L4 {props.roi?.metrics.l4ZeroTouchCount ?? 0} + L3 {props.roi?.metrics.l3QaDirectCount ?? 0}）
          </div>
        </div>
        <div className="stat-card">
          <span className="badge badge-indigo">研发工时收益 / API 成本</span>
          <div className="stat-value">
            {props.roi?.metrics.estimatedSavedDevHours ?? 0}h / ${props.roi?.metrics.estimatedApiCostUsd ?? 0}
          </div>
          <div className="stat-label">
            跨 CLI 救回 {props.roi?.metrics.fallbackRecoveredCount ?? 0} 次
          </div>
        </div>
        <div className="stat-card">
          <span className="badge badge-purple">历史修复笔记</span>
          <div className="stat-value">{props.roi?.metrics.distilledPitfallsCount ?? 0}</div>
          <div className="stat-label">仅供人工查阅，未核对当前版本和适用范围</div>
        </div>
        <div className="stat-card">
          <span className="badge badge-neutral">上下文图谱节点</span>
          <div className="stat-value">{props.roi?.metrics.contextNodesCount ?? 0}</div>
          <div className="stat-label">关联 PRD · Figma · 模块 · 缺陷 · 修复轨迹</div>
        </div>
      </div>

      <div className="grid-2">
        <div className="card">
          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 10, marginBottom: 10 }}>
            <h3 className="card-title" style={{ margin: 0 }}>历史修复笔记 · 待核实</h3>
          </div>
          {(props.roi?.pitfalls ?? []).map((p) => (
            <div
              key={p.pitfallId}
              style={{
                padding: 12,
                marginBottom: 8,
                borderRadius: 10,
                background: "var(--surface-subtle)",
                border: "1px solid var(--border)",
              }}
            >
              <div style={{ display: "flex", justifyContent: "space-between", gap: 8, marginBottom: 4 }}>
                <strong style={{ fontSize: 13 }}>{p.title}</strong>
                <span className="badge badge-purple">{p.platforms.join("/")}</span>
              </div>
              <div style={{ fontSize: 12, color: "var(--text-secondary)" }}>{p.rootCauseRule}</div>
            </div>
          ))}
        </div>

        <div className="card">
          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 10, marginBottom: 10 }}>
            <h3 className="card-title" style={{ margin: 0 }}>Mobile Agent CLI 黄金跑分榜</h3>
            <button
              className="btn btn-sm"
              disabled={busy !== null}
              onClick={async () => {
                setBusy("bench");
                try {
                  await props.onRunBenchmark();
                } finally {
                  setBusy(null);
                }
              }}
            >
              {busy === "bench" ? "跑分中..." : "运行 6 场景 KMP 评测"}
            </button>
          </div>
          {props.benchmark ? (
            <table className="data-table">
              <thead>
                <tr>
                  <th>排名</th>
                  <th>引擎</th>
                  <th>通过率</th>
                  <th>防刷分</th>
                  <th>单均成本</th>
                </tr>
              </thead>
              <tbody>
                {props.benchmark.leaderboard.map((row, idx) => (
                  <tr key={row.contestant}>
                    <td>#{idx + 1}</td>
                    <td><strong>{row.contestant}</strong></td>
                    <td>
                      <span className={row.passRatePct === 100 ? "badge badge-green" : "badge badge-amber"}>
                        {row.passRatePct}% ({row.passedCases}/{row.totalCases})
                      </span>
                    </td>
                    <td>{row.antiHackCompliancePct}%</td>
                    <td>${row.estimatedAvgCostUsd.toFixed(2)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          ) : (
            <p className="card-desc">
              点击右上角按钮横向对比 Triad 铁三角 vs 单一 Claude Code / Codex CLI / Gemini CLI 在 Android / iOS / HarmonyOS 缺陷集上的表现。
            </p>
          )}
        </div>
      </div>
    </div>
  );
}

export function P1ReleaseView(props: {
  releaseData: ReleaseOverviewResponse | null;
  onStartCanary: () => Promise<void>;
  onStepCanary: (mode: "healthy" | "p0_crash_spike") => Promise<string | null>;
  onApproveProd: () => Promise<void>;
  onReviewFeedback?: () => void;
  onPreviewFeedback: (title: string, prd: string) => void;
}) {
  const [busy, setBusy] = useState(false);
  const [hotfixId, setHotfixId] = useState<string | null>(null);
  const active = props.releaseData?.rollouts[0];
  const confirm = useConfirm(JSON.stringify([active?.rolloutId,active?.stagePct,active?.status]));
  const finished = active?.status === "HALTED_AUTONOMOUSLY" || active?.status === "COMPLETED";
  const awaiting = active?.status === "AWAITING_PROD_APPROVAL";
  const stages = [1,5,20,100];
  const next = stages.find(stage => stage > (active?.stagePct ?? 0));
  const stepLabel = next === 100 ? "核验 20% 并申请全量审批" : "推进到 " + next + "%";
  const status = awaiting ? "等待全量审批" : active?.status === "COMPLETED" ? "已完成" :
    active?.status === "HALTED_AUTONOMOUSLY" ? "已熔断" : "观测中";
  const checks = props.releaseData?.gateReport.findings ?? [];
  const platforms = [...new Set(checks.map(c => c.platform))];
  const act = (label:string, run:()=>Promise<unknown>, danger = false) => confirm.ask({
    title: label + "？", body: "本地演练 · " + active?.version + " · 当前 " + active?.stagePct + "% · " + active?.rolloutId,
    tone:danger ? "danger":"primary", confirmLabel:label, onConfirm: async () => {
      setBusy(true);
      try { await run(); } finally { setBusy(false); }
    },
  });
  return (
    <div>
      {confirm.element}
      <div className="wb-title">
        <div><h1>发布与线上监控</h1><p>独立的本地演练。演练进度与计划版本分开记录，不会触发正式发布。</p></div>
        <span className="badge badge-purple">发布演示 · {active?.version || "模拟数据"}</span>
      </div>
      <div className="flow-release">
        <div className="card">
          <div className="flow-between">
            <div>
              <small>当前灰度版本 · {active?.version || "未创建"}</small>
              <h3 className="card-title">{active ? "当前灰度 " + active.stagePct + "%" +
                (next && !finished && !awaiting ? " → 下一阶段 " + next + "%" : " · " + status) : "渐进式灰度"}</h3>
            </div>
            <button
              className="btn btn-secondary btn-sm"
              disabled={busy}
              onClick={async () => {
                setBusy(true);
                try {
                  await props.onStartCanary();
                } finally {
                  setBusy(false);
                }
              }}
            >
              + 新建演示灰度版本
            </button>
          </div>
          {active && (
            <>
              <div className="flow-between"><span>{active.platforms.join(" / ")} · {status}</span></div>
              <div className="flow-ramp">
                {stages.map((pct,index) => <div key={pct} aria-current={pct === active.stagePct ? "step" : undefined}
                  data-passed={pct < active.stagePct || active.status === "COMPLETED"}>
                  <span>{["内部灰度","小流量","扩大灰度","全量"][index]}</span>
                  <strong>{pct}%</strong><small>{pct < active.stagePct ? "已通过" :
                    pct > active.stagePct ? "未开始" : status}</small>
                </div>)}
              </div>
              <div className="wb-line">
                {next && !finished && !awaiting && <button className="btn btn-sm" disabled={busy}
                  onClick={() => act(stepLabel, () => props.onStepCanary("healthy"))}>{stepLabel}</button>}
                {!finished && !awaiting && <button className="btn btn-danger-soft btn-sm" disabled={busy}
                  onClick={() => act("模拟 P0 熔断与热修", async () => {
                    const runId = await props.onStepCanary("p0_crash_spike");
                    if (runId) setHotfixId(runId);
                  },true)}>模拟 P0 熔断与热修</button>}
                {awaiting && <button className="btn btn-success btn-sm" disabled={busy}
                  onClick={() => act("模拟批准 100% 全量",props.onApproveProd)}>模拟批准 100% 全量</button>}
              </div>
              {hotfixId && (
                <div style={{ padding: 10, borderRadius: 8, background: "var(--green-soft)", color: "var(--green-ink)", fontSize: 12, marginBottom: 10 }}>
                  已自动触发热修闭环并生成证据卡：{hotfixId}
                </div>
              )}
              <details className="flow-release-log"><summary>灰度活动 · {active.actionsLog.length} 条</summary>
                {active.actionsLog.slice().reverse().map((l, i) => <p key={i}>
                  <time>{new Date(l.timestamp).toLocaleString()}</time> · <b>{l.action}</b>　{l.reason}
                </p>)}
              </details>
            </>
          )}
        </div>

        <div className="card">
          <div className="flow-between">
            <h3 className="card-title">发版门禁 · {props.releaseData?.gateReport.version}</h3>
            <span className={props.releaseData?.gateReport.passed ? "badge badge-green" : "badge badge-red"}>
              {props.releaseData?.gateReport.passed ? "演示门禁通过" : "演示阻断"}
            </span>
          </div>
          {platforms.map(platform => {
            const items = checks.filter(c => c.platform === platform);
            const passed = items.filter(c => c.passed).length;
            return <details key={platform} open={passed < items.length} className="flow-release-log">
              <summary>{platform} · {passed} / {items.length} 通过</summary>
              {items.map((f,i) => <p key={i}>
                <span className={f.passed ? "badge badge-green" : "badge badge-red"}>{f.gate}</span>　{f.message}
              </p>)}
            </details>;
          })}
        </div>
      </div>

      <div className="card">
        {props.onReviewFeedback ? <>
          <h3 className="card-title">用户反馈治理</h3>
          <button className="btn btn-secondary" onClick={props.onReviewFeedback}>查看需求与缺陷草稿</button>
        </> : <>
        <h3 className="card-title">商店反馈聚类（演示数据）</h3>
        <div className="grid-3">
          {(props.releaseData?.feedbackClusters ?? []).map((c) => (
            <div key={c.clusterId} style={{ padding: 14, borderRadius: 12, background: "var(--surface-subtle)", border: "1px solid var(--border)" }}>
              <div style={{ display: "flex", justifyContent: "space-between", marginBottom: 6 }}>
                <span className="badge badge-amber">{c.suggestedPriority} · {c.ticketCount} 条 · ★{c.avgRating}</span>
                <span className="badge badge-purple">{c.platforms.join("/")}</span>
              </div>
              <strong style={{ fontSize: 14, display: "block", marginBottom: 6 }}>{c.theme}</strong>
              <div style={{ fontSize: 12, color: "var(--muted)", marginBottom: 10 }}>
                {c.sampleQuotes.join(" / ")}
              </div>
              <button
                className="btn btn-secondary btn-sm"
                onClick={() =>
                  props.onPreviewFeedback(
                    c.proposedSpecTitle,
                    `## 来源：多商店用户反馈聚类 (${c.theme})\n${c.sampleQuotes.join("\n")}`,
                  )
                }
              >
                核对并导入需求 →
              </button>
            </div>
          ))}
        </div>
        </>}
      </div>
    </div>
  );
}
