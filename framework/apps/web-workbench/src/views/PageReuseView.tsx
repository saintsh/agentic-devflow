import { useState } from "react";
import type { MutationSite, DirectReuse, ReuseReview, ReuseScore, ReuseSeries } from "../../../../packages/core-types/src/page-reuse";

const challenges = [
  ["dropPage", "丢弃整页"],
  ["appendAll", "直接拼接"],
  ["withinPage", "只排除旧页 ID"],
] as const;

const problemLabels = { equivalent: "相同实现", timeout: "超时", environment: "环境异常", invalid: "无效变体" };
function MutationSource({ source, site }: { source: string; site: MutationSite }) {
  return <details className="replay-all">
    <summary>变异位置与函数体替换 · {site.symbol} · L{site.first}–{site.last}</summary>
    <div className="replay-detail">
      <code>{source}</code>
      <p>原函数体摘要　<code>{site.bodySha256}</code></p>
      {challenges.map(([k, name]) => site.replacements[k] && <p key={k}>{name}　<code>{site.replacements[k]}</code></p>)}
    </div>
  </details>;
}

const ratio = ({ detected, total }: ReuseScore) => total ? detected + " / " + total : "未执行";
function stage(direct: DirectReuse) {
  switch (direct.stage) {
    case "policy": return "策略不同，单独统计";
    case "discovery": return "入口识别受阻";
    case "binding": return "字段绑定受阻";
    case "review": return "审查退回";
    case "executed": return "已执行生成测试";
  }
}

function MutationTable({ series, review, misses }: {
  series: { title: string; run: ReuseSeries; original?: boolean }[]; review: ReuseReview; misses: boolean;
}) {
  const rows = challenges.flatMap(([kind, label]) => series.flatMap(({ title, run, original }) => {
    const report = run[kind];
    if (!report) return [];
    const failed = report.tests.filter(t => t.status === "failed");
    const expected = original ? undefined : review.reuse.control.cases.filter(c => c[kind]).length;
    const detected = !report.inconclusive && failed.length > 0 && (expected === undefined || expected === failed.length);
    const issue = report.problem ? problemLabels[report.problem] : report.inconclusive ? "无法判定" : undefined;
    return misses && detected ? [] : [{ label, title, failed, detected, issue, count: report.tests.length }];
  }));
  if (!rows.length) return <p>所有被测错误都已检出。</p>;
  return <div className="reuse-list">
    <div className="reuse-row replay-caption"><span>错误实现</span><span>测试来源</span><span>失败 / 总数</span><span>结果</span></div>
    {rows.map(({ label, title, failed, detected, issue, count }) => <details key={label + title}>
      <summary className="reuse-row"><span>{label}</span><span>{title}</span><span>{count ? failed.length + " / " + count : "—"}</span>
        <span className={"badge " + (detected ? "badge-green" : "badge-red")}>
          {issue ?? (detected ? "检出" : failed.length ? "部分检出" : "漏检")}
        </span>
      </summary>
      <div className="replay-detail">{failed.length ? failed.map(t => <div key={t.method}>
        <code>{t.method}</code> · {t.matcher ?? "非断言错误"}
      </div>) : issue ?? "变更后的所有测试仍然通过。"}</div>
    </details>)}
  </div>;
}

