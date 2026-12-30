import { useEffect, useState } from "react";
import type { BenefitPair, BenefitRun, BenefitReport } from "../../../../packages/core-types/src/delivery-benefit";
import "./delivery-benefit.css";

const filters = { all: "全部需求", hits: "命中知识", misses: "未命中" };
const arms = ["off", "on"] as const;
const fmt = (n: number | null) => (n === null ? "—" : n.toLocaleString("zh-CN", { maximumFractionDigits: 1 }));
const pct = (n: number | null) => (n === null ? "—" : fmt(n * 100) + "%");
const duration = (ms: number | null) => (ms === null ? "—" : fmt(ms / 1000) + " 秒");
function signed(n: number | null, unit = "", scale = 1) {
  if (n === null) return "—";
  return (n > 0 ? "+" : "") + fmt(n * scale) + unit;
}
const outcome = { inconclusive: "证据不足", blocked: "未通过", execution: "执行异常", review: "首交通过" };
const history = { pass: "未复发", assertion: "复发", unknown: "缺证" };
const check = { pass: "通过", fail: "未通过", unknown: "缺证" };
const triage = {
  scope: "检查受限改动",
  runtime: "定位原版测试抛错",
  recurrence: "复核历史错误",
  source: "核查业务逻辑",
  tests: "复核生成测试",
  manual: "核对人工介入",
  evidence: "查验缺失证据",
  gate: "核查交付门禁",
};
function status(r: BenefitRun) {
  if (r.result !== "review") return outcome[r.result];
  return r.interventions ? "人工介入后通过" : r.calibration ? "校准后通过" : outcome.review;
}
function Comparison({ value: v }: { value: BenefitReport["all"] }) {
  const { off, on, delta, commonDelivery } = v;
  const rows = [
    [
      "首次交付通过率",
      ...arms.map((k) => pct(v[k].rate) + " · " + v[k].first + "/" + v[k].count),
      signed(delta.rate, " 个百分点", 100),
    ],
    [
      "历史错误复发率",
      ...arms.map((k) => pct(v[k].recurrence) + " · " + v[k].repeated + "/" + v[k].graded),
      signed(delta.recurrence, " 个百分点", 100),
    ],
    ["人工介入", fmt(off.interventions), fmt(on.interventions), signed(delta.interventions)],
    ["总 Token", fmt(off.total), fmt(on.total), signed(delta.total)],
    ["平均交付耗时", duration(off.meanMs), duration(on.meanMs), signed(delta.meanMs, " 秒", 0.001)],
  ];
  return (
    <div className="db-card">
      <table aria-label="交付指标">
        <thead>
          <tr>
            <th>配对指标</th>
            <th>关闭检索</th>
            <th>开启检索</th>
            <th>开启后变化</th>
          </tr>
        </thead>
        <tbody>
          {rows.map(([name, ...cells]) => (
            <tr key={name}>
              <th scope="row">{name}</th>
              {cells.map((x, i) => (
                <td key={i}>{x}</td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
      <p>
        两边都通过 {v.both} 对，仅开启时通过 {v.gained} 对，仅关闭时通过 {v.lost} 对，两边都未通过 {v.neither} 对。
      </p>
      {delta.comparable !== off.count && (
        <p role="note">
          复发率按各组有证据的用例计算，变化值仅使用两边都有证据的 {delta.comparable} 对。
          若缺证全部复发，关闭和开启的复发率上限分别为 {pct(off.recurrenceBounds[1])} 和 {pct(on.recurrenceBounds[1])}。
        </p>
      )}
      <details>
        <summary>展开成本和验收明细</summary>
        <div className="db-columns">
          {arms.map((k) => {
            const r = v[k],
              same = commonDelivery[k];
            return (
              <div key={k}>
                <b>{k === "on" ? "开启" : "关闭"}检索</b>
                <p>
                  业务通过 {r.sourcePassed} 项 · 生成测试通过 {r.testsPassed} 项 · 自动校准 {r.adjusted} 次
                </p>
                <p>
                  隔离复建通过 {r.rebuilt} 条测试 · 双端内置包 {r.bundles} 份
                </p>
                <p>
                  Token 有记录 {r.metered}/{r.count} · 输入 {fmt(r.input)}（含缓存 {fmt(r.cached)}）· 输出{" "}
                  {fmt(r.output)}
                </p>
                <p>
                  模型累计 {duration(r.agentMs)} · 交付中位数 {duration(r.medianMs)}
                </p>
                <p>
                  双方均首交通过的 {v.both} 对，平均 {duration(same.meanMs)}，合计 {fmt(same.total)} Token
                </p>
              </div>
            );
          })}
        </div>
      </details>
    </div>
  );
}
function Entry({ pair: p, report }: { pair: BenefitPair; report: BenefitReport }) {
  const issues = report.reviews.find((row) => row.module === p.module)?.issues ?? [];
  return (
    <details className="db-entry">
      <summary>
        <span>
          {p.title}
          <small>
            {p.module} · {p.citations.length ? "已引用" : "未命中"} · 先{p.first === "on" ? "开启" : "关闭"}
          </small>
        </span>
        {arms.map((k) => (
          <span data-passed={p[k].result === "review"} key={k}>
            <small>{k === "on" ? "开启" : "关闭"}</small>
            {status(p[k])}
          </span>
        ))}
      </summary>
      <div className="db-columns">
        {arms.map((k) => {
          const r = p[k];
          return (
            <div key={k}>
              <b>
                {k === "off" ? "关闭" : "开启"}检索 · {status(r)}
              </b>
              <p>
                历史错误{history[r.historical]} · 业务{check[r.source]} · 测试{check[r.tests]}
              </p>
              <p>
                {r.scopeRejected && "改动越界，测试未执行 · "}
                {!!r.originalRuntimeErrors && "原版测试抛错 " + r.originalRuntimeErrors + " 条 · "}
                人工介入 {r.interventions} 次 · {duration(Date.parse(r.finished) - Date.parse(r.started))} ·{" "}
                {r.usage ? fmt(r.usage.input + r.usage.output) : "缺失"} Token
              </p>
              <small>
                输入摘要 {r.prompt.slice(0, 12)} · 回执 {r.receipt.slice(0, 12)}
              </small>
            </div>
          );
        })}
      </div>
      <p>
        {p.citations.length
          ? "引用 " + p.citations.map((c) => c.id + " · " + c.fingerprint.slice(0, 12)).join("、")
          : "开启检索后未注入历史内容，两个输入摘要相同。"}
      </p>
      {!!issues.length && <p>复盘建议　{issues.map((key) => triage[key]).join("、")}</p>}
    </details>
  );
}
export function DeliveryBenefitView() {
  const [reports, setReports] = useState<BenefitReport[]>([]),
    [index, setIndex] = useState(0),
    [failed, setFailed] = useState(false);
  const report = reports[index];
  const [filter, setFilter] = useState<keyof typeof filters>("all");
  useEffect(() => {
    const ac = new AbortController();
    void fetch("/api/delivery-benefit", { signal: ac.signal, cache: "no-store" })
      .then((r) => {
        if (!r.ok) throw Error();
        return r.json();
      })
      .then((v) => setReports(v.reports))
      .catch(() => {
        if (!ac.signal.aborted) setFailed(true);
      });
    return () => ac.abort();
  }, []);
  if (failed) return <p role="alert">无法读取交付复盘，请核对本机归档。</p>;
  if (!report) return <p role="status">正在读取配对结果…</p>;
  const v = report[filter],
    b = report.batch;
  const pairs = b.pairs.filter((p) => filter === "all" || Boolean(p.citations.length) === (filter === "hits"));
  return (
    <section className="delivery-benefit" aria-label="自主交付复盘">
      <header>
        <h1>工程知识检索对交付的影响</h1>
        <p>
          {b.cli} · Reference {b.head.slice(0, 10)} · {b.size} 对需求 · 无设备验收
        </p>
      </header>
      {reports.length > 1 && (
        <label>
          选择批次　
          <select
            value={index}
            className="input"
            onChange={(e) => {
              setIndex(Number(e.target.value));
              setFilter("all");
            }}
          >
            {reports.map(({ batch }, i) => (
              <option key={batch.seal} value={i}>
                {batch.finished.slice(0, 10)} · {batch.size} 对 · {batch.head.slice(0, 8)} · {batch.seal.slice(0, 8)}
              </option>
            ))}
          </select>
        </label>
      )}
      <nav aria-label="检索分组">
        {(Object.keys(filters) as (keyof typeof filters)[]).map((k) => (
          <button type="button" key={k} aria-pressed={filter === k} onClick={() => setFilter(k)}>
            {filters[k]}　{report[k].off.count}
          </button>
        ))}
      </nav>
      {v.off.count ? (
        <>
          <Comparison key={b.seal} value={v} />
          <p>
            每项只比较首稿。耗时含失败任务及复建，缓存输入不重复统计。每项跟踪一个历史错误，缺证单列。人工介入仅计派发后操作。
          </p>
          <h2>逐项复盘</h2>
          <div className="db-card">
            {pairs.map((p) => (
              <Entry pair={p} report={report} key={b.seal + p.module} />
            ))}
          </div>
        </>
      ) : (
        <p role="status">该分组没有样本。</p>
      )}
      <footer>
        冻结 {b.frozen.slice(0, 12)} · 封存 {b.seal.slice(0, 12)} · 知识库修订 {b.revision} · 本批历时{" "}
        {duration(report.wallMs)}。样本有限，单轮差异不能证明因果。
      </footer>
    </section>
  );
}
