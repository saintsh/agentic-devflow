import { useEffect, useState } from "react";
import type {
  RoutingReport,
  RoutingAttempt,
  RoutingTotals,
  TierDecision,
  Tier,
  RoutingRisk,
} from "../../../../packages/core-types/src/model-routing";
import "./delivery-benefit.css";
import "./model-routing.css";

const filters = { all: "全部需求", simple: "简单", medium: "中等", complex: "复杂", matched: "四组均首交通过" };
const reason: Record<TierDecision["reason"], string> = {
  "too-few": "样本不足，保留基准",
  quality: "无配置达到质量门槛",
  incomplete: "存在缺证、异常或人工介入",
  reference: "保留基准",
  qualified: "满足调度条件",
};
const tierOf = (r: RoutingRisk): Tier =>
  r.asynchronousLifecycle ? "complex" : r.crossRequestIdentity ? "medium" : "simple";
const number = (value: number | null) => (value === null ? "—" : value.toLocaleString("zh-CN"));
const seconds = (time: number | null, n = 1) => (time === null ? "—" : (time / n / 1000).toFixed(1) + " 秒");
const first = (a: RoutingAttempt) => a.result === "review" && !a.calibration && !a.interventions;
const outcome = (a: RoutingAttempt) =>
  first(a)
    ? "通过"
    : a.interventions
    ? "人工介入"
    : a.result === "review"
    ? "校准后通过"
    : a.result === "execution"
    ? "执行异常"
    : a.result === "blocked"
    ? "未通过"
    : "缺证";

function Metrics({ rows }: { rows: RoutingTotals[] }) {
  const maximum = Math.max(1, ...rows.map((r) => r.total ?? 0));
  return (
    <div className="mr-box">
      <table aria-label="模型交付指标">
        <thead>
          <tr>
            <th>模型 / 推理预算</th>
            <th>首次通过</th>
            <th>总 Token</th>
            <th>平均交付</th>
            <th>交付中位数</th>
            <th>平均生成</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((r) => (
            <tr key={r.arm}>
              <th scope="row">
                {r.model} <small>{r.effort}</small>
              </th>
              <td data-label="首次通过">
                <b>
                  {r.passed}/{r.count}
                </b>{" "}
                · {((100 * r.passed) / r.count).toFixed(1)}%
              </td>
              <td data-label="总 Token">
                <span>{number(r.total)}</span>
                <i style={{ width: (100 * (r.total ?? 0)) / maximum + "%" }} />
              </td>
              <td data-label="平均交付">{seconds(r.elapsedMs, r.count)}</td>
              <td data-label="交付中位数">{seconds(r.medianMs)}</td>
              <td data-label="平均生成">{seconds(r.agentMs, r.count)}</td>
            </tr>
          ))}
        </tbody>
      </table>
      <details>
        <summary>查看缓存、输出与计量覆盖</summary>
        {rows.map((r) => (
          <p key={r.arm}>
            <b>{r.arm}</b>　计量 {r.metered}/{r.count} · 输入 {number(r.input)}（含缓存 {number(r.cached)}） · 输出{" "}
            {number(r.output)} · 非缓存输入加输出 {number(r.uncached)} · 人工介入 {r.interventions} 次
          </p>
        ))}
      </details>
    </div>
  );
}
export function ModelRoutingView() {
  const [filter, setFilter] = useState<keyof typeof filters>("all");
  const [report, setReport] = useState<RoutingReport>();
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    const ac = new AbortController();
    void fetch("/api/model-routing", { signal: ac.signal, cache: "no-store" })
      .then((r) => {
        if (!r.ok) throw Error();
        return r.json();
      })
      .then(setReport)
      .catch(() => {
        if (!ac.signal.aborted) setFailed(true);
      });
    return () => ac.abort();
  }, []);
  if (failed) return <p role="alert">无法读取调度档案，请核对本机归档。</p>;
  if (!report) return <p role="status">正在核对四组结果…</p>;
  const { batch: b, totals, decisions } = report;
  const members = b.members.filter(
    (m) => filter === "all" || (filter === "matched" ? m.attempts.every(first) : tierOf(m.risk) === filter)
  );
  const rows =
    filter === "all" ? totals : filter === "matched" ? report.matched : decisions.find((d) => d.tier === filter)!.rows;
  return (
    <section className="delivery-benefit model-routing" aria-label="模型调度">
      <header>
        <h1>模型与推理预算对交付的影响</h1>
        <p>
          {b.cli} · Reference {b.head.slice(0, 10)} · {b.members.length} 个需求 · {b.members.length * 4} 次派发 · 无设备验收
        </p>
      </header>
      <nav aria-label="需求复杂度">
        {(Object.keys(filters) as (keyof typeof filters)[]).map((k) => (
          <button type="button" key={k} onClick={() => setFilter(k)} aria-pressed={filter === k}>
            {filters[k]}
          </button>
        ))}
      </nav>
      {rows.length ? <Metrics rows={rows} /> : <p role="status">本批没有四组均首次通过的需求。</p>}
      <p>
        交付从创建任务计到终态，含验收与工程复建。失败也计入耗时，可切换至四组均首交通过的需求。总 Token
        为输入加输出，含缓存，缺证显示 —。
      </p>
      <h2>各档调度建议</h2>
      <div className="mr-decisions">
        {decisions.map((d) => (
          <article key={d.tier} data-active={filter === d.tier}>
            <small>
              {filters[d.tier]} · {d.rows[0]?.count} 题
            </small>
            <p>
              候选 <b>{d.candidate ?? "暂无"}</b>
            </p>
            <p>
              策略选择 <b>{d.selected}</b>
            </p>
            <small>{reason[d.reason]}</small>
          </article>
        ))}
      </div>
      <p>
        每档至少 {report.minimum} 题，首次通过率达到 {report.quality}%，保住基准 {report.reference}{" "}
        已通过的每一题。优先保障质量，再比较非缓存输入加输出。查看报告不会切换模型。
      </p>
      <h2>逐项回执 · {members.length} 题</h2>
      <div className="mr-box">
        {members.map((m) => (
          <details key={m.module} className="mr-entry">
            <summary>
              {filters[tierOf(m.risk)]} · {m.title} <small>{m.attempts.filter(first).length}/4 通过</small>
            </summary>
            <p>
              {m.module} · 提示词 {m.prompt.slice(0, 12)} · 验收 {m.contract.slice(0, 12)}
            </p>
            {m.attempts.map((a) => (
              <p key={a.arm}>
                <b>
                  {a.period} · {a.arm}
                </b>
                　{outcome(a)} · {number(a.usage ? a.usage.input + a.usage.output : null)} Token ·{" "}
                {seconds(Date.parse(a.finished) - Date.parse(a.started))} · 复建用例 {a.testsRebuilt} · 回执{" "}
                {a.receipt.slice(0, 12)}
              </p>
            ))}
          </details>
        ))}
      </div>
      <footer>
        冻结 {b.frozen.slice(0, 12)} · 封存 {b.seal.slice(0, 12)} · 按本机 CLI 请求参数分组，
        {totals.reduce((t, r) => t + r.observed, 0)} 次会话回传模型名。Token 无法直接换算为费用。
      </footer>
    </section>
  );
}
