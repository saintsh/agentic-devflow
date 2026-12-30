import { useState, useEffect } from "react";
import type { FeedbackView, FeedbackTopic } from "../../../../packages/core-types/src/feedback-intake";
import "./feedback-intake.css";

const kinds = { requirement: "需求", defect: "缺陷", clarify: "待补证", praise: "好评" };
const status = {
  related: "相关需求",
  candidate: "待核对",
  "same-record": "同一历史记录",
  incompatible: "平台或版本不符，已排除",
};
const refs = { requirement: "需求", incident: "线上故障", fix: "历史修复" };
type Preview = (draft: { title: string; prd: string }) => void;

export function FeedbackIntakeView({ onPreview }: { onPreview: Preview }) {
  const [report, setReport] = useState<FeedbackView>();
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    const ctrl = new AbortController();
    fetch("/api/feedback-intake", { signal: ctrl.signal, cache: "no-store" })
      .then((r) => {
        if (!r.ok) throw Error();
        return r.json();
      })
      .then(setReport)
      .catch(() => {
        if (!ctrl.signal.aborted) setFailed(true);
      });
    return () => ctrl.abort();
  }, []);
  if (failed) return <p role="alert">无法读取本机反馈回执，请检查启动配置。</p>;
  if (!report) return <p role="status">正在核对反馈回执…</p>;
  return <Inbox report={report} onPreview={onPreview} />;
}

