import { useEffect, useState } from "react";
import type { TeamCycleView as Report } from "../../../../packages/core-types/src/team-cycle";
import "./team-cycle.css";
const pct = (v: number | null) => (v === null ? "无法估计" : (v * 100).toFixed(1) + "%");
const n = (v: number | null) => (v === null ? "待补证" : Math.round(v).toLocaleString("zh-CN"));
const duration = (v: number | null) =>
  v === null ? "—" : Math.floor(v / 60000) + " 分 " + Math.floor((v % 60000) / 1000) + " 秒";
const stages = {
  queue: "排队",
  generation: "生成",
  public: "公开验收",
  target: "目标环境",
  independent: "独立验收",
  rebuild: "工程复建",
  receipt: "回执",
};
const states = { pass: "通过", unknown: "待核对", escaped: "交付后发现", blocked: "交付前拦截" };
const filters = { all: "全部", blocked: "未首过", manual: "人工介入", escaped: "缺陷逃逸", unknown: "待核对" };
export function TeamCycleView() {
  const [data, setData] = useState<Report | null>(),
    [filter, setFilter] = useState<keyof typeof filters>("all"),
    [query, setQuery] = useState("");
  useEffect(() => {
    const controller = new AbortController();
    fetch("/api/team-cycle", { signal: controller.signal, cache: "no-store" })
      .then(async (r) => {
        if (!r.ok) throw Error();
        return r.json() as Promise<Report>;
      })
      .then(setData)
      .catch(() => {
        if (!controller.signal.aborted) setData(null);
      });
    return () => controller.abort();
  }, []);
  if (!data) return <p role="status">{data === null ? "未能读取批次，请核对本地归档。" : "正在核对交付证据…"}</p>;
  const rows = data.rows.filter(
    (r) =>
      [r.title, r.module, r.id].join(" ").toLowerCase().includes(query.trim().toLowerCase()) &&
      (filter === "all" ||
        (filter === "blocked" && !r.first) ||
        (filter === "manual" && r.interventions > 0) ||
        filter === r.review)
  );
  const isolated = data.identity === "isolated";
  return (
    <section className="team-cycle" data-testid="team-cycle">
      <header>
        <span>
          {data.id}　·　{isolated ? "隔离身份演练" : "企业团队"}　·　
          {data.window === "post-handoff-replay" ? "签收后独立回放" : "团队观察窗口"}
        </span>
        <h1>团队交付批次</h1>
        <p>
          工程交付 {data.delivered} 项，已签收 {data.received} 项。
          {isolated ? "演练签收不计入人工介入，真实员工签收耗时未测。" : "签收与研发接管分别统计。"}统计截至{" "}
          {new Date(data.observedThrough).toLocaleString("zh-CN")}。
        </p>
      </header>
      <div className="cycle-numbers">
        {[
          ["首次通过率", pct(data.first / data.planned), data.first + " / " + data.planned + " 项" + (data.verdict ? " · 目标 " + data.verdict.goal.firstPassBps/100 + "% · " + (data.verdict.meetsTarget ? "达标" : "未达标") : "")],
          ["人工介入", n(data.interventions) + " 次", "审批、接管及人工修改"],
          [
            "批次实耗",
            duration(data.elapsedMs),
            "任务中位数 " + duration(data.medianJobMs) + " · P90 " + duration(data.p90JobMs),
          ],
          ["每次成功 Token", n(data.tokensPerFirst), "累计 " + n(data.tokens) + "，含失败消耗"],
          [
            "交付后发现缺陷的需求",
            pct(data.affectedDeliveryRate),
            data.escapedDeliveries + " 项受影响，已复核 " + data.completedReviews + " / " + data.delivered + " 项",
          ],
          [
            "缺陷逃逸率",
            pct(data.defectEscapeRate),
            "交付前 " + data.before + " 个 · 交付后 " + data.escaped + " 个 · 待核对 " + data.unknown + " 项",
          ],
        ].map(([k, v, h]) => (
          <div key={k}>
            <span>{k}</span>
            <strong>{v}</strong>
            <small>{h}</small>
          </div>
        ))}
      </div>
      <p>
        缺陷逃逸率按交付后确认的缺陷数除以全部确认缺陷数计算。观察不完整或没有确认缺陷时无法估计。
        {data.window === "post-handoff-replay" ? "回放范围仅限预留用例，未覆盖线上运行。" : ""}
      </p>
      <div className="cycle-select">
        <div>
          {(Object.keys(filters) as (keyof typeof filters)[]).map((k) => (
            <button key={k} type="button" aria-pressed={k === filter} onClick={() => setFilter(k)}>
              {filters[k]}
            </button>
          ))}
        </div>
        <input
          type="search"
          value={query}
          aria-label="按需求或模块筛选"
          placeholder="查找需求或模块"
          onChange={(e) => setQuery(e.target.value)}
        />
      </div>
      <div className="cycle-grid">
        <table>
          <thead>
            <tr>
              {["需求与模块", "首次交付", "介入", "任务耗时", "登记至签收", "Token", "独立复核"].map((h) => (
                <th key={h}>{h}</th>
              ))}
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => (
              <tr key={r.id}>
                <td>
                  {r.title}
                  <small>
                    {r.module} · {r.id}
                  </small>
                </td>
                <td>
                  <span className={r.first ? "cycle-ok" : "cycle-hold"}>
                    {r.first ? "通过" : r.status === "delivered" ? "后续通过" : stages[r.stage] + "未通过"}
                  </span>
                </td>
                <td>{r.interventions}</td>
                <td>{duration(r.jobMs)}</td>
                <td>{duration(r.receiptMs)}</td>
                <td>{n(r.tokens)}</td>
                <td>
                  {states[r.review]}
                  {r.defects ? " × " + r.defects : ""}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
        {!rows.length && <p role="status">没有符合筛选条件的需求</p>}
      </div>
      <footer>
        显示 {rows.length} / {data.planned} 项 · 指标按完整批次计算 · 冻结登记 {data.planPin.slice(0, 12)}
      </footer>
    </section>
  );
}
