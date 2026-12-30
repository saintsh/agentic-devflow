import { useState } from "react";
import type { ChangeReview } from "../../../../packages/core-types/src/project-change";

const seconds = (ms: number) => (ms / 1000).toFixed(2) + " 秒";

const eventText: Record<string, string> = { unmount: "退出回写", onPress: "点击", onBlur: "失焦", onSubmitEditing: "键盘提交" };
const label = (event: string) => /^(render|action)/.test(event) ? event.slice(6) : eventText[event] ?? event;

function DiscoverySummary({ review }: { review: ChangeReview }) {
  const { plan } = review.proposal;
  const a = plan.entry!.discovered!, d = a.discovery;
  const history = plan.suites.filter(s => !d.affected.includes(s));
  const scope = review.regressionScope;
  return <section className="card replay-trace">
    <h3 className="card-title">从业务描述定位代码 <span className="badge badge-indigo">M2.7 · 无设备</span></h3>
    <p>请求指定了 {d.request.project}、iOS 和 Android、本地交付范围和业务规则。请求中没有源码、函数、测试或命令配置。</p>
    <p>平台从 {d.routeCount} 条调用路径和 {d.documentCount} 份关联文档中选择了以下入口。</p>
    <div className="replay-detail"><code>{[...d.links.map(l => l.symbol), d.handler, plan.symbol].join(" → ")}</code>
      <p>{d.selection.reason}</p></div>
    {scope && <p>直接相关的 {d.affected.length} 套测试共 {scope.directlyRelated} 条，历史试点 {history.length} 套共 {scope.historical} 条，全部执行。
      {scope.historical > 0 && <>若只跑直接关联的测试，各次候选中会漏掉 {scope.missedFailures} 次断言失败。</>}</p>}
    <details className="replay-all"><summary>查看定位依据和回归范围</summary>
      <p>检索词　{d.lookup.terms.join(" · ")}　用时 {seconds(a.search.durationMs + a.select.durationMs)}</p>
      <p>业务参考　<code>{plan.requirement}</code></p>
      <p>参考测试　<code>{d.reference}</code></p>
      {d.links.map((l,i) => <p key={l.source}>{i ? "上层 Hook" : "参考测试"}第 {l.line} 行调用　<code>{l.symbol}</code>　定义于 <code>{l.source}</code></p>)}
      <p>iOS 与 Android 共用这段 RN 逻辑。只修改回复总数计算，保留预览合并与接口调用。</p>
      <p>回退时核对本轮摘要，恢复原函数并移除本轮测试，然后从保留前序改动的源码重新生成双端内置包。</p>
      <p>关联函数在当前 Hook 内有 {d.callSites} 个调用点，本次选中 <code>{d.handler}</code>。</p>
      <p>目标函数　<code>{plan.source} · {plan.symbol}</code></p>
      <p>新增测试　<code>{plan.test}</code></p>
      {d.affected.map(s => <p key={s}>关联回归　<code>{s}</code></p>)}
      <p>需求摘要　<code>{d.requestSha256}</code></p><p>候选清单摘要　<code>{d.catalogSha256}</code></p>
    </details>
  </section>;
}

