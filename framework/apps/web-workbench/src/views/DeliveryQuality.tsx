import type {
  Session,
  Checkpoint,
  EnterpriseClient,
  RegistrationCard,
} from "../../../control-plane/src/enterprise-client";
export function Registration({ card: c }: { card: RegistrationCard }) {
  return (
    <div data-testid="registration-card">
      <small>已通过工程预检 · {c.pages.join(" / ")}</small>
      <h2>{c.title}</h2>
      <p>
        {c.operation} · {c.field}
      </p>
      <strong>自动生成的验收契约 · {c.checks} 项检查</strong>
      {c.prevention && (
        <p data-testid="prevention-summary">
          已复用 {c.prevention.sources} 个模块的历史缺陷记录，增加 {c.prevention.checks} 项检查，覆盖
          {c.prevention.label}。
        </p>
      )}
      {c.shared && (
        <p data-testid="shared-contract">
          {c.shared.origin === "project" ? "工程已有能力 · " + c.shared.label : "公共图片地址校验"} · {c.shared.version} · {c.shared.checks} 项一致性检查。两个入口都需验证实际调用。
        </p>
      )}
      {c.application && (
        <p data-testid="application-contract">
          {c.application.policy === "preserve" ? "签名地址原样保留" : "公共资源按指定策略规范化"} ·
          公共函数有 {c.application.conflicts} 种输入需要额外保护，两个入口共验证 {c.application.checks} 项。
        </p>
      )}
      <ol>
        {c.criteria.map((item) => (
          <li key={item}>{item}</li>
        ))}
      </ol>
      <details>
        <summary>预览需求正文</summary>
        {c.prdMarkdown.split("\n").map((line) => (
          <p key={line}>{line}</p>
        ))}
      </details>
      {c.source && <p>关联修订需求 {c.source} · 重新核验原行为及新增边界</p>}
    </div>
  );
}
export function DeliveryQuality({
  cp,
  user,
  send,
  observe,
}: {
  observe: (note:string)=>void;
  cp: Checkpoint;
  user: Session;
  send: (cmd: Parameters<EnterpriseClient["quality"]>[2]) => void;
}) {
  const { draft, takeover } = cp.quality ?? {};
  const received = cp.handoff?.phase === "received" && cp.decision.engineeringAccepted;
  const canReport = received && !!cp.progress?.targetRequired && ["qa", "rd", "designer"].includes(user.role);
  const canClaim =
    !!cp.receipt &&
    !cp.verified &&
    !draft?.resolved &&
    !takeover &&
    ["rd", "owner"].includes(user.role) &&
    (cp.decision.status === "blocked" || cp.job?.status === "failed" || !!draft);
  if (!draft && !takeover && !canReport && !canClaim && !received) return null;
  const events = cp.handoff?.events;
  return (
    <section>
      <small>交付质量</small>
      {received && events?.length && (
        <p>
          从首次提交到双角色签收用时 {((Date.parse(events.at(-1)!.at) - Date.parse(events[0]!.at)) / 1000).toFixed(1)}{" "}
          秒
        </p>
      )}
      {received && cp.observation && <p data-testid="team-observation">QA 已核对本轮交接材料 · {cp.observation.note} · {new Date(cp.observation.at).toLocaleString("zh-CN")}</p>}
      {canReport && user.role==="qa" && !user.suspended && !cp.observation && (
        <form onSubmit={e=>{
          e.preventDefault();
          observe(String(new FormData(e.currentTarget).get("observation")));
        }}>
          <h2>签收后复核</h2>
          <p>记录已核对的范围。此记录不代表设备测试通过或批准发布。发现问题仍可提交缺陷。</p>
          <label>复核说明
            <input name="observation" required maxLength={120} placeholder="填写复核范围，避免个人信息" />
          </label>
          <button type="submit">登记交接复核</button>
        </form>
      )}
      {draft && (
        <div data-testid="revision-card">
          <h2>{draft.title}</h2>
          <strong>
            {draft.source.id} · {draft.resolved ? "修订已交接" : "待核对验收范围"}
          </strong>
          {draft.prdMarkdown.split("\n").map((line) => (
            <p key={line}>{line}</p>
          ))}
          {draft.resolved ? (
            <p>替代需求 {draft.resolved.child} · 原回执已停用</p>
          ) : (
            <p>原回执已暂停。重新核准业务契约后才能发起修订交付。</p>
          )}
        </div>
      )}
      {takeover && (
        <p>
          已由 {takeover.actor} 人工接管 · {takeover.reason}
        </p>
      )}
      {canReport && (
        <form
          onSubmit={(e) => {
            e.preventDefault();
            const f = new FormData(e.currentTarget);
            send({ action: "defect", actual: String(f.get("actual")), expected: String(f.get("expected")) });
          }}
        >
          <h2>交付后发现问题</h2>
          <label>
            实际表现
            <input name="actual" required maxLength={120} />
          </label>
          <label>
            预期表现
            <input name="expected" required maxLength={120} />
          </label>
          <p>请使用脱敏描述。上报将暂停本回执和交接，保留原签收记录。</p>
          <button disabled={user.suspended}>报告缺陷并生成修订需求</button>
        </form>
      )}
      {canClaim && (
        <form
          onSubmit={(e) => {
            e.preventDefault();
            send({ action: "takeover", reason: String(new FormData(e.currentTarget).get("reason")) });
          }}
        >
          <label>
            接管原因
            <input name="reason" required maxLength={120} />
          </label>
          <button disabled={user.suspended}>登记人工接管</button>
        </form>
      )}
    </section>
  );
}
