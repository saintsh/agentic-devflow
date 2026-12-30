import { useEffect, useState } from "react";
import type {
  IncidentView,
  IncidentStage,
  IncidentRecord,
  IncidentKind,
  IncidentScenario,
} from "../../../../packages/core-types/src/incident-repair";
import "./incident-repair.css";

const titles: Record<IncidentKind, string> = {
  host: "故事引导截图崩溃",
  clock: "低版本系统埋点崩溃",
  cache: "视频预热阻塞主线程",
};
const steps: Record<IncidentStage, string> = {
  diagnosis: "异常归因",
  reproduce: "原版复现",
  counterexample: "独立反例",
  repair: "候选生成",
  retest: "原例复测",
  regression: "独立回归",
  review: "待研发审核",
};
const reasons: Record<NonNullable<IncidentRecord["failure"]>, string> = {
  engine: "Agent 未完成交付",
  attribution: "源码定位不符",
  runtime: "运行或回执异常",
  "not-reproduced": "未复现指定故障",
  controls: "缺少对照",
  candidate: "候选内容无效",
  regression: "验证未通过",
};
const short = (s: string) => s.slice(0, 12);
function scenario(s: IncidentScenario) {
  switch (s.kind) {
    case "host":
      return (s.attached ? "宿主存在" : "宿主缺失") + "，" + (s.frame === "run" ? "执行" : "取消") + "帧回调";
    case "clock":
      return "API " + s.api + " 类可用性限制";
    case "cache":
      return s.entry + " · " + s.priority + (s.locked ? " · 缓存锁被占用" : " · 缓存空闲");
  }
}
function Case({ item }: { item: IncidentView["cases"][number] }) {
  const { stage, reason, record: r } = item;
  const { plan: p, diagnosis: d, candidate } = r;
  const index = Object.keys(steps).indexOf(stage);
  const seconds = ((d?.turn.elapsedMs ?? 0) + (candidate?.turn.elapsedMs ?? 0)) / 1000;
  return (
    <article className="card">
      <div className="ir-head">
        <h2>{titles[p.kind]}</h2>
        <span className="ir-label" data-blocked={!!reason}>
          {reason ? "阻断于" + steps[stage] : steps.review}
        </span>
      </div>
      <p>
        Android {p.version}　·　{d ? scenario(d.scenario) : "无复现场景"}
      </p>
      <ol>
        {Object.entries(steps)
          .slice(0, 6)
          .map(([key, name], i) => (
            <li key={key} data-state={i < index ? "ok" : i === index ? "stop" : "waiting"}>
              {i < index ? "✓ " : i === index ? "× " : "· "}
              {name}
            </li>
          ))}
      </ol>
      {reason && <p role="status">{reasons[reason]}</p>}
      <details>
        <summary>复核源码和运行证据</summary>
        <dl>
          <dt>源码位置</dt>
          <dd>
            {d?.source ?? p.source}
            {d && " · 第 " + d.line + " 行"}
          </dd>
          <dt>候选构建</dt>
          <dd>
            {p.builds.map((b) => (
              <div key={b.code}>
                {b.code}　预留提交 <code>{short(b.reservation)}</code>
              </div>
            ))}
          </dd>
          <dt>源码摘要</dt>
          <dd>
            <code>
              {short(p.sourceHash)} → {candidate ? short(candidate.sourceHash) : "无候选"}
            </code>
          </dd>
          <dt>Agent 用时</dt>
          <dd>{seconds.toFixed(1)} 秒</dd>
          {(
            [
              ["原版复现", r.baseline],
              ["独立反例", r.counterexample],
              ["原例复测", r.retest],
              ["独立回归", r.regression],
            ] as const
          ).map(([label, t]) => (
            <div className="ir-pair" key={label}>
              <dt>{label}</dt>
              <dd>
                {t
                  ? (t.outcome === "passed"
                      ? "通过"
                      : t.outcome === p.kind
                      ? "触发指定故障"
                      : t.outcome === "runtime"
                      ? "运行异常"
                      : "断言不符") +
                    " · " +
                    t.checks +
                    " 项场景 / " +
                    t.controls +
                    " 项对照"
                  : "未执行"}
              </dd>
            </div>
          ))}
          {candidate && (
            <>
              <dt>补丁摘要</dt>
              <dd>
                <code>{candidate.patchHash}</code>
              </dd>
            </>
          )}
        </dl>
      </details>
    </article>
  );
}
export function IncidentRepairView() {
  const [report, show] = useState<IncidentView>(),
    [error, fail] = useState(false);
  useEffect(() => {
    const ctl = new AbortController();
    fetch("/api/incident-repairs", { signal: ctl.signal, cache: "no-store", redirect: "error" })
      .then((r) => {
        if (!r.ok) throw Error();
        return r.json();
      })
      .then(show)
      .catch(() => {
        if (!ctl.signal.aborted) fail(true);
      });
    return () => ctl.abort();
  }, []);
  if (error) return <p role="alert">本地故障修复回执不可用。</p>;
  if (!report) return <p role="status">正在核对修复证据…</p>;
  return (
    <section className="incident-review" aria-label="故障修复复核">
      <div className="ir-head">
        <h1>故障修复复核</h1>
        <span className="badge badge-indigo">历史回放 · 无设备</span>
      </div>
      <div className="ir-status">
        <b>
          {report.pending} / {report.cases.length} 个候选待研发审核
        </b>
        <div>候选构建的目标文件内容一致，单个事件的确切安装包仍待核实。补丁只保存在本地，未合入或发布。</div>
      </div>
      {report.cases.map((item) => (
        <Case key={item.record.plan.evidenceHash + item.record.plan.kind} item={item} />
      ))}
      <footer>
        冻结记录 {short(report.freezeHash)}　·　回执 {short(report.digest)}
      </footer>
    </section>
  );
}