function AdapterChecks({ review }: { review: ChangeReview }) {
  const { plan } = review.proposal;
  const a = plan.entry!.adapter ?? plan.entry!.discovered!;
  const original = a.original.tests;
  const controls = new Set(original.filter(t => t.status === "passed").map(t => t.method));
  const challenges = a.kind === "child-count-v1" ? [
    { name: "从不增加总数", ...a.neverIncrement },
    { name: "仅按预览长度计数", ...a.previewLength },
  ] : [
    { name: "丢弃下一页", ...a.dropPage },
    { name: "直接拼接两页", ...a.appendAll },
  ];
  return <section className="card replay-trace adapter-checks">
    <h3 className="card-title">{a.kind === "child-count-v1" ? "回复计数的自动化测试" : "自动生成的分页测试"} <span className="badge badge-green">两种错误均已检出</span></h3>
    <p>冻结前用同一组 {original.length} 条测试检查原版和两个错误版本。每个错误版本都让原先通过的对照出现了新的失败。</p>
    <div className="adapter-results">
      {challenges.map(({ name, report }) => {
        const failures = report.tests.filter(t => t.status === "failed");
        return <div key={name}>
          <b>{name}</b>
          <span>{failures.length} 条失败，其中 {failures.filter(t => controls.has(t.method)).length} 条来自对照</span>
        </div>;
      })}
    </div>
    <details>
      <summary>逐条比较原版、错误版本和交付候选</summary>
      <table>
        <thead><tr><th>冻结用例</th><th>原版</th>{challenges.map(c => <th key={c.name}>{c.name}</th>)}<th>交付候选</th></tr></thead>
        <tbody>{original.map(test => <tr key={test.method}>
          <th scope="row">{plan.probes.find(p => p.method === test.method)?.title.replace(/^[^·]+· /, "")}</th>
          {[a.original, ...challenges.map(c => c.report), review.receipt.green].map((r, i) => {
            const failed = r.tests.find(t => t.method === test.method)?.status === "failed";
            return <td key={i}>{failed ? <b>{i > 0 && controls.has(test.method) ? "新增失败" : "失败"}</b> : "通过"}</td>;
          })}
        </tr>)}</tbody>
      </table>
      <p>错误版本仅在 Jest 中加载，未写入业务源码。生成适配器用时 {seconds(a.kind === "child-count-v1" ? a.bind.durationMs : a.generation.durationMs)}，独立审查用时 {seconds(a.review.usage.durationMs)}。</p>
      <p>{a.review.decision.summary}</p>
      {a.review.decision.risks.map(r => <small key={r}>{r}</small>)}
      <small>参考套件　<code>{a.kind === "child-count-v1" ? a.discovery.reference : a.reference.path}</code></small>
      <small>审查的初始测试　<code>{a.reviewedSha256}</code></small>
    </details>
  </section>;
}

function LearnedCases({ review }: { review: ChangeReview }) {
  const { proposal, receipt } = review;
  const { baselineReview, attempts, plan } = proposal;
  const learned = [
    ...(baselineReview ? [{ label: "原版预审", ...baselineReview }] : []),
    ...(attempts ?? []).map((attempt, i) => ({ label: attempt.negativeControl ? "隔离对照" : "候选 " + (i + 1), ...attempt })),
  ].flatMap(row => row.promotion && row.review ? [{
    label: row.label, decision: row.review.decision, proof: row.promotion,
  }] : []);
  const count = learned.length * plan.entry!.trace.routes.length;
  if (!count) return <section className="card replay-trace">
    <h3 className="card-title">审查反例</h3>
    <p>{baselineReview?.review.decision.summary ?? "本轮没有可转化的审查退回意见。"}</p>
  </section>;
  return <section className="card replay-trace learned-cases">
    <h3 className="card-title">审查意见转为回归测试</h3>
    <p className="card-desc">初始 {plan.probes.length - count} 条 · 新增 {count} 条 · 最终 {plan.probes.length} 条。新增用例已写入工程，原有测试内容保持不变。</p>
    {learned.map(({ label: target, decision, proof }) => {
      const rows = proof.replay.tests.filter(t => t.method.endsWith(" " + proof.sample.id));
      return <article key={proof.sample.id}>
        <div><span className="badge badge-indigo">{target}</span> <b>{proof.sample.title}</b></div>
        <p>{decision.summary}</p>
        <div className="learned-rows">
          {rows.map(t => {
            const passed = receipt.green.tests.some(g => g.method === t.method && g.status === "passed");
            return <div key={t.method}>
              <code>{t.method}</code>
              <span className="badge badge-red">被审版本失败</span>
              <span className={passed ? "badge badge-green" : "badge badge-red"}>{passed ? "最终通过" : "缺少通过记录"}</span>
            </div>;
          })}
        </div>
        <details>
          <summary>查看反例与复现依据</summary>
          {proof.sample.data && <pre>{JSON.stringify(proof.sample.data, null, 2)}</pre>}
          <p>被审版本　<code>{proof.targetSha256}</code></p>
          <p>追加后的测试　<code>{proof.testSha256}</code></p>
          <p>反例生成 {seconds(proof.usage.durationMs)} · 复现 {seconds(proof.replay.durationMs)} · 原版{proof.sample.before === "passed" ? "通过" : "失败"}</p>
        </details>
      </article>;
    })}
  </section>;
}

