import { useEffect, useLayoutEffect, useRef, useState } from "react";
import type { ProductRequest, ProductDecision, ProductStage } from "../../../../packages/core-types/src/index";
import { ProductRequestSchema } from "../../../../packages/core-types/src/product-intake";
import { localArchive, nextStep, number, type ProductDesk as Desk } from "../lib/product";
import { QuickFind } from "../components/QuickFind";
import { productIndex, type ProductTarget } from "../lib/finder";
import { Icon } from "../components/Icon";
import { ProductReview, roleName } from "./ProductReview";
import { ProductInsights, ProductReadinessPanel } from "./ProductResults";
import "./product-delivery.css";

const pages = { batch: "交付进度", release: "版本准入", insights: "批次洞察" };
const readPage = () => {
  const key = window.location.hash.slice(1);
  return Object.hasOwn(pages, key) ? (key as keyof typeof pages) : "batch";
};
const phases: Record<ProductStage, string> = {
  received: "已收件",
  analysis: "工程分析",
  acceptance: "验收设计",
  qualification: "基线预检",
  registration: "授权登记",
  queue: "等待派发",
  generation: "自主开发",
  public: "公开验收",
  target: "目标运行库",
  independent: "独立验收",
  rebuild: "工程复建",
  receipt: "交付回执",
};
const labels = {
  running: "进行中",
  blocked: "已阻断",
  delivered: "已交付候选",
  clarify: "待澄清",
  interrupted: "已中断",
};
class IdentityNeeded extends Error {}
async function fetchDesk(token: string, request?: ProductRequest | ProductDecision) {
  const response = await fetch(request && "action" in request ? "/api/product-reviews" : "/api/product-delivery", {
    cache: "no-store",
    redirect: "error",
    headers: {
      ...(token ? { authorization: "Bearer " + token } : {}),
      ...(request ? { "content-type": "application/json" } : {}),
    },
    ...(request ? { method: "POST", body: JSON.stringify(request) } : {}),
  });
  const payload = await response.json();
  if (response.status === 401 || (!request && response.status === 403))
    throw new IdentityNeeded(payload.error || "请重新登录");
  if (!response.ok) throw Error(payload.error || "工作台暂不可用");
  return payload as Desk;
}
export default function ProductDelivery() {
  const [desk, setDesk] = useState<Desk>();
  const [title, setTitle] = useState(""),
    [prd, setPrd] = useState(""),
    [busy, setBusy] = useState(false);
  const [error, setError] = useState(""),
    [readError, setReadError] = useState(false);
  const [login, setLogin] = useState(false),
    [token, setToken] = useState("");
  const [page, setPage] = useState(readPage);
  useEffect(() => {
    const change = () => {
      setPage(readPage());
      window.scrollTo(0, 0);
    };
    window.addEventListener("hashchange", change);
    return () => window.removeEventListener("hashchange", change);
  }, []);
  useEffect(() => {
    document.title = (login ? "团队登录" : pages[page]) + " · ClientAgentOS";
  }, [page, login]);
  const [jump, setJump] = useState<ProductTarget>();
  useEffect(() => {
    if (!jump?.ticket || page !== jump.page) return;
    const frame = requestAnimationFrame(() => {
      const row = document.getElementById("find-" + page + "-" + jump.ticket);
      row?.focus({ preventScroll: true });
      row?.scrollIntoView({ block: "center" });
      setJump(undefined);
    });
    return () => cancelAnimationFrame(frame);
  }, [jump, page]);
  const epoch = useRef(0);
  const [sending, setSending] = useState(false);
  function logout() {
    epoch.current++;
    setToken("");
    setJump(undefined);
    setDesk(undefined);
    setLogin(true);
    setError("");
    setTitle("");
    setPrd("");
  }
  async function issue(value: ProductRequest | ProductDecision) {
    if (sending) throw Error("请等待上一项处理完成。");
    if (readError || !desk) throw Error("正在重新连接，请稍后重试。");
    setSending(true);
    const n = ++epoch.current;
    try {
      const next = await fetchDesk(token, value);
      if (epoch.current === n) {
        epoch.current++;
        setDesk(next);
        setReadError(false);
      }
    } catch (e) {
      if (epoch.current === n && e instanceof IdentityNeeded) logout();
      throw e;
    } finally {
      setSending(false);
    }
  }
  useEffect(() => {
    if (login) return;
    let active = true;
    let timer: number;
    const refresh = async () => {
      const current = epoch.current;
      try {
        const next = await fetchDesk(token);
        if (active && current === epoch.current) {
          setDesk(next);
          setReadError(false);
        }
      } catch (e) {
        if (active && current === epoch.current) {
          if (e instanceof IdentityNeeded) {
            logout();
            return;
          }
          setReadError(true);
        }
      }
      if (active) timer = window.setTimeout(refresh, 2400);
    };
    void refresh();
    return () => {
      active = false;
      window.clearTimeout(timer);
    };
  }, [login, token]);
  if (login)
    return (
      <div className="product-desk">
        <main>
          <div className="product-layout review-login">
            <form
              onSubmit={async (e) => {
                e.preventDefault();
                if (busy) return;
                const form = e.currentTarget,
                  raw = String(new FormData(form).get("credential") ?? "").trim();
                form.reset();
                setBusy(true);
                try {
                  const view = await fetchDesk(raw);
                  epoch.current++;
                  setToken(raw);
                  setDesk(view);
                  setLogin(false);
                  setError("");
                  setReadError(false);
                } catch {
                  setError("团队凭证无效或已过期，请重试。");
                } finally {
                  setBusy(false);
                }
              }}
            >
              <h2>团队交付工作台</h2>
              <label>
                短期访问凭证
                <input type="password" name="credential" autoComplete="off" required maxLength={8192} />
              </label>
              <small>在当前窗口内验证身份。退出或刷新后需要重新登录。</small>
              {error && <p role="alert">{error}</p>}
              <button disabled={busy}>进入工作台</button>
            </form>
          </div>
        </main>
      </div>
    );
  const team = desk?.team;
  const closed = !!desk && desk.rows.length >= desk.planned;
  const request = ProductRequestSchema.safeParse({ title, prdMarkdown: prd });
  const archive = desk && !readError ? localArchive(desk) : undefined;
  const intro =
    page === "release"
      ? "按封版范围核对工程回执、双端验收和人员签收，发布授权需单独完成。"
      : page === "insights"
        ? "原始批次按冻结目标核算。后续复验单独记录，保留首次交付结果。"
        : team
          ? "意见绑定当前工程回执。发起修订后，新稿需重新通过工程验收和团队复核。"
          : closed
            ? "本批需求已全部登记。以下统计按原始交付批次计算，工程候选仍需单独验收和发布授权。"
            : "提交原始需求，平台将自动定位业务入口、设计验收用例并验证修改。";
  return (
    <div className="product-desk">
      <header>
        <div>
          <span>
            <Icon name="layers" size={21} /> ClientAgentOS
          </span>
          <span className="prd-desk-title">自主交付工作台</span>
        </div>
        {desk && !readError && (
          <QuickFind
            placeholder="查找需求、回执或页面"
            index={() => productIndex(desk, archive)}
            go={(target) => {
              setJump(target.ticket ? target : undefined);
              if (page !== target.page) window.location.hash = target.page;
              else if (!target.ticket) window.scrollTo(0, 0);
            }}
          />
        )}
        {team ? (
          <div className="review-actor">
            {team.mode === "isolated" ? "隔离身份演练" : "团队空间"}　·　{roleName(team.role)}　
            <button type="button" onClick={logout}>
              退出
            </button>
          </div>
        ) : (
          <small>本机隔离环境　·　无设备验证</small>
        )}
      </header>
      <main>
        <nav aria-label="交付导航" className="prd-nav">
          {(Object.keys(pages) as (keyof typeof pages)[]).map((key) => (
            <a key={key} href={"#" + key} aria-current={page === key ? "page" : undefined}>
              <Icon name={key === "batch" ? "board" : key === "release" ? "shield" : "chart"} size={17} />
              {pages[key]}
            </a>
          ))}
        </nav>
        <div className="product-intro">
          <p>
            Reference　 /　 Android + iOS
            {archive && (
              <span className="dl-tag" data-tone="info">
                M9 {page === "release" ? "封版档案" : "原始批次"} · 只读
              </span>
            )}
          </p>
          <h1>
            {page !== "batch"
              ? pages[page]
              : team
                ? "团队交付与复核"
                : closed
                  ? "本批交付记录"
                  : "从产品需求到工程候选"}
          </h1>
          <span>{intro}</span>
        </div>
        {readError && <p role="alert">读取进度失败，正在重新连接。已暂停提交与准入核对，已提交的任务无需重发。</p>}
        {!desk && !readError && <p role="status">正在读取交付记录…</p>}
        {desk && !readError && page === "release" && <ProductReadinessPanel desk={desk} archive={archive} />}
        {desk && !readError && page === "insights" && <ProductInsights desk={desk} archive={archive} />}
        <div hidden={page !== "batch"}>
          {page === "batch" && desk && !readError && (
            <ProductReadinessPanel desk={desk} archive={archive} compact />
          )}
          {desk && (
            <div className={closed && !team ? "product-layout prd-full" : "product-layout"}>
              {!team && closed ? null : team && (closed || team.role !== "requester") ? (
                <section className="review-guide">
                  <h2>{roleName(team.role)}工作区</h2>
                  <p>
                    {team.role === "requester"
                      ? "先确认需求边界，或在待澄清项中写明产品决定。"
                      : team.role === "designer"
                        ? "核对交互、文案和视觉细节。需要修改时，请注明页面与复现路径。"
                        : team.role === "qa"
                          ? "核对业务场景、异常恢复及回归范围。退回时请写明复现步骤和预期结果。"
                          : "查看当前版本、工程凭据和团队处理进度。"}
                  </p>
                  <p>
                    {team.mode === "isolated"
                      ? "隔离身份的确认仅用于演练，不计入真实签收。"
                      : "团队确认与设备验收、发布授权分别核对。"}
                  </p>
                </section>
              ) : (
                <form
                  onSubmit={async (e) => {
                    e.preventDefault();
                    if (busy || closed || readError || !request.success || (team && team.role !== "requester"))
                      return;
                    setBusy(true);
                    setError("");
                    try {
                      await issue({ title, prdMarkdown: prd });
                      setTitle("");
                      setPrd("");
                    } catch (err) {
                      setError(err instanceof Error ? err.message : "提交状态未知，请核对进度。");
                    } finally {
                      setBusy(false);
                    }
                  }}
                >
                  <h2>提交产品需求</h2>
                  <label>
                    需求标题
                    <input
                      name="title"
                      placeholder="概括用户要完成的操作"
                      value={title}
                      onChange={(e) => setTitle(e.target.value)}
                      required
                      maxLength={180}
                      disabled={busy || closed}
                    />
                  </label>
                  <label>
                    产品描述
                    <textarea
                      name="prd"
                      placeholder="用户在什么情况下遇到什么问题？请说明期望行为，以及哪些行为应当保持不变。"
                      value={prd}
                      onChange={(e) => setPrd(e.target.value)}
                      required
                      minLength={20}
                      maxLength={5000}
                      disabled={busy || closed}
                    />
                  </label>
                  <div className="prd-intake" role="status">
                    <b>
                      {request.success
                        ? "格式符合要求"
                        : !title.trim()
                          ? "请填写需求标题"
                          : prd.trim().length < 20
                            ? "描述还需 " + (20 - prd.trim().length) + " 字"
                            : "请移除标题或描述中的控制字符"}
                    </b>
                    <small>{prd.trim().length} / 5,000 字</small>
                  </div>
                  <small>提交时由服务端核对本批已授权原文。重复提交将返回原任务，请保留原始验收条件。</small>
                  {error && <p role="alert">{error}</p>}
                  <button type="submit" disabled={readError || busy || sending || closed || !request.success}>
                    {closed ? "本批需求已全部登记" : busy ? "正在登记…" : "分析并发起自主交付"}
                  </button>
                </form>
              )}
              <ProductRecords
                focus={jump?.page === "batch" ? jump : undefined}
                desk={desk}
                replayTicket={archive?.replay.ticket}
                disabled={busy || sending || readError}
                send={issue}
              />
            </div>
          )}
        </div>
        <footer>工程候选、设备运行、设计走查、QA 签收和发布授权分别核验。隔离复核仅用于演练。</footer>
      </main>
    </div>
  );
}

