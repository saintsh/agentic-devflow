import { useEffect, useState } from "react";
import type { ProjectReplayReview, ReplayReport } from "../../../../packages/core-types/src/project-replay";
import type { ChangeReview } from "../../../../packages/core-types/src/project-change";
import type { ReuseReview } from "../../../../packages/core-types/src/page-reuse";
import { PageReuseView } from "./PageReuseView";
import { ProjectChangeView } from "./ProjectChangeView";
import "./project-replay.css";

const base = "/api/project-replays";
const short = (s: string) => s.slice(0, 10);
type Test = ReplayReport["tests"][number];

export function ProjectReplayView() {
  const [runs, setRuns] = useState<string[]>([]);
  const [labels, setLabels] = useState<Record<string, string>>({});
  const [run, setRun] = useState("");
  const [review, setReview] = useState<ProjectReplayReview | ChangeReview | ReuseReview>();
  const [error, setError] = useState(false);
  const [refresh, setRefresh] = useState(0);

  useEffect(() => {
    const controller = new AbortController();
    const get = async (url: string) => {
      const response = await fetch(url, { signal: controller.signal, cache: "no-store" });
      if (!response.ok) throw Error();
      return response.json();
    };
    (async () => {
      setError(false);
      setReview(undefined);
      if (!run) {
        const { runs, labels } = await get(base);
        if (controller.signal.aborted) return;
        setLabels(labels ?? {});
        if (!runs.length) throw Error();
        const selected = window.location.hash.split("/")[1];
        setRuns(runs);
        if (selected && !runs.includes(selected)) throw Error();
        setRun(selected || runs[0]);
      } else {
        const data = await get(base + "/" + run);
        if (!controller.signal.aborted) setReview(data);
      }
    })().catch(() => { if (!controller.signal.aborted) setError(true); });
    return () => controller.abort();
  }, [run, refresh]);

  return <div className="project-replay">
    <div className="replay-tools">
      <label>证据轮次 <select aria-label="证据轮次" value={run} onChange={e => {
        setReview(undefined);
        setRun(e.target.value);
        history.replaceState(null, "", "#project-replays/" + e.target.value);
      }}>{runs.map(id => <option key={id} value={id}>{labels[id] && labels[id] + " · "}{short(id)}</option>)}</select></label>
      <button className="btn btn-secondary btn-sm" onClick={() => setRefresh(n => n + 1)}>重新验签</button>
    </div>
    {error ? <div className="card" role="alert">证据不可用。请核对本轮公钥、报告和证据文件后重新验签。</div>
      : !review ? <div role="status">正在核对签名和文件摘要…</div>
      : "reuse" in review ? <PageReuseView key={run} review={review} />
      : "proposal" in review ? <ProjectChangeView key={run} review={review} />
      : <Evidence key={run} review={review} />}
  </div>;
}

function Status({ test }: { test: Test }) {
  return test.status === "passed" ? <span className="badge badge-green">通过</span> :
    <span className="badge badge-red">失败</span>;
}

