import { IntegrationPanel } from "./IntegrationPanel";
import { Registration, DeliveryQuality } from "./DeliveryQuality";
import { TeamDelivery, HandoffPanel } from "./TeamDelivery";
import { readable } from "./GovernanceView";
import { useState, useRef, useEffect, type FormEvent } from "react";
import { approvalCosts, reviewSeconds } from "../../../../packages/core-types/src/approval-cost";
import {
  EnterpriseClient,
  automaticAdmission,
  RequestError,
  type Session,
  type Checkpoint,
  type DeliveryRequest,
} from "../../../control-plane/src/enterprise-client";
import "./enterprise.css";

const roles = {
  requester: "产品发起人",
  designer: "设计师",
  qa: "QA",
  rd: "研发审批人",
  owner: "模块负责人",
  auditor: "独立抽检人",
  admin: "身份管理员",
};
const statuses = {
  denied: "禁止执行",
  pending: "待审批",
  ready: "允许派发",
  rejected: "审批已拒绝",
  suspended: "已暂停",
  queued: "排队中",
  running: "执行中",
  blocked: "交付受阻",
  review: "待复核",
  sample: "待独立抽检",
  accepted: "工程验收通过",
};
const risks = { low: "低风险", standard: "常规风险", high: "高风险", sensitive: "敏感" };
const labels: Record<string, string> = {
  approve: "批准",
  reject: "拒绝",
  "sample-pass": "抽检通过",
  "sample-fail": "抽检不通过",
  restore: "恢复本地执行",
  policy: "登记策略",
  consume: "消耗额度",
  passed: "工程核验通过",
  queued: "已派发",
  started: "已启动",
  completed: "已完成",
  failed: "失败",
};
type Action = Parameters<EnterpriseClient["decide"]>[2];
type State = {
  api: EnterpriseClient;
  user: Session;
  items: DeliveryRequest[];
  current?: DeliveryRequest;
  cp?: Checkpoint;
};
function ApprovalSummary({decision:d}: {decision: Checkpoint["decision"]}) {
  const record=d.approval;
  if (!record?.confirmedAt || (!record.resolvedAt && d.status!=="pending")) return null;
  try {
    const report=approvalCosts([{ binding:d.binding, pendingAt:record.confirmedAt,
      observedThrough:record.resolvedAt ?? new Date().toISOString(), resolvedAt:record.resolvedAt,
      decisions:record.decisions }]);
    return <p data-testid="approval-effort">
      确认后{report.pending ? "已等待" : "审批历时"} {Math.floor(report.observedWallMs/1000)} 秒
      {" · "}决策 {report.decisions} 次
      {" · "}已填审阅 {report.timedDecisions}/{report.decisions} 次
      {" · "}总人时{report.activeSeconds === null ? "待统计" : " " + report.activeSeconds + " 人秒"}
    </p>;
  } catch {
    return <p>审批时间记录不完整，请核对事件顺序</p>;
  }
}