function Inbox({ report: r, onPreview }: { report: FeedbackView; onPreview: Preview }) {
  const [filter, setFilter] = useState("all"),
    [query, setQuery] = useState(""),
    [selected, setSelected] = useState("");
  const c = r.counts;
  const dates = r.entries.flatMap((e) => (e.day ? [e.day] : [])).sort();
  const single = (t: FeedbackTopic) => !!t.draft && t.members.length === 1;
  const filtered = r.topics
    .filter(
      (t) =>
        (filter === "all" || t.kind === filter || (filter === "single" && single(t))) &&
        [
          t.title,
          t.observation,
          ...t.members,
          ...t.links.flatMap((l) => [l.ref, r.catalog.find((c) => c.ref === l.ref)?.title]),
        ]
          .join(" ")
          .toLowerCase()
          .includes(query.trim().toLowerCase())
    )
    .sort((a, b) => Number(!!b.draft) - Number(!!a.draft) || b.members.length - a.members.length);
  const current = filtered.find((t) => t.key === selected) ?? filtered[0];
  const metrics = [
    ["独立反馈", c.unique],
    ["重复展示", c.duplicates],
    ["多诉求", c.multi],
    ["需求草稿", c.requirements],
    ["缺陷草稿", c.defects],
  ] as const;
  return (
    <section className="fi" aria-label="用户反馈治理">
      <header>
        <div>
          <h1>用户反馈治理</h1>
          <p>
            {r.product} · {r.source === "store" ? "商店评论" : "历史反馈记录"} · {c.received} 条记录
            {dates.length > 0 && (
              <span className="fi-date">
                {" "}
                · {dates[0]} 至 {dates.at(-1)}
              </span>
            )}
          </p>
        </div>
        <span className="fi-tag">本机回放 · 待人工评审</span>
      </header>
      <dl className="fi-metrics">
        {metrics.map(([label, n]) => (
          <div key={label}>
            <dt>{label}</dt>
            <dd>{n}</dd>
          </div>
        ))}
      </dl>
      <div className="fi-tools">
        <div aria-label="按类型筛选" role="group">
          {Object.entries({ all: "全部", ...kinds }).map(([key, label]) => (
            <button
              key={key}
              type="button"
              aria-pressed={filter === key}
              onClick={() => {
                setFilter(key);
                setSelected("");
              }}
            >
              {label} <b>{key === "all" ? r.topics.length : r.topics.filter((t) => t.kind === key).length}</b>
            </button>
          ))}
          <button
            type="button"
            aria-pressed={filter === "single"}
            onClick={() => {
              setFilter("single");
              setSelected("");
            }}
          >
            单条反馈草稿 <b>{r.topics.filter(single).length}</b>
          </button>
        </div>
        <input
          type="search"
          className="input"
          value={query}
          onChange={(e) => {
            setQuery(e.target.value);
            setSelected("");
          }}
          placeholder="查找主题、关联或反馈编号"
          aria-label="搜索反馈主题"
        />
      </div>
      {current ? (
        <div className="fi-columns">
          <div className="fi-index">
            <div>
              <strong>主题 · {filtered.length}</strong>
              <span>独立反馈数</span>
            </div>
            <nav aria-label="反馈主题">
              {filtered.map((t) => (
                <button
                  key={t.key}
                  type="button"
                  aria-current={t.key === current.key}
                  onClick={() => setSelected(t.key)}
                >
                  <span>
                    <small data-kind={t.kind}>{kinds[t.kind]}</small>
                    {t.title}
                  </span>
                  <b>{t.members.length}</b>
                </button>
              ))}
            </nav>
            <select
              className="input"
              aria-label="选择反馈主题"
              value={current.key}
              onChange={(e) => setSelected(e.target.value)}
            >
              {filtered.map((t) => (
                <option key={t.key} value={t.key}>
                  {t.title} · {t.members.length}
                </option>
              ))}
            </select>
          </div>
          <Draft
            key={current.key}
            report={r}
            topic={current}
            onPreview={onPreview}
            onMember={(id) => {
              setQuery(id);
              setFilter("all");
            }}
          />
        </div>
      ) : (
        <div className="fi-empty" role="status">
          没有匹配的主题。
          <button
            className="btn btn-secondary"
            onClick={() => {
              setFilter("all");
              setQuery("");
            }}
          >
            清除筛选
          </button>
        </div>
      )}
      <footer>
        同一反馈可涉及多个主题。关联线索需核实，反馈量不代表优先级。
        <br />
        {r.turn.cli} · 回执 {r.digest.slice(0, 16)}
      </footer>
    </section>
  );
}
function Draft({
  report: r,
  topic: t,
  onPreview,
  onMember,
}: {
  report: FeedbackView;
  topic: FeedbackTopic;
  onPreview: Preview;
  onMember: (id: string) => void;
}) {
  const [priority, setPriority] = useState("");
  const entries = r.entries.filter((e) => t.members.includes(e.id));
  const links = [...new Set(t.links.map((l) => l.ref))].map((ref) => {
    const matches = t.links.filter((l) => l.ref === ref);
    const groups = new Map<string, { ids: string[]; status: keyof typeof status; reason: string }>();
    for (const link of matches) {
      const key = link.status + "/" + link.reason;
      const group = groups.get(key) ?? { ids: [], status: link.status, reason: link.reason };
      group.ids.push(link.id);
      groups.set(key, group);
    }
    return { item: r.catalog.find((c) => c.ref === ref)!, count: matches.length, rows: [...groups.values()] };
  });
  const versions = [...new Set(entries.map((e) => e.version ?? "未知"))];
  const qa = t.kind === "defect";
  const title = (qa ? "疑似缺陷 · " : "") + t.title;
  const description = [
    "## 反馈背景",
    ...(entries.length === 1 ? ["仅有一条反馈，影响范围待核实。"] : []),
    t.observation,
    "## " + (qa ? "预期表现" : "建议目标"),
    t.target,
    "## " + (qa ? "拟复现与回归检查" : "建议验收条件"),
    ...t.checks.map((s) => "- " + s),
    "## 待核实",
    t.question,
    "## 关联线索",
    ...links.flatMap(({ item, rows }) =>
      rows.map((l) => "- " + l.ids.join("、") + " · " + item.title + "（" + status[l.status] + "）" + l.reason)
    ),
    links.length ? "" : "暂无。",
    "## 来源",
    r.product + " · " + t.draft?.id + " · " + t.members.join(" / "),
    "反馈版本 " + versions.join("、") + " · 本地回执 " + r.digest,
    priority ? "产品建议优先级 " + priority : "优先级待确认",
    qa ? "待 QA 复现，尚未确认故障或根因。" : "提交前请核对已有需求与当前产品策略。",
  ]
    .filter(Boolean)
    .join("\n");
  function download() {
    const blob = new Blob([title + "\n\n" + description], { type: "text/plain;charset=utf-8" });
    const link = document.createElement("a");
    link.href = URL.createObjectURL(blob);
    link.download = t.draft!.id + ".txt";
    link.click();
    setTimeout(() => URL.revokeObjectURL(link.href), 1000);
  }
  return (
    <article className="fi-detail">
      <div className="fi-meta">
        <small data-kind={t.kind}>
          {kinds[t.kind]}
          {t.draft ? "草稿" : ""}
        </small>
        <span>{t.draft ? (qa ? "待 QA 复现" : "待产品评审") : "未生成草稿"}</span>
        {t.draft && entries.length === 1 && <span className="fi-tag">仅一条反馈</span>}
        <span>
          {entries.length} 条反馈 · {versions.includes("未知") ? "版本待核实" : versions.length + " 个版本"}
        </span>
      </div>
      <h2>{t.title}</h2>
      <p>{t.observation}</p>
      {t.draft && (
        <>
          <h3>{qa ? "预期表现" : "建议目标"}</h3>
          <p>{t.target}</p>
          <h3>{qa ? "拟复现与回归检查" : "建议验收条件"}</h3>
          <ol>
            {t.checks.map((c) => (
              <li key={c}>{c}</li>
            ))}
          </ol>
        </>
      )}
      {t.question && (
        <p className="fi-question">
          <strong>待核实</strong>　{t.question}
        </p>
      )}
      {links.length > 0 && (
        <>
          <h3>关联记录</h3>
          {links.map(({ item, rows, count }) => (
            <details key={item.ref}>
              <summary>
                {refs[item.kind]} · {item.title}　{count} 条线索
              </summary>
              <p>{item.scope}</p>
              {rows.map((l) => (
                <p key={l.ids[0]}>
                  <strong>
                    {l.ids.join("、")} · {status[l.status]}
                  </strong>
                  　{l.reason}
                </p>
              ))}
              <code>
                {item.ref} · {item.evidenceHash.slice(0, 16)}
              </code>
            </details>
          ))}
        </>
      )}
      <details>
        <summary>反馈依据 · {entries.length} 条</summary>
        <p>点击编号查看同一条反馈下的所有主题。</p>
        {entries.map((e) => (
          <div className="fi-row" key={e.id}>
            <button type="button" onClick={() => onMember(e.id)}>
              {e.id}
            </button>
            <span>
              {e.day} · {e.platform} · {e.version ?? "版本未知"}
            </span>
            <span>{e.copies > 1 ? "已归并 " + e.copies + " 次展示" : "单次展示"}</span>
          </div>
        ))}
      </details>
      {t.draft && (
        <div className="fi-actions">
          <button type="button" className="btn btn-secondary btn-sm" onClick={download}>
            导出草稿
          </button>
          {!qa && (
            <>
              <select
                className="input"
                aria-label="产品建议优先级"
                value={priority}
                onChange={(e) => setPriority(e.target.value)}
              >
                <option value="">选择优先级</option>
                {["P0", "P1", "P2", "P3"].map((p) => (
                  <option key={p}>{p}</option>
                ))}
              </select>
              <button
                type="button"
                className="btn btn-sm"
                disabled={!priority}
                onClick={() => onPreview({ title, prd: description })}
              >
                预填需求表单
              </button>
            </>
          )}
        </div>
      )}
    </article>
  );
}