export function ProjectChangeView({ review }: { review: ChangeReview }) {
  const { proposal, receipt, developerFingerprint, keyFingerprint, audit, auditorFingerprint } = review;
  const { plan, original, replacement, red, baseline } = proposal;
  const [event, setEvent] = useState("");
  const selected = plan.probes.filter(c => !event || c.method.startsWith(event + " "));
  const controlCount = selected.filter(c => c.before === "passed").length;
  const [controls, setControls] = useState(false);
  const [filter, setFilter] = useState("");
  const failed = red.tests.filter(t => t.status === "failed").length;
  const tests = receipt.regression.tests;
  const matches = tests.filter(t => (t.suite + " " + t.method).toLowerCase().includes(filter.toLowerCase()));
  return <>
    <header className="replay-head">
      <div><b>{plan.project}　/　{plan.reqId}</b><span className="badge badge-indigo">开发与复核已验签</span>
        <span className={"badge " + (!audit ? "badge-indigo" : review.result.passed ? "badge-green" : "badge-red")}>
          {!audit ? "等待 AI 审查" : review.result.passed ? "AI 审查通过" : "AI 要求修改"}
        </span>
        <time>{new Date(receipt.verifiedAt).toLocaleString("zh-CN")}</time></div>
      <h2>{plan.title}</h2>
      <p>{plan.scenario}</p>
    </header>
    <div className="replay-metrics">
      <div><span>原版本 · 预期失败</span><strong>{failed} 项已复现</strong></div>
      <div><span>候选 · 新增用例</span><strong>{receipt.green.tests.length} / {red.tests.length}</strong></div>
      <div><span>原有用例 · 相同方法</span><strong>{tests.length} / {baseline.tests.length}</strong></div>
      <div><span>双端提测与集成</span><strong>未放行</strong></div>
    </div>
    {plan.entry?.discovered && <DiscoverySummary review={review} />}
    {(plan.entry?.adapter || plan.entry?.discovered) && <AdapterChecks review={review} />}
    {plan.entry?.learning && (!(plan.entry.adapter || plan.entry.discovered) || proposal.baselineReview || proposal.attempts?.some(a => a.promotion)) &&
      <LearnedCases review={review} />}
    {plan.entry && <section className="card entry-trace">
      <h3 className="card-title">入口与调用链</h3>
      <p className="card-desc">{plan.entry.discovered ? "测试挂载真实控制器，模拟列表接口和发布回执，检查刷新与回执交错时的状态。上层页面仅做源码核对。" : plan.entry.adapter ? "测试挂载真实查询 Hook，调用分页操作。上层页面仅做源码核对，未模拟设备滚动。" : "点击入口筛选下方用例。测试渲染共享组件，引用它的上层页面仅做源码核对。"}</p>
      <div className="entry-actions" aria-label="按事件筛选">
        <button aria-pressed={!event} onClick={() => setEvent("")}><b>{plan.entry.binding ? "全部入口" : "全部事件"}</b><span>{red.tests.length} 条用例</span></button>
        {plan.entry.trace.routes.map(r => {
          const cases = plan.probes.filter(c => c.method.startsWith(r.event + " "));
          return <button key={r.event} aria-pressed={event === r.event} onClick={() => setEvent(r.event)}>
            <b>{label(r.event)}</b>
            <span>复现 {cases.filter(c => c.before === "failed").length} · 通过 {cases.length}</span>
          </button>;
        })}
      </div>
      <div className="entry-paths">
        {plan.entry.trace.routes.filter(r => !event || r.event === event).map(r =>
          <div key={r.event}><b>{r.event}</b><span>{r.source.split("/").pop()} · 第 {r.eventLine} 行</span>
            <code>{r.handler}{r.handler === plan.symbol ? "" : " → " + plan.symbol} · 第 {r.line} 行</code></div>)}
      </div>
      <details>
        <summary>查看上层引用与用例生成记录</summary>
        {plan.entry.trace.hosts.map(h => <p key={h.source + h.line + h.component}>
          <code>{h.source} · 第 {h.line} 行 → {h.component}</code></p>)}
        <p>生成测试数据用时 {seconds(plan.entry.generation.durationMs)}。各入口使用同一组冻结数据。</p>
        {plan.entry.previous && [...plan.entry.previous.ancestors ?? [], plan.entry.previous].map(prior =>
          <p key={prior.run}>已保留源码与测试并纳入回归　<code>{prior.run}</code></p>)}
      </details>
    </section>}
    {audit && <section className="card replay-trace">
      <h3 className="card-title">独立 AI 审查 · {seconds(audit.usage.durationMs)}</h3>
      <small>静态审查仅覆盖本轮提交给模型的代码和测试。下方的 Jest 与双端产物由本地验证进程独立检查。</small>
      <p>{audit.decision.summary}</p>
      {audit.decision.risks.map((risk, i) => <p key={i}>· {risk}</p>)}
    </section>}
    <div className="change-grid">
      <section className="card">
        <h3 className="card-title">从失败到通过</h3>
        <p className="card-desc">{plan.entry?.learning ? "初始套件只允许追加已复现的审查反例。" : "开发前锁定测试文件。"}展开任意一行，核对同一方法的结果。</p>
        <div className="replay-row replay-caption"><span>验收行为</span><span>原版本</span><span>候选</span></div>
        {selected.filter(c => controls || c.before === "failed").map(c => {
          const before = red.tests.find(t => t.method === c.method)!;
          const after = receipt.green.tests.find(t => t.method === c.method)!;
          return <details key={c.method}>
            <summary className="replay-row"><span>{plan.entry ? label(c.method.split(" ")[0]!) + " · " + c.title.replace(/^[^·]+· /, "") : c.title}</span>
              {before.status === "failed" ? <span className="badge badge-red">失败</span> : <span className="badge badge-green">通过</span>}
              <span className="badge badge-green">{after.status === "passed" ? "通过" : "异常"}</span>
            </summary>
            <div className="replay-detail"><code>{c.method}</code>
              {before.matcher && <p>修复前　<code>{before.matcher}</code>　预期 <b>{String(before.expected)}</b>　实际 <b>{String(before.actual)}</b></p>}
            </div>
          </details>;
        })}
        <button className="btn btn-secondary btn-sm" onClick={() => setControls(!controls)}>
          {controls ? "收起对照用例" : "查看 " + controlCount + " 条对照用例"}</button>
      </section>
      <section className="card change-timeline">
        <h3 className="card-title">本地开发记录</h3>
        <p className="card-desc">{plan.caller ? "函数及调用参数变更" : "单函数变更"} · 无设备验证</p>
        <ol>
          <li><b>冻结用例与基线</b><small>HEAD　{plan.head.slice(0, 10)} · {seconds(red.durationMs + baseline.durationMs)}</small></li>
          {proposal.attempts ? proposal.attempts.map((a, i) => {
            const failedTests = [...a.tests.tests, ...a.regression?.tests ?? []].filter(t => t.status === "failed");
            return <li key={a.candidateSha256} className={i + 1 < proposal.attempts!.length ? "entry-rejected" : ""}>
              <details>
                <summary><b>{a.negativeControl ? "隔离对照" : "第 " + (i + 1) + " 次预检"} · {failedTests.length ? "测试退回" :
                  a.review?.decision.verdict === "pass" ? "审查通过" : "审查退回"}</b></summary>
                <small>{a.review?.decision.summary ?? failedTests.map(t => t.method).join("、")}</small>
                <small>{a.negativeControl ? "人为设置，仅在 Jest 加载" : "生成 " + seconds(a.generation.durationMs)} · 入口 {a.tests.tests.length} 条 · 回归 {a.regression?.tests.length ?? 0} 条</small>
              </details>
            </li>;
          }) : <li><b>Codex CLI 生成候选</b><small>只读生成 · {seconds(proposal.generation.durationMs)}</small></li>}
          <li><b>独立执行回归</b><small>Jest · {seconds(receipt.green.durationMs + receipt.regression.durationMs)}</small></li>
          <li><b>静态检查通过</b><small>ESLint · TypeScript · 运行时完整性</small></li>
          <li><b>双端内置包已核验</b><small>Android 与 iOS 的输入指纹一致</small></li>
        </ol>
      </section>
    </div>
    <section className="card">
      <h3 className="card-title">待审查的代码</h3>
      <p className="card-desc">{plan.source}　·　{plan.symbol}</p>
      {original && replacement ? <div className="change-code">
        <div><b>原版本</b><pre>{original}</pre></div>
        <div><b>候选</b><pre>{replacement}</pre></div>
      </div> : <p>团队空间仅研发身份可查看代码。</p>}
      {proposal.caller && <>
        <p className="card-desc">{plan.caller?.source}　·　调用参数</p>
        <div className="change-code">
          <div><b>原版本</b><pre>{proposal.caller.original}</pre></div>
          <div><b>候选</b><pre>{proposal.caller.replacement}</pre></div>
        </div>
      </>}
      <details className="replay-all">
        <summary>查看工程回归 · {tests.length} 条</summary>
        <input type="search" aria-label="筛选回归方法" value={filter} placeholder="按用例或文件名搜索" onChange={e => setFilter(e.target.value)} />
        <div>{matches.map(t => <div className="replay-line" key={t.suite + "#" + t.method}>
          <span>{t.method}<small>{t.suite}</small></span><span className="badge badge-green">通过</span>
        </div>)}{!matches.length && <p>未匹配到用例</p>}</div>
      </details>
    </section>
    <section className="card">
      <h3 className="card-title">验收还缺哪些证据</h3>
      <div className="replay-gaps">
        {(["android", "ios"] as const).map(platform => <div key={platform}><b>{platform === "android" ? "Android" : "iOS"}</b>
          <p>Hermes 内置包 · {(receipt[platform].size / 1048576).toFixed(2)} MiB · {seconds(receipt[platform].durationMs)}。尚缺原生签名构建与设备验证。</p></div>)}
        <div><b>研发与 QA</b><p>本轮仅验证本地变更。仍需人工 Review、实际入口复测与 QA 签收。</p></div>
      </div>
    </section>
    <details className="card replay-trace">
      <summary>需求依据、证据摘要与签名</summary>
      {Object.entries({
        "需求文档": plan.requirement, "新增测试": plan.test, "Git 基线": plan.head,
        "候选源码": proposal.candidateSha256, ...(proposal.caller && { "调用文件": proposal.caller.candidateSha256 }), "冻结测试": receipt.testSha256,
        ...(plan.entry && { "测试适配器": plan.entry.harnessSha256, "样本数据": plan.entry.samplesSha256 }),
        "输入指纹": receipt.fingerprint, "iOS 内置包": receipt.ios.sha256, "Android 内置包": receipt.android.sha256,
        "开发公钥": developerFingerprint, "复核公钥": keyFingerprint, "审查公钥": auditorFingerprint ?? "待审查",
      }).map(([name, value]) => <p key={name}><b>{name}</b>　<code>{value}</code></p>)}
      <a href={"/api/project-replays/" + receipt.id} target="_blank" rel="noreferrer">查看本轮 JSON ↗</a>
    </details>
  </>;
}