export function PageReuseView({ review }: { review: ReuseReview }) {
  const { reuse, metrics } = review;
  const grade = metrics.mutationScore;
  const percent = (n: number) => (100 * n / grade.assessed).toLocaleString("zh-CN", { maximumFractionDigits: 1 }) + "%";
  const { matrix, control } = reuse;
  const [misses, setMisses] = useState(false);
  return <>
    <header className="replay-head">
      <div><b>M2.6　/　分页变异测试与跨模块复用</b><span className="badge badge-indigo">评测已验签</span>
        <time>{new Date(reuse.executedAt).toLocaleString("zh-CN")}</time></div>
      <h2>{metrics.criticalPassed ? "补测后的工程测试已检出全部关键错误" : "关键错误仍有验证缺口"}</h2>
      <p>同策略的 {metrics.eligible} 个模块中，{metrics.repairs} 个通过追加用例提高了检出率。
        新用例仅在隔离环境运行，业务工程保持原样。</p>
    </header>
    <div className="replay-metrics">
      <div><span>原有测试检出</span><strong>{ratio(metrics.existing)}</strong></div>
      <div><span>隔离补测后检出</span><strong>{ratio(metrics.strengthened)}</strong></div>
      <div><span>函数级回放检出</span><strong>{ratio(metrics.transfer)}</strong></div>
      <div><span>原适配器自动生成</span><strong>{metrics.generated} / {metrics.eligible}</strong></div>
    </div>
    <section className="card replay-trace reuse-note">
      <div><h3 className="card-title">逐模块检查</h3>
        <button className="btn btn-secondary btn-sm" aria-pressed={misses} onClick={() => setMisses(v => !v)}>
          {misses ? "显示全部结果" : "只看未完整检出"}
        </button>
      </div>
      <p>同一批可判定的 {grade.assessed} 个变体，{grade.assessed
        ? <>变异得分从 <b>{percent(grade.before)}</b> 变为 <b>{percent(grade.after)}</b></>
        : "暂无可比较的变异得分"}。另有 {grade.excluded} 个未计分。不同策略的目标单列。</p>
      <p>原适配器通过入口验证 {metrics.validated} / {metrics.eligible}，生成的 Hook 测试检出　{ratio(metrics.direct)}。
        设计及审查调用 {metrics.modelCalls} 次，申报的人工调整 {metrics.interventions} 次。</p>
      <p>函数级回放沿用基准 Hook 的 {control.cases.length} 组输入，仅替换合并函数。展开任一结果可查看失败方法。已有测试按至少一次有效断言失败计，冻结用例须命中全部预期失败。含非断言错误的挑战保留在总数中，标为无法判定。</p>
    </section>
    {reuse.trials.map(({ source, site, direct, existing, repair, transfer }, i) => {
      const t = matrix.targets[i]!;
      return <section className="card replay-trace" key={source}>
        <div className="replay-line reuse-heading">
          <h3 className="card-title">{t.title}</h3>
          <span className="badge badge-indigo">{stage(direct)}</span>
        </div>
        <p>{t.scenario}</p>
        <small>{t.symbol} · 原有基线 {existing.base.tests.length} 条通过 · 人工调整 {t.interventions.length} 次</small>
        {"reason" in direct && <p>{direct.reason}</p>}
        {"review" in direct && <p>{direct.review.decision.summary}</p>}
        <MutationSource source={source} site={site} />
        {repair && <div className="replay-detail">
          从第 {repair.line} 行追加同页重复 ID 用例，正确版本 {repair.reports.base.tests.length} 条通过。
          <p>原场景　<code>{repair.origin}</code></p><p>新增方法　<code>{repair.method}</code></p>
        </div>}
        <MutationTable series={[
          { title: "原有工程测试", run: existing, original: true },
          ...(repair ? [{ title: "追加用例后", run: repair.reports, original: true }] : []),
          ...(transfer ? [{ title: "函数级回放", run: transfer.reports }] : []),
          ...(direct.stage === "executed" ? [{ title: "生成的 Hook 测试", run: direct.reports }] : []),
        ]} review={review} misses={misses} />
        <small>{t.reference}</small>
      </section>;
    })}
    <details className="card replay-trace"><summary>校准结果、适配器与签名</summary>
      <p>基准测试必须在原工作区通过，且能检出三种错误。评测不会放行 QA 或集成。</p>
      <MutationSource source={control.source} site={control.site} />
      <MutationTable review={review} misses={false} series={[{ title: "原适配器", run: control.reports }]} />
      {[["基准轮次", matrix.baseline], ["适配器", matrix.adapterSha256], ["清单", reuse.matrixSha256],
        ["业务 HEAD", reuse.head], ["评测公钥", review.keyFingerprint]].map(([k, v]) =>
        <p key={k}>{k}　<code>{v}</code></p>)}
      <a href={"/api/project-replays/" + reuse.id} target="_blank" rel="noreferrer">查看签名记录与逐项结果 ↗</a>
    </details>
  </>;
}