export default function EnterpriseView() {
  const [session, setSession] = useState<State>(),
    [busy, setBusy] = useState(false),
    [error, setError] = useState(""),
    [reason, setReason] = useState(""),
    [seconds, setSeconds] = useState(""),
    [patch, setPatch] = useState("");
  const { user, items, current, cp, api } = session ?? {};
  const d = cp?.decision;
  useEffect(() => setSeconds(""), [d?.binding, d?.status, user?.id]);
  const spent = seconds === "" ? undefined : Number(seconds);
  const invalidDuration = spent !== undefined && (!/^\d+$/.test(seconds) || !reviewSeconds.safeParse(spent).success);
  function clear() {
    setSession(undefined);
    setReason("");
    setPatch("");
    setError("");
  }
  async function run(op: () => Promise<void>) {
    setBusy(true);
    setError("");
    try {
      await op();
    } catch (e) {
      if (e instanceof RequestError && [401, 403].includes(e.status)) clear();
      setError(e instanceof Error ? e.message : "请重新读取工作台记录");
    } finally {
      setBusy(false);
    }
  }
  async function load(api: EnterpriseClient, id?: string) {
    const user = await api.identity(),
      items = await api.list();
    const current = items.find((x) => x.reqId === id) ?? items[0];
    const cp = current ? await api.checkpoint(current) : undefined;
    setSession({ api, user, items, current, cp });
    setReason("");
    setPatch("");
  }
  // Poll only read endpoints. Do not let a late read replace a newer command or login.
  useEffect(() => {
    if (!session || busy) return;
    let cancelled = false;
    const { api, current, cp } = session;
    const timer = window.setTimeout(
      async () => {
        try {
          const user = await api.identity();
          const items = await api.list();
          const next = items.find((r) => r.reqId === current?.reqId) ?? items[0];
          const updated = next ? await api.checkpoint(next) : undefined;
          if (cancelled) return;
          if (
            updated?.receipt !== cp?.receipt ||
            updated?.decision.binding !== cp?.decision.binding ||
            updated?.verified !== cp?.verified ||
            !updated?.verified
          )
            setPatch("");
          if (updated?.decision.binding !== cp?.decision.binding || updated?.decision.status !== cp?.decision.status)
            setReason("");
          setSession((s) => (s === session ? { api, user, items, current: next, cp: updated } : s));
        } catch (e) {
          if (cancelled) return;
          clear();
          setError(
            e instanceof RequestError && [401, 403].includes(e.status)
              ? "身份已失效，请重新登录。"
              : "暂时无法核对交付进度，请重新登录查看原任务。"
          );
        }
      },
      cp?.job && !cp.receipt ? 4000 : 15000
    );
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [session, busy]);
  function login(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const token = String(new FormData(e.currentTarget).get("access") ?? "").trim();
    e.currentTarget.reset();
    void run(() => load(new EnterpriseClient(location.origin, token)));
  }
  const [sso, setSso] = useState(false);
  const mounted = useRef(false);
  const tabKey = "reference.login.binding";
  async function signIn() {
    const res = await fetch("/api/login/start", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: "{}",
    });
    if (!res.ok) throw new Error("无法发起企业登录，请核对目录状态和登录地址");
    const { url, binding } = await res.json();
    sessionStorage.setItem(tabKey, binding);
    location.assign(url);
  }
  useEffect(() => {
    if (mounted.current) return;
    mounted.current = true;
    if (location.pathname === "/enterprise/callback") {
      const query = new URLSearchParams(location.search);
      history.replaceState(null, "", "/");
      setSso(true);
      void run(async () => {
        const binding = sessionStorage.getItem(tabKey);
        sessionStorage.removeItem(tabKey);
        if (!binding || query.has("error") || query.getAll("code").length !== 1 || query.getAll("state").length !== 1)
          throw new Error("登录已取消或返回信息无效");
        const res = await fetch("/api/login/finish", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ binding, code: query.get("code"), state: query.get("state") }),
        });
        if (!res.ok) throw new Error("企业身份验证未通过，请重新登录");
        const { access } = await res.json();
        await load(new EnterpriseClient(location.origin, access));
      });
    } else {
      void fetch("/api/session")
        .then((r) => r.json())
        .then((v) => setSso(v.sso === true))
        .catch(() => setSso(false));
    }
  }, []);
  const message = error && <p role="alert">{error}</p>;
  if (!user || !api || !items)
    return (
      <main className="ent ent-login">
        <section>
          <small>REFERENCE / 交付工作台</small>
          <h1>企业身份验证</h1>
          {sso ? (
            <>
              <p>通过企业授权服务登录。刷新或退出后需重新验证。</p>
              {message}
              <button className="primary" disabled={busy} onClick={() => run(signIn)}>
                使用企业账号登录
              </button>
            </>
          ) : (
            <>
              <p>使用企业授权服务签发的短期访问令牌。刷新页面或退出后需重新验证。</p>
              <form autoComplete="off" onSubmit={login}>
                <label>
                  访问令牌
                  <input name="access" type="password" required autoComplete="off" />
                </label>
                {message}
                <button disabled={busy} className="primary">
                  {busy ? "正在验证…" : "进入工作台"}
                </button>
              </form>
            </>
          )}
        </section>
      </main>
    );
  const refresh = () => load(api, current?.reqId);
  const control = (action: "revoke" | "reinstate" | "pause" | "resume", target: string) =>
    run(async () => {
      await api.control({ action, target, sequence: user.sequence, reason });
      await refresh();
    });
  const canApprove =
    d?.status === "pending" &&
    (user.role === "rd" || user.role === "owner") &&
    d.required.includes(user.role) &&
    !d.approved.includes(user.role);
  const sample = d?.status === "sample" && user.role === "auditor";
  const actions: Action[] = canApprove
    ? ["approve", "reject"]
    : sample
    ? ["sample-pass", "sample-fail"]
    : d?.status === "suspended" && user.role === "owner" && !user.suspended
    ? ["restore"]
    : [];
  const manage = user.role === "admin" || user.role === "owner";
  const create = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const body = new FormData(e.currentTarget);
    const launch = (e.nativeEvent as SubmitEvent).submitter?.getAttribute("value") === "launch";
    void run(async () => {
      const r = user.registration ? await api.register(user.registration) : await api.create({
        title: String(body.get("title")),
        prdMarkdown: String(body.get("prd")),
        targetModule: user.module,
        platforms: ["ios", "android"],
      });
      try {
        if (launch) {
          const clarified = await api.clarify(r);
          const before = await api.checkpoint(clarified);
          const gate = automaticAdmission(clarified, before, {
            budget: user.budgetStudy?.selected ?? before.decision.budget,
            policy: before.decision.policy,
          });
          if (clarified.techDesign && !gate.mismatch.length && user.budgetStudy?.role !== "comparison")
            await api.dispatch(before, crypto.randomUUID());
        }
      } finally {
        await load(api, r.reqId);
      }
    });
  };
  return (
    <main className="ent">
      <header>
        <div>
          <small>{user.module}</small>
          <h1>自主交付工作台</h1>
          {user.federation && (
            <small>
              企业目录第 {user.federation.revision} 版 · 有效至 {new Date(user.federation.expires).toLocaleString()}
            </small>
          )}
        </div>
        <div className="ent-row">
          <span>
            {user.id} · {roles[user.role]}
          </span>
          <button disabled={busy} onClick={() => run(refresh)}>
            刷新回执
          </button>
          <button disabled={busy} onClick={clear}>
            退出
          </button>
        </div>
      </header>
      {message}
      {user.integration && <IntegrationPanel key={user.id} api={api} />}
      <fieldset disabled={busy}>
        <section>
          <div className="ent-row">
            <strong>{user.suspended ? "模块已暂停" : "模块已启用"}</strong>
            <span>仅限工程验收 · 提测和发布仍需人工确认</span>
          </div>
          {items.length > 0 && (
            <select aria-label="需求" value={current?.reqId} onChange={(e) => run(() => load(api, e.target.value))}>
              {items.map((r) => (
                <option value={r.reqId} key={r.reqId}>
                  {r.title} · {r.reqId}
                </option>
              ))}
            </select>
          )}
          {!items.length && <p>当前模块尚无需求。</p>}
          {user.role === "requester" && !items.length && (
            <form onSubmit={create}>
              {user.repairReceipt && <p>复验回执 {user.repairReceipt.slice(0,12)} · 仅在复现兼容性问题后允许一次修复，原测试保持锁定。</p>}
              {user.registration ? <Registration card={user.registration} /> : <>
              <label>
                已登记的需求标题
                <input name="title" required />
              </label>
              <label>
                已登记的需求全文
                <textarea name="prd" required />
              </label>
              </>}
              <p>仅对已登记、符合低风险免审条件的需求自动派发一次。其他需求停在契约或审批节点。</p>
              <div className="ent-row">
                <button type="submit" value="register">
                  登记需求
                </button>
                <button type="submit" value="launch" className="primary" disabled={user.suspended}>
                  登记并发起自主交付
                </button>
              </div>
            </form>
          )}
        </section>
        {cp && <TeamDelivery cp={cp} />}
        {cp?.handoff && (
          <HandoffPanel
            cp={cp}
            user={user}
            key={cp.receipt + "-" + cp.handoff.cursor}
            patch={!!patch}
            act={(action, note) =>
              run(async () => {
                await api.handoff(cp, user.id, action, note);
                await refresh();
              })
            }
          />
        )}
        {cp && <DeliveryQuality key={[cp.reqId,cp.revision,cp.receipt,cp.handoff?.cursor].join("-")} cp={cp} observe={note =>
          run(async () => {
            await api.observe(cp,user.id,note);
            await refresh();
          })
        } user={user} send={cmd =>
          run(async () => {
            await api.quality(cp,user.id,cmd);
            await refresh();
          })
        } />}
        {d && cp && current && (
          <section>
            <small>
              {risks[d.risk]} · {d.level} · {d.budget} · 第 {current.revision} 版
            </small>
            {user.budgetStudy && (
              <details>
                <summary>调度依据</summary>
                <p>
                  {user.budgetStudy.role === "scheduled" ? "自主调度" : "配对对照"} ·{" "}
                  {{ simple: "简单", medium: "中等", complex: "复杂" }[user.budgetStudy.tier]}需求 · 历史配对{" "}
                  {user.budgetStudy.historicalPairs} 项
                  <br />
                  调度建议 {user.budgetStudy.selected}。
                  {
                    {
                      unreliable: "历史计量不足，保留高预算",
                      quality: "低预算未通过历史首过检查",
                      cost: "低预算的成本或耗时不满足要求",
                      saves: "低预算保留首过结果并减少用量",
                    }[user.budgetStudy.reason]
                  }
                  。
                </p>
              </details>
            )}
            <h2>{current.title}</h2>
            <details>
              <summary>需求原文</summary>
              <p>{current.prdMarkdown}</p>
            </details>
            <div className="ent-row">
              <strong>{statuses[d.status]}</strong>
              {d.required.length ? (
                d.required.map((r) => (
                  <span key={r}>
                    {roles[r]} · {d.approved.includes(r) ? "已批准" : "未批准"}
                  </span>
                ))
              ) : (
                <span>免前置审批</span>
              )}
              {d.sampled && <span>需要独立抽检</span>}
            </div>
            <ApprovalSummary decision={d} />
            {d.reasons.map((x, i) => (
              <p key={i}>{readable(x)}</p>
            ))}
            {user.role === "requester" &&
              !cp.job &&
              (!current.techDesign ? (
                <button
                  onClick={() =>
                    run(async () => {
                      await api.clarify(current);
                      await refresh();
                    })
                  }
                >
                  核对需求契约
                </button>
              ) : (
                d.status === "ready" && (
                  <button
                    className="primary"
                    onClick={() =>
                      run(async () => {
                        await api.dispatch(cp, crypto.randomUUID());
                        await refresh();
                      })
                    }
                  >
                    派发给 Codex
                  </button>
                )
              ))}
            {cp.job && (
              <p>
                任务 {cp.job.id} · {cp.job.status} · 调用 {cp.job.calls} 次
              </p>
            )}
            {cp.receipt && (
              <p>
                回执 <code>{cp.receipt}</code>
              </p>
            )}
            {cp.verified && user.role !== "designer" && user.role !== "qa" && (
              <>
                <p>独立验收与复建通过 · {cp.tests} 项测试</p>
                <button onClick={() => run(async () => setPatch(await api.patch(cp)))}>查看变更</button>
                {patch && <pre>{patch}</pre>}
              </>
            )}
          </section>
        )}
        {(actions.length > 0 || manage) && (
          <section>
            <h2>权限与决策</h2>
            <label>
              操作依据
              <input
                maxLength={120}
                value={reason}
                onChange={(e) => setReason(e.target.value)}
                placeholder="填写原因后再操作，请勿包含凭据"
              />
            </label>
            {canApprove && <label>
              本次实际审阅秒数（选填）
              <input inputMode="numeric" maxLength={5} value={seconds} onChange={e => setSeconds(e.target.value)}
                aria-invalid={invalidDuration} placeholder="仅计阅读和判断，未计时请留空" />
              {invalidDuration && <span role="alert">请填写 1 至 86400 的整数，或留空</span>}
            </label>}
            {actions.length > 0 && cp && (
              <div className="ent-row">
                {actions.map((a, i) => (
                  <button
                    className={i ? "" : "primary"}
                    key={a}
                    disabled={!reason.trim() || (sample && !patch) || (canApprove && invalidDuration)}
                    onClick={() =>
                      run(async () => {
                        await api.decide(cp, user.id, a, reason, canApprove ? spent : undefined);
                        await refresh();
                      })
                    }
                  >
                    {labels[a]}
                  </button>
                ))}
                {sample && !patch && <span>请先查看变更</span>}
              </div>
            )}
            {manage && (
              <details>
                <summary>管理模块访问权限</summary>
                <button
                  disabled={!reason.trim()}
                  onClick={() => control(user.suspended ? "resume" : "pause", user.module)}
                >
                  {user.suspended ? "恢复模块" : "暂停模块"}
                </button>
                {user.members?.map((m) => (
                  <div className="ent-row" key={m.id}>
                    {m.id} · {roles[m.role]}
                    <button
                      disabled={m.disabled || !reason.trim()}
                      onClick={() => control(m.revoked ? "reinstate" : "revoke", m.id)}
                    >
                      {m.disabled ? "企业已停用" : m.revoked ? "重新授权" : "撤销访问"}
                    </button>
                  </div>
                ))}
              </details>
            )}
          </section>
        )}
        {d && (
          <section>
            <h2>审计记录</h2>
            {d.events.length === 0 && <p>尚无操作记录。</p>}
            {d.events
              .slice()
              .reverse()
              .map((e) => (
                <p key={e.hash}>
                  {new Date(e.at).toLocaleString()} · {e.actor} · {labels[e.action] ?? e.action}　{e.reason}
                </p>
              ))}
          </section>
        )}
      </fieldset>
    </main>
  );
}
