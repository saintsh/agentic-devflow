import { useEffect, useState } from "react";
import type {
  QualityMetric,
  QualityWindow,
  QualityScores,
  QualityReport,
} from "../../../../packages/core-types/src/quality-replay";
import "./quality-replay.css";

const names: Record<QualityMetric, string> = {
  coldStart: "冷启动 P90",
  exploreFcp: "探索首屏 P90",
  exploreFailure: "探索首屏失败率",
  roomEntry: "进房 P90",
  firstToken: "首字耗时 P90",
  slowToken: "首字耗时 ≥ 1 秒占比",
  memory: "内存峰值 P90",
  longTask: "JS 长任务峰值 P90",
};
const states = {
  learning: "基线积累中",
  late: "等待迟到数据",
  sparse: "样本不足",
  missing: "缺少观测",
  alert: "告警",
  normal: "未告警",
};
const rate = (x: number | null) => (x === null ? "—" : (x * 100).toFixed(2) + "%");
const total = (s: QualityScores) => s.tp + s.tn + s.fp + s.fn;
const result = (w: QualityWindow) => {
  if (!w.reference) return w.baseline === null ? states[w.state] : "待复核";
  if (w.state === "normal") return w.reference.incident ? "漏报" : "正常";
  if (!w.reference.incident) return "误报";
  if (!w.reference.affectedBuild) return "归因待定";
  return w.build === w.reference.affectedBuild ? "归因一致" : "归因不一致";
};
function Scores({ s }: { s: QualityScores }) {
  const metrics = [
    ["误报率", rate(s.falsePositiveRate), s.fp + " / " + (s.fp + s.tn) + " 个次日正常窗口"],
    ["漏报率", rate(s.falseNegativeRate), s.fn + " / " + (s.fn + s.tp) + " 个次日异常窗口"],
    ["版本归因一致率", rate(s.accuracy), s.correct + " / " + s.attributed + " 个可核对构建的命中窗口"],
  ];
  return (
    <div className="qr-scores">
      {metrics.map(([title, value, n]) => (
        <div className="card" key={title}>
          <b>{title}</b>
          <strong>{value}</strong>
          <span>{n}</span>
        </div>
      ))}
    </div>
  );
}
function Evidence({ w }: { w: QualityWindow }) {
  const unit = w.metric === "memory" ? " MB" : w.metric === "exploreFailure" || w.metric === "slowToken" ? "%" : " ms";
  const display = (n?: number | null) => (n == null ? "—" : Number(n.toFixed(2)) + unit);
  const tag = result(w);
  const d = w.context;
  return (
    <details className="qr-row">
      <summary>
        <span>
          {w.day.slice(5)} · {w.platform === "ios" ? "iOS" : "Android"}
        </span>
        <b>{names[w.metric]}</b>
        <span className="qr-build">{w.build ?? (w.state === "alert" ? "并列峰值" : states[w.state])}</span>
        <span className="qr-tag" data-result={tag}>
          {tag}
        </span>
      </summary>
      <div className="qr-extra">
        <div>
          当日有 {w.candidates} 个样本充足的构建。基线 {display(w.baseline)}，告警上限 {display(w.limit)}，最差值{" "}
          {display(w.peak)}。
        </div>
        {w.build && (
          <div>
            候选 {w.build}，{w.samples} 个样本。
            {w.storeConfirmed ? "当日开始前已有商店登记。" : "仅有构建观测，当日开始前无商店登记。"}
          </div>
        )}
        {w.reference && (
          <div>
            次日最差值 {display(w.reference.peak)}，
            {w.reference.incident ? "异常构建 " + (w.reference.affectedBuild ?? "并列") : "未超出复核阈值"}。
          </div>
        )}
        {w.build && (
          <div>
            同日同构建的致命崩溃 {d.fatal ?? "无记录"}，ANR {d.anr ?? "无记录"}。事件计数仅供排查。
          </div>
        )}
        {w.reviewed && (
          <div>
            人工复核判定为{w.reviewed.incident ? "异常" : "正常"} {w.reviewed.affectedBuild}
          </div>
        )}
      </div>
    </details>
  );
}
function Panel({ data }: { data: QualityReport }) {
  const { windows, proxy, coverage: c, reviewed, multipleBuilds: multi } = data;
  const [day, setDay] = useState(""),
    [platform, setPlatform] = useState(""),
    [metric, setMetric] = useState(""),
    [filter, setFilter] = useState("偏差"),
    [limit, setLimit] = useState(8);
  const days = new Map<string, { alerts: number; normal: number }>();
  for (const w of windows) {
    const bin = days.get(w.day) ?? { alerts: 0, normal: 0 };
    if (w.state === "alert") bin.alerts++;
    if (w.state === "normal") bin.normal++;
    days.set(w.day, bin);
  }
  const entries = Array.from(days)
    .sort(([a], [b]) => a.localeCompare(b))
    .slice(-28);
  const visible = windows
    .filter(
      (w) =>
        (!day || day === w.day) &&
        (!platform || w.platform === platform) &&
        (!metric || w.metric === metric) &&
        (filter === "全部" ||
          filter === result(w) ||
          (filter === "偏差" && ["漏报", "误报", "归因不一致"].includes(result(w))) ||
          (filter === "告警" && w.state === "alert") ||
          (filter === "未评分" && !w.reference))
    )
    .sort((a, b) => b.day.localeCompare(a.day));
  const count = (state: QualityWindow["state"]) => windows.filter((w) => w.state === state).length;
  const pending = windows.filter((w) => w.baseline !== null && !w.reference).length;
  return (
    <section className="quality-view" aria-label="线上质量回放">
      <div className="qr-line">
        <div>
          <h1>线上质量回放</h1>
          <span>
            Reference · Android 与 iOS　
            <span className="qr-dates">
              {data.start} 至 {data.end}　上海时间
            </span>
          </span>
        </div>
        <span className="badge badge-indigo">历史只读 · 不触发灰度</span>
      </div>
      <div className="qr-note">
        <b>次日复核 · {total(proxy)} 个可评分窗口</b>
        　按平台、指标和日期判断。版本归因比较两日最差构建，无法证明故障根因。
        {!total(reviewed) && "缺少人工事故标签，真实事故的三项指标暂无结果。"}
      </div>
      <Scores s={proxy} />
      <div className="card qr-trend">
        <div className="qr-line">
          <h2>
            每日监控窗口 <small>选择日期查看明细</small>
          </h2>
          <div className="qr-legend">
            <span>告警 {count("alert")}</span>
            <span>未告警 {count("normal")}</span>
            <span>暂不判断 {windows.filter((w) => w.baseline === null).length}</span>
          </div>
        </div>
        <div className="qr-chart">
          {entries.map(([date, b], i) => {
            const text = date + "，告警 " + b.alerts + "，未告警 " + b.normal;
            return (
              <button
                key={date}
                aria-label={text}
                title={text}
                aria-pressed={day === date}
                onClick={() => {
                  setDay(day === date ? "" : date);
                  setLimit(8);
                  setFilter("全部");
                }}
              >
                <span>
                  <i style={{ height: (b.alerts / 16) * 100 + "%" }} />
                  <i style={{ height: (b.normal / 16) * 100 + "%" }} />
                </span>
                <small>{i % 7 === 0 || i === entries.length - 1 ? date.slice(5).replace("-", "/") : ""}</small>
              </button>
            );
          })}
        </div>
        <details className="qr-method">
          <summary>查看评分口径与证据范围</summary>
          <p>
            次日仍异常 {proxy.tp}，误报 {proxy.fp}，漏报 {proxy.fn}，正常 {proxy.tn}
            。两日均有多个候选构建时，版本归因一致率为 {rate(multi.accuracy)}（{multi.correct}/{multi.attributed}）。
          </p>
          <p>
            {c.points} 条按构建聚合的记录中，{c.sparse} 条不足 {data.minSamples} 个样本。各平台每日最多 8 项指标，取过去
            7 天中的至少 5 天作为基线。日终等待 {data.lagHours} 小时。缺失 {count("missing")}，样本不足{" "}
            {count("sparse")}，积累基线 {count("learning")}，等待数据 {count("late")}，另有 {pending}{" "}
            个判断缺少次日对照。
          </p>
          <p>
            {c.builds} 个观测构建中，{c.confirmedBuilds} 个有覆盖观测日的商店登记，{c.futureReceipts}{" "}
            份回执晚于快照。致命崩溃 {c.signals.fatal.events} 次，ANR {c.signals.anr.events} 次，缺少会话分母。
          </p>
          {c.network && (
            <p>
              网络诊断单独覆盖 {c.network.start} 至 {c.network.end}，失败 {c.network.failed} 次，慢请求 {c.network.slow}{" "}
              次。时区、构建配置和总请求数缺失，不参与归因或评分。
            </p>
          )}
          {!!total(reviewed) && (
            <p>
              另有 {total(reviewed)} 条人工复核，误报率 {rate(reviewed.falsePositiveRate)}，漏报率{" "}
              {rate(reviewed.falseNegativeRate)}，归因准确率 {rate(reviewed.accuracy)}。
            </p>
          )}
        </details>
      </div>
      <div className="card qr-list">
        <div className="qr-line">
          <h2>窗口明细 · {visible.length}</h2>
          <div className="qr-controls" onChange={() => setLimit(8)}>
            {day && (
              <button className="btn btn-secondary btn-sm" onClick={() => setDay("")}>
                {day} ×
              </button>
            )}
            <select aria-label="平台" value={platform} onChange={(e) => setPlatform(e.target.value)}>
              <option value="">双端</option>
              <option value="android">Android</option>
              <option value="ios">iOS</option>
            </select>
            <select aria-label="指标" value={metric} onChange={(e) => setMetric(e.target.value)}>
              <option value="">全部指标</option>
              {Object.entries(names).map(([k, v]) => (
                <option key={k} value={k}>
                  {v}
                </option>
              ))}
            </select>
            <select aria-label="判断" value={filter} onChange={(e) => setFilter(e.target.value)}>
              {["偏差", "误报", "漏报", "归因不一致", "归因一致", "告警", "未评分", "全部"].map((k) => (
                <option key={k} value={k}>
                  {k === "偏差" ? "全部偏差" : k}
                </option>
              ))}
            </select>
          </div>
        </div>
        {visible.slice(0, limit).map((w) => (
          <Evidence key={w.day + w.platform + w.metric} w={w} />
        ))}
        {!visible.length && <p role="status">当前筛选范围没有匹配的窗口。</p>}
        {visible.length > limit && (
          <button className="btn btn-secondary" onClick={() => setLimit(limit + 12)}>
            查看更多窗口
          </button>
        )}
      </div>
    </section>
  );
}
export function QualityReplayView() {
  const [report, show] = useState<QualityReport>(),
    [error, fail] = useState(false);
  useEffect(() => {
    const ctrl = new AbortController();
    fetch("/api/quality-replay", { cache: "no-store", signal: ctrl.signal, redirect: "error" })
      .then((r) => {
        if (!r.ok) throw Error();
        return r.json();
      })
      .then(show)
      .catch(() => {
        if (!ctrl.signal.aborted) fail(true);
      });
    return () => ctrl.abort();
  }, []);
  if (error) return <p role="alert">无法读取本地质量归档，请检查工作台启动配置。</p>;
  return report ? <Panel data={report} /> : <p role="status">正在读取脱敏历史指标…</p>;
}