function Evidence({ review }: { review: ProjectReplayReview }) {
  const { receipt: r, reports, result, keyFingerprint } = review;
  const { profile: p } = r;
  const { design: d } = p;
  const link = "https://www.figma.com/design/" + d.fileKey + "?node-id=" + d.frame.replace(":", "-");
  const image = base + "/" + r.id + "/" + d.sha256 + ".png";
  const total = reports.regression.tests.length;
  const succeeded = reports.after.tests.filter(t => t.status === "passed").length;
  const [search, setSearch] = useState("");
  const matches = reports.regression.tests.filter(t => (t.suite + " " + t.method).toLowerCase().includes(search.toLowerCase()));
  const oldPackage = {
    "id-mismatch": "本机旧包元数据与应用 ID 不符，已排除",
    missing: "缺少本机包元数据", "id-only": "本机包 ID 一致，尚未核实来源", unreadable: "本机包元数据无法核对",
  }[r.android.localOutput];
  return <>
    <header className="replay-head">
      <div><b>{p.project}　/　{p.reqId}</b><span className="badge badge-indigo">已验签</span>
        <time>{new Date(r.executedAt).toLocaleString("zh-CN")}</time></div>
      <h2>{p.title}</h2>
      <p>{p.scenario}</p>
    </header>
    <div className="replay-metrics">
      <div><span>旧版本对照</span><strong>{result.reproduced ? "按预期复现" : "与预期不符"}</strong></div>
      <div><span>修复后用例</span><strong>{succeeded} / {reports.after.tests.length}</strong></div>
      <div><span>工程回归 · {p.suites.length} 个套件</span><strong>{result.regressionPassed} / {total}</strong></div>
      <div><span>双端提测与集成</span><strong>未放行</strong></div>
    </div>
    <div className="replay-layout">
      <div className="replay-stack">
        <section className="card">
          <h3 className="card-title">同一组用例，两个源码版本　<span className={"badge " + (result.passed ? "badge-green" : "badge-red")}>
            {result.passed ? "JS 验证通过" : "JS 验证未通过"}</span></h3>
          <p className="card-desc">仅替换 {p.source.split("/").pop()}，其余文件固定在 {short(p.head)}。点击用例查看方法和断言。</p>
          <div className="replay-row replay-caption"><span>验收条件</span><span>修复前</span><span>修复后</span></div>
          {p.probes.map(c => {
            const before = reports.before.tests.find(t => t.method === c.method)!;
            const after = reports.after.tests.find(t => t.method === c.method)!;
            return <details key={c.method} open={before.status === "failed" || after.status === "failed"}>
              <summary className="replay-row"><span>{c.title}</span><Status test={before} /><Status test={after} /></summary>
              <div className="replay-detail"><code>{c.method}</code>
                <p>修复前预期{c.before === "failed" ? "失败" : "通过"}{c.failure && " · 已固定失败断言"}</p>
                {[before, after].map((t, i) => t.matcher && <p key={i}>{i ? "修复后" : "修复前"} · {t.matcher}
                  {t.expected !== undefined && <>　预期 <code>{JSON.stringify(t.expected)}</code></>}
                  {t.actual !== undefined && <>　实际 <code>{JSON.stringify(t.actual)}</code></>}</p>)}
              </div>
            </details>;
          })}
        </section>
        <section className="card">
          <h3 className="card-title">工程原有测试</h3>
          {p.checks.map(c => <details key={c.method + c.suite}>
            <summary className="replay-line"><span>{c.title}</span>
              <Status test={reports.regression.tests.find(t => t.method === c.method && t.suite === c.suite)!} /></summary>
            <div className="replay-detail"><code>{c.suite}<br />{c.method}</code></div>
          </details>)}
          <details className="replay-all">
            <summary>查看全部 {total} 条结果</summary>
            <input placeholder="按方法或文件名筛选" aria-label="筛选工程用例" value={search} onChange={e => setSearch(e.target.value)} />
            <div>{matches.map(t => <div className="replay-line" key={t.suite + t.method}>
              <span>{t.method}<small>{t.suite.split("/").pop()}</small></span><Status test={t} />
            </div>)}{!matches.length && <p>未匹配到用例</p>}</div>
          </details>
        </section>
      </div>
      <aside className="card replay-design">
        <h3 className="card-title">设计参考</h3>
        <p className="card-desc">{d.width} × {d.height}　·　待端侧比对</p>
        <a href={image} target="_blank" rel="noreferrer"><img src={image} alt="已核验摘要的 Figma 画板，非设备截图" /></a>
        <a href={link} target="_blank" rel="noreferrer">在 Figma 查看画板 ↗</a>
        <small>画板 {d.frame}　节点 {d.node}</small>
      </aside>
    </div>
    <section className="card">
      <h3 className="card-title">提测前仍需核验</h3>
      <div className="replay-gaps">
        <div><b>Android</b><p>{oldPackage}。需要匹配本轮源码的签名构建与安装冒烟。</p></div>
        <div><b>iOS</b><p>已记录宿主声明和内置包摘要。仍缺签名构建与安装冒烟。</p></div>
        <div><b>设计与 QA</b><p>仍需正式基线、端侧画面、操作复测和 {p.environment.toUpperCase()} 联调。尚未签收。</p></div>
      </div>
    </section>
    <details className="card replay-trace">
      <summary>源码版本、运行环境与证据摘要</summary>
      <p>React Native {r.reactNative} · Jest {r.jestVersion} · Node {r.nodeVersion} · 共 {reports.before.durationMs + reports.after.durationMs + reports.regression.durationMs} ms</p>
      {Object.entries({ "对照文件来自": r.parent, "修复提交": p.fix, "工程 HEAD": p.head, "工程树": r.tree,
        "回放文件": p.source, "Android 声明": p.android.appId, "iOS 声明": p.ios.appId,
        "Android 内置包": r.android.bundleSha256, "iOS 内置包": r.ios.bundleSha256,
        "独立用例": p.probeSha256, "设计图片": d.sha256, "签名公钥": keyFingerprint }).map(([k,v]) =>
          <p key={k}><b>{k}</b>　<code>{v}</code></p>)}
      <a href={base + "/" + r.id} target="_blank" rel="noreferrer">查看本轮 JSON ↗</a>
    </details>
  </>;
}
