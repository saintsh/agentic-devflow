import { useEffect, useState } from "react";
import type {
  KnowledgeView,
  KnowledgeRecord,
  KnowledgeState,
} from "../../../../packages/core-types/src/engineering-knowledge";
import "./engineering-knowledge.css";

const path = "/api/engineering-knowledge";
const kinds = {
  requirement: "需求",
  incident: "线上故障",
  repair: "修复候选",
  feedback: "用户反馈",
  reference: "关联资料",
};
const owners = { qa: "QA", engineering: "研发", product: "产品" };
const states: Record<KnowledgeState, string> = {
  verified: "复测通过",
  pending: "证据不足",
  context: "仅供参考",
  expired: "已过期",
  future: "尚未生效",
  invalid: "证据失效",
  retired: "已退役",
  paused: "已暂停",
  mismatch: "范围不符",
  self: "当前需求",
  unbound: "待匹配基线",
};
const basis = {
  holdout: "独立复测通过，开发前仍须匹配模块、平台及源码基线",
  incomplete: "缺少完整交付或独立复测证据",
  reproduced: "历史版本已复现，当前版本表现待核实",
  candidate: "独立回归通过，尚未合入",
  signal: "来自脱敏反馈草稿，仍待人工复核",
  historical: "来自历史目录，现行规则待确认",
};
const inactive = (k: KnowledgeRecord) => ["invalid", "paused", "expired", "future", "retired"].includes(k.state);
type Matches = { revision: number; digest: string; hits: KnowledgeRecord[]; citations?: { id: string }[] };
async function get<T>(route: string, signal: AbortSignal, text?: string): Promise<T> {
  const res = await fetch(path + route, {
    signal,
    cache: "no-store",
    ...(text
      ? { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ text }) }
      : {}),
  });
  if (!res.ok) throw Error();
  return res.json();
}
function Entry({
  item: k,
  attached,
  related,
  onOpen,
}: {
  item: KnowledgeRecord;
  attached?: boolean;
  related?: KnowledgeRecord[];
  onOpen?: (id: string) => void;
}) {
  return (
    <details className="ek-entry">
      <summary>
        <span className="ek-kind" data-kind={k.kind}>
          {kinds[k.kind]}
        </span>
        <strong>{k.title}</strong>
        <span className="ek-state" data-off={inactive(k)} data-ok={k.state === "verified" || attached}>
          {attached ? "匹配开发基线" : states[k.state]}
        </span>
      </summary>
      <div className="ek-body">
        <p>{k.detail}</p>
        <p className="ek-hint">
          {inactive(k) ? "已退出检索与开发引用。" : ""}
          {basis[k.basis]}
        </p>
        <dl>
          <dt>归属</dt>
          <dd>
            {owners[k.owner]} · {k.scope} · {k.platforms.join(" / ") || "平台待核实"}
          </dd>
          <dt>适用范围</dt>
          <dd>
            {k.head
              ? "源码 " + k.head.slice(0, 12) + " · 树摘要 " + k.tree?.slice(0, 12)
              : k.versions.join("、") || "未登记版本"}
          </dd>
          <dt>证据时间</dt>
          <dd>
            {k.observedAt.slice(0, 10)} 至 {k.expiresAt.slice(0, 10)} 到期（UTC）
          </dd>
          {k.interfaces.length > 0 && (
            <>
              <dt>页面与符号</dt>
              <dd>{k.interfaces.join(" · ")}</dd>
            </>
          )}
          {k.files.length > 0 && (
            <>
              <dt>源码位置</dt>
              <dd>
                {k.files.map((f) => (
                  <code key={f}>{f}</code>
                ))}
              </dd>
            </>
          )}
          <dt>记录编号</dt>
          <dd>
            {k.id} {k.requirementId}
          </dd>
        </dl>
        {!!related?.length && (
          <div className="ek-links">
            {related.map((v) => (
              <button type="button" className="btn btn-sm btn-secondary" key={v.id} onClick={() => onOpen?.(v.id)}>
                关联 · {v.title} ({states[v.state]})
              </button>
            ))}
          </div>
        )}
        <details>
          <summary>核对来源 · {k.evidence.length} 项</summary>
          {k.evidence.map((e) => (
            <p key={e.label}>
              <strong>{e.label}</strong>
              <code>{e.hash}</code>
            </p>
          ))}
        </details>
      </div>
    </details>
  );
}
export function RequirementKnowledge({ id }: { id: string }) {
  const [result, setResult] = useState<Matches>(),
    [failed, setFailed] = useState(false);
  useEffect(() => {
    const ctrl = new AbortController();
    get<Matches>("/requirements/" + encodeURIComponent(id), ctrl.signal)
      .then(setResult)
      .catch(() => {
        if (!ctrl.signal.aborted) setFailed(true);
      });
    return () => ctrl.abort();
  }, [id]);
  if (failed) return <p role="alert">历史依据暂不可用，开发前将重新核验。</p>;
  if (!result) return null;
  return (
    <section className="ek ek-near" aria-label="需求历史依据">
      <strong>需求历史依据 · {result.hits.length} 条相关记录</strong>
      <p>当前匹配开发条件 {result.citations?.length ?? 0} 条，实际调用前会重新核对。</p>
      {result.hits.map((k) => (
        <Entry key={k.id} item={k} attached={result.citations?.some((c) => c.id === k.id)} />
      ))}
    </section>
  );
}
export function EngineeringKnowledgeView() {
  const [v, setView] = useState<KnowledgeView>(),
    [hits, setHits] = useState<KnowledgeRecord[]>();
  const [input, setInput] = useState(""),
    [query, setQuery] = useState(""),
    [pick, setPick] = useState(""),
    [filter, setFilter] = useState("all");
  const [count, setCount] = useState(10),
    [update, setUpdate] = useState(0),
    [error, setError] = useState(false),
    [loading, setLoading] = useState(true);
  useEffect(() => {
    const ctrl = new AbortController();
    setLoading(true);
    setError(false);
    Promise.all([get<KnowledgeView>("", ctrl.signal), query ? get<Matches>("/search", ctrl.signal, query) : undefined])
      .then(([data, results]) => {
        if (ctrl.signal.aborted) return;
        if (results && (data.digest !== results.digest || data.revision !== results.revision)) throw Error();
        setView(data);
        setHits(results?.hits);
        setLoading(false);
      })
      .catch(() => {
        if (!ctrl.signal.aborted) {
          setError(true);
          setLoading(false);
        }
      });
    return () => ctrl.abort();
  }, [query, update]);
  function reset() {
    setPick("");
    setQuery("");
    setInput("");
    setCount(10);
    setFilter("all");
    setUpdate((n) => n + 1);
  }
  if (error)
    return (
      <div role="alert">
        工程知识核验失败。
        <button className="btn btn-secondary" onClick={reset}>
          重新核对
        </button>
      </div>
    );
  if (!v) return <p role="status">正在核对知识来源…</p>;
  const items = v.items,
    disabled = items.filter(inactive).length;
  const stats = [
    ["全部记录", items.length],
    ["复测通过", items.filter((k) => k.state === "verified").length],
    ["仅供参考", items.filter((k) => k.state === "context").length],
    ["证据不足", items.filter((k) => k.state === "pending").length],
    ["已停用", disabled],
  ] as const;
  const matched = pick
    ? items.filter((k) => k.id === pick)
    : (hits ?? items).filter((k) => filter === "all" || (filter === "off" ? inactive(k) : k.kind === filter));
  const display =
    hits || pick
      ? matched
      : matched.toSorted(
          (a, b) =>
            Number(inactive(a)) - Number(inactive(b)) ||
            Number(b.state === "verified") - Number(a.state === "verified") ||
            a.kind.localeCompare(b.kind) ||
            a.id.localeCompare(b.id)
        );
  return (
    <section className="ek" aria-label="工程知识库">
      <header>
        <div>
          <h1>工程知识库</h1>
          <p>
            {v.product} · 本地快照 · 修订 {v.revision} · {v.asOf.slice(0, 10)} 核验
          </p>
        </div>
        <button type="button" className="btn btn-secondary btn-sm" onClick={() => setUpdate((n) => n + 1)}>
          重新核对
        </button>
      </header>
      <div className="ek-stats">
        {stats.map(([label, n]) => (
          <div key={label}>
            {label}
            <b>{n}</b>
          </div>
        ))}
      </div>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          setPick("");
          setFilter("all");
          setQuery(input.trim());
          setCount(10);
          setUpdate((n) => n + 1);
        }}
      >
        <input
          className="input"
          type="search"
          value={input}
          aria-label="检索工程知识"
          maxLength={4096}
          onChange={(e) => setInput(e.target.value)}
          placeholder="描述问题，或输入接口名、源码符号"
        />
        <button className="btn" disabled={loading || !input.trim()}>
          检索
        </button>
        <button className="btn btn-secondary" type="button" onClick={reset}>
          重置
        </button>
      </form>
      <nav aria-label="筛选工程知识">
        {Object.entries({ all: "全部", ...kinds, off: "已停用" }).map(([value, label]) => (
          <button
            type="button"
            key={value}
            aria-pressed={filter === value && !pick}
            onClick={() => {
              setPick("");
              setCount(10);
              setFilter(value);
              if (value === "off") {
                setQuery("");
                setInput("");
              }
            }}
          >
            {label}
          </button>
        ))}
      </nav>
      <div className="ek-heading">
        <strong>
          {pick ? "关联记录" : query ? "检索结果" : "知识目录"} · {display.length}
        </strong>
        {pick ? (
          <button className="btn btn-secondary btn-sm" onClick={() => setPick("")}>
            返回列表
          </button>
        ) : (
          <span>{query ? "按相关度显示前 8 条" : "展开条目查看限制与依据"}</span>
        )}
      </div>
      {loading ? (
        <p role="status">正在核验…</p>
      ) : display.length ? (
        <div className="ek-list">
          {display.slice(0, count).map((k) => (
            <Entry
              item={k}
              key={k.id}
              related={items.filter((other) => k.related.includes(other.id) || other.related.includes(k.id))}
              onOpen={setPick}
            />
          ))}
        </div>
      ) : (
        <p role="status">没有匹配的记录，请调整关键词或筛选条件。</p>
      )}
      {!loading && display.length > count && (
        <button className="btn btn-secondary" onClick={() => setCount((n) => n + 10)}>
          再显示 10 条
        </button>
      )}
      {!!v.changes.length && (
        <details>
          <summary>治理记录 · {v.revision}</summary>
          {v.changes.map((c) => (
            <p key={c.revision}>
              {c.at} · {c.id} · {c.action} · {c.reason}
            </p>
          ))}
        </details>
      )}
      <footer>
        本页仅供查阅。开发时另行核对来源、模块、平台和源码基线。已停用条目不进入检索。
        <br />
        档案摘要 {v.digest.slice(0, 16)}
      </footer>
    </section>
  );
}