function ProductRecords({
  focus,
  desk,
  replayTicket,
  disabled,
  send,
}: {
  desk: Desk;
  focus?: ProductTarget;
  replayTicket?: string;
  disabled: boolean;
  send: (value: ProductDecision) => Promise<void>;
}) {
  const { team } = desk;
  const reviews = new Map(team?.items.map((item) => [item.ticket, item]));
  const closed = desk.rows.length >= desk.planned;
  const [query, setQuery] = useState("");
  const [filter, setFilter] = useState("all");
  const search = query.trim().toLowerCase();
  const rows = desk.rows.map((row) => {
    const review = reviews.get(row.id);
    const match = [
      row.title,
      row.id,
      row.receipt,
      row.question,
      row.reason,
      review?.receipt,
      ...(row.pages ?? []),
    ].some((value) => value?.toLowerCase().includes(search));
    const groups = ["all", nextStep(row) ? "blocked" : row.status];
    if (review?.allowed.length) groups.push("mine");
    if (review?.next) groups.push("changes");
    if (review && review.revision > 1) groups.push("revised");
    return { row, groups, match, review };
  });
  const filters = [
    ["all", "全部"],
    ...(team
      ? [
          ["mine", "待我处理"],
          ["changes", "待新稿"],
          ["revised", "修订稿"],
        ]
      : []),
    ["blocked", "首轮受阻"],
    ["running", "进行中"],
    ["delivered", "原稿已交付"],
  ];
  const visible = new Set(rows.filter((r) => r.match && r.groups.includes(filter)));
  const target = focus?.ticket && rows.find(({ row }) => row.id === focus.ticket);
  useLayoutEffect(() => {
    if (!target) return;
    if (!target.match) setQuery("");
    if (!target.groups.includes(filter)) setFilter("all");
  }, [target, filter]);
  return (
    <section aria-label="交付进度">
      <h2>
        {team || closed ? "原始交付记录" : "本批进度"}{" "}
        <span>
          {desk.rows.length} / {desk.planned} 已登记
        </span>
      </h2>
      <div className="product-metrics">
        <div>
          已交付候选
          <strong>
            {desk.delivered} / {desk.planned}
          </strong>
        </div>
        <div>
          全程首过
          <strong>
            {desk.first} / {desk.planned}
          </strong>
        </div>
        <div>
          累计 Token<strong>{number(desk.tokens)}</strong>
        </div>
      </div>
      <p className="prd-rate">
        <span>
          {desk.verdict && <>首过率 {Number((desk.verdict.firstPassRate * 100).toFixed(2))}% · </>}
          首过率目标 {desk.goal.firstPassBps / 100}% ·{" "}
          {desk.verdict ? (desk.verdict.meetsTarget ? "已达标" : "未达标") : "待全部收尾"}
        </span>
        <a href="#insights">查看用时与成本 →</a>
      </p>
      {!!rows.length && (
        <div className="prd-filter">
          <label className="dl-search">
            <Icon name="search" size={16} />
            <input
              type="search"
              aria-label="搜索本批记录"
              placeholder="搜索需求、页面或回执"
              maxLength={120}
              value={query}
              onChange={(e) => setQuery(e.target.value)}
            />
          </label>
          <select aria-label="筛选本批任务" value={filter} onChange={(e) => setFilter(e.target.value)}>
            {filters.map(([key, text]) => (
              <option key={key} value={key}>
                {text} · {rows.filter((r) => r.match && r.groups.includes(key)).length}
              </option>
            ))}
          </select>
        </div>
      )}
      {!!rows.length && !visible.size && (
        <p role="status">
          没有匹配记录。
          <button
            className="prd-clear"
            onClick={() => {
              setFilter("all");
              setQuery("");
            }}
          >
            清除筛选
          </button>
        </p>
      )}
      {!desk.rows.length && <p className="product-empty">登记后可在这里查看分析、预检和交付回执。</p>}
      {rows.map((entry) => {
        const { row: r, review } = entry;
        const step = nextStep(r);
        const replayed = replayTicket === r.id;
        return (
          <article
            tabIndex={-1}
            id={"find-batch-" + r.id}
            hidden={!visible.has(entry)}
            key={r.id}
            data-ticket={r.id}
            data-status={r.status}
          >
            <div>
              <b>{r.title}</b>
              <span>
                {review && review.revision > 1 ? "原稿 · " : ""}
                {replayed ? "首轮受阻" : r.status === "clarify" ? phases[r.stage] + "待澄清" : labels[r.status]}
              </span>
            </div>
            <p>
              {phases[r.stage]}　·　分析与验收 {r.turns} 次　·　编码 {r.codingCalls} 次　·　{number(r.tokens)}{" "}
              Token
            </p>
            {r.challenge && (
              <p>
                独立业务验收　{r.challenge.checks} 项　{r.challenge.status === "pass" ? "通过" : "阻断"}
              </p>
            )}
            {(r.question || r.reason) && (
              <p className="product-reason">
                {replayed ? "首轮记录 · " : review && review.revision > 1 ? "原稿记录 · " : ""}
                {r.question || r.reason}
              </p>
            )}
            {step && !review?.next && (!review || review.revision === 1) && (
              <aside className="prd-step">
                {replayed ? (
                  <>
                    <b>验收工具已补齐</b>　相同原文复验通过，未纳入本次封版。
                    <a href="#insights">查看首轮与复验 →</a>
                  </>
                ) : (
                  <>
                    <b>{step.label}</b>　{step.hint}
                  </>
                )}
              </aside>
            )}
            {(r.pages?.length || r.contract || r.receipt || r.job) && (
              <details>
                <summary>{r.pages?.join("　/　") || "查看工程记录"}</summary>
                {r.job && (
                  <p>
                    任务编号　<code>{r.job}</code>
                  </p>
                )}
                <ul>
                  {r.rules?.map((s, i) => (
                    <li key={i}>{s}</li>
                  ))}
                </ul>
                {!!r.entries?.length && <p>工程范围　{r.entries.join(" · ")}</p>}
                {r.contract && <p>验收凭据　{r.contract.slice(0, 16)}</p>}
                {r.receipt && (
                  <p>
                    回执　{r.receipt.slice(0, 16)}　{r.recovered && "已恢复核对"}
                  </p>
                )}
              </details>
            )}
            {team && review && (
              <ProductReview
                key={review.subject + review.cursor}
                team={team}
                item={review}
                disabled={disabled}
                send={send}
              />
            )}
          </article>
        );
      })}
    </section>
  );
}
