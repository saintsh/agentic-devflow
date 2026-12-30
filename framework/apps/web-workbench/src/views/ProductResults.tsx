import type { ProductReadiness } from "../../../../packages/core-types/src/product-review";
import { number, perFirst, nextStep, type ProductArchive, type ProductDesk } from "../lib/product";
import { productEvidence } from "../lib/evidence";
import { EvidenceMatrix } from "../components/EvidenceMatrix";
import { Icon } from "../components/Icon";

const reasons = {
  team: ["成员复核未完成", "产品、设计、QA", "核对当前修订的工程回执，完成待办。"],
  identity: ["缺真实员工签收", "团队负责人", "安排员工使用有效身份重新复核。"],
  build: ["缺双端原生构建回执", "构建负责人", "按封版范围补齐双端签名包和核验记录。"],
  devices: ["缺双端设备运行回执", "端侧 QA", "核对安装包指纹，补齐对应的设备运行证据。"],
  mismatch: ["版本或回执不一致", "版本负责人", "检查封版成员、修订号和原包指纹。"],
} as const;
type Props = { desk: ProductDesk; archive?: ProductArchive };

export function ProductReadinessPanel({ desk, archive, compact = false }: Props & { compact?: boolean }) {
  const data = desk.team ? desk.team.readiness : archive?.gate;
  if (data === undefined)
    return compact ? null : (
      <div className="dl-panel">
        <h2>暂无可核对的封版归档</h2>
        <p>当前批次仅提供需求记录。待版本负责人关联封版证据后再核验成员、原包和签收。</p>
      </div>
    );
  if (!data) return <p role="alert">无法核验版本归档，已暂停准入。请核对归档后刷新。</p>;
  return (
    <section className="prd-admission" aria-label="版本准入">
      <div className="dl-panel">
        <div className="prd-gate">
          <div>
            <strong>
              <Icon name="shield" size={20} />
              {data.readyForApproval ? "待发布负责人审批" : "暂不可发布"}
            </strong>
            <p>
              <code>{data.releaseId}</code> · {data.count} 项合版
            </p>
          </div>
          <p>
            {data.kind === "isolated" ? "隔离复核" : "团队复核"} {data.reviewed} / {data.count}
          </p>
          {compact && (
            <a href="#release">
              核对准入 <Icon name="arrowRight" size={15} />
            </a>
          )}
        </div>
        {compact ? (
          <p>{data.blockers.map((k) => reasons[k][0]).join(" · ") || "等待发布负责人核对"}</p>
        ) : (
          <div className="prd-facts">
            <span>
              工程测试 <b>{number(data.tests)} 项</b>
            </span>
            <span>
              附加验收 <b>{number(data.checks)} 项</b>
            </span>
            <span>
              待补条件 <b>{data.blockers.length} 项</b>
            </span>
          </div>
        )}
      </div>
      {!compact && (
        <>
          <div className="prd-columns">
            <div className="dl-panel">
              <h2>正式版本验收</h2>
              <div className="prd-table">
                <EvidenceMatrix label="封版双端验收" rows={productEvidence(data)} />
                <small>
                  构建和运行按双端整体核验。“未齐”表示双端证据不足。归档未提供分平台的设计和 QA 签收明细。
                </small>
              </div>
            </div>
            <Blockers data={data} />
          </div>
          {archive && !desk.team && (
            <div className="dl-panel">
              <h2>
                封版成员 <small>按封版清单核对 · {archive.members.length} 项</small>
              </h2>
              {archive.members.map((m) => (
                <div className="prd-member" key={m.ticket} tabIndex={-1} id={"find-release-" + m.ticket}>
                  <div>
                    <b>{m.extraTitle ?? desk.rows.find((r) => r.id === m.ticket)?.title ?? m.ticket}</b>
                    <small>{m.ticket}</small>
                  </div>
                  <span className="dl-tag" data-tone={m.extraTitle ? "info" : undefined}>
                    {m.extraTitle ? "另批修订" : "原始批次"} · 第 {m.revision} 版
                  </span>
                  <code title={m.receipt}>回执 {m.receipt.slice(0, 12)}</code>
                </div>
              ))}
              <div className="prd-exclusion">
                <span>未纳入本版 · {desk.rows.find((r) => r.id === archive.replay.ticket)?.title}</span>
                <a href="#insights">查看封版后复验 →</a>
              </div>
            </div>
          )}
          <details className="prd-hash">
            <summary>核对集成指纹</summary>
            <code>{data.integrationHash}</code>
          </details>
        </>
      )}
    </section>
  );
}

function Blockers({ data }: { data: ProductReadiness }) {
  return (
    <div className="dl-panel">
      <h2>
        {data.blockers.length ? "待补证据" : "审批交接"} <small>建议跟进人</small>
      </h2>
      {!data.blockers.length && <p>请版本负责人核对最终审批记录。此工作台不提供发布授权。</p>}
      {data.blockers.map((key) => {
        const [reason, owner, hint] = reasons[key];
        return (
          <div className="prd-blocker" key={key}>
            <strong>{reason}</strong>
            <span>{owner}</span>
            <small>{hint}</small>
          </div>
        );
      })}
    </div>
  );
}

const seconds = (ms: number | null) => (ms === null ? "待核对" : number(Math.round(ms / 100) / 10) + " 秒");

export function ProductInsights({ desk, archive: local }: Props) {
  const archive = desk.team ? undefined : local;
  const { verdict, goal } = desk;
  const cost = perFirst(desk);
  const metrics = [
    {
      label: "工程首过率",
      value: verdict ? number(verdict.firstPassRate * 100) + "%" : "待收尾",
      goal: "至少 " + number(goal.firstPassBps / 100) + "%",
      pass: verdict?.passed.rate,
    },
    {
      label: "全批用时",
      value: seconds(desk.ms),
      goal: "不超过 " + seconds(goal.maxWallMs),
      pass: desk.ms !== null ? verdict?.passed.elapsed : undefined,
    },
    {
      label: "每项首过 Token",
      value: number(cost),
      goal: "不超过 " + number(goal.maxTokensPerFirst),
      pass: cost === null ? undefined : verdict?.passed.cost,
    },
  ];
  const stops = desk.rows.filter((row) => nextStep(row));
  const recovery = archive?.replay;
  const original = desk.rows.find((r) => r.id === recovery?.ticket);
  return (
    <>
      <div className="dl-panel">
        <h2>
          首轮通过 {desk.first} / {desk.planned} 项
          <span className="dl-tag" data-tone={verdict?.joint ? "good" : verdict ? "warn" : undefined}>
            {!verdict ? "待全部收尾" : verdict.joint ? "三项目标均达标" : "未达到全部目标"}
          </span>
        </h2>
        <div className="prd-kpis">
          {metrics.map((m) => (
            <div key={m.label}>
              {m.label}
              <strong>{m.value}</strong>
              <span>{m.goal}</span>
              <b data-tone={m.pass === undefined ? undefined : m.pass ? "good" : "warn"} className="dl-tag">
                {m.pass === undefined ? "待核对" : m.pass ? "达标" : "未达标"}
              </b>
            </div>
          ))}
        </div>
        <p>
          按原始计划的 {desk.planned} 项统计，
          {verdict ? "至少 " + verdict.minimum + " 项首过才能达到首过率目标。" : "等待本批收尾。"}
          用时按全批起止计算。
          {cost === null ? (
            "首过数或有效 Token 不足，暂不计算单位成本。"
          ) : (
            <>
              每项首过成本为全批 {number(desk.tokens)} Token ÷ 首过 {desk.first} 项，包含受阻项开销。
            </>
          )}
        </p>
      </div>
      {recovery && original && (
        <div className="dl-panel prd-replay" tabIndex={-1} id={"find-insights-" + recovery.ticket}>
          <h2>
            首轮与复验 <small>{original.title}</small>
          </h2>
          <ol>
            <li>
              <strong>首轮 · 验收设计受阻</strong>
              <p>原文已要求保留输入列表，当时的验收工具只能检查返回值，无法核对调用后的输入参数。</p>
            </li>
            <li>
              <strong>封版后 · 同一原文复验通过</strong>
              <p>
                补齐输入校验后通过 {recovery.tests} 项工程测试、{recovery.checks} 项附加验收。单独消耗{" "}
                {number(recovery.tokens)} Token，用时 {seconds(recovery.ms)}。
              </p>
              <code title={recovery.receipt}>复验回执 {recovery.receipt.slice(0, 16)}</code>
            </li>
            <li>
              <strong>本版未纳入</strong>
              <p>
                复验结果不回写首轮成绩，也不改变已封版成员。 <a href="#release">核对封版成员 →</a>
              </p>
            </li>
          </ol>
        </div>
      )}
      <div className="prd-columns">
        <div className="dl-panel">
          <h2>
            原始需求消耗 <small>Token</small>
          </h2>
          <div className="prd-costs">
            {desk.rows.map((r) => (
              <div key={r.id}>
                <span>{r.title}</span>
                <b>{number(r.tokens)}</b>
              </div>
            ))}
            {!desk.rows.length && <small>登记后可查看逐项消耗。</small>}
          </div>
        </div>
        <div className="dl-panel">
          {archive && (
            <>
              <h2>
                分阶段消耗 <small>Token</small>
              </h2>
              <div className="prd-bars">
                {(
                  [
                    ["analysis", "工程分析"],
                    ["acceptance", "验收设计"],
                    ["code", "编码"],
                  ] as const
                ).map(([key, label]) => (
                  <div className="dl-bar" key={key}>
                    <span>{label}</span>
                    <progress value={archive.phaseTokens[key]} max={desk.tokens ?? 1} />
                    <b>{number(archive.phaseTokens[key])}</b>
                  </div>
                ))}
              </div>
            </>
          )}
          <h2>
            首轮阻断与澄清 <small>{stops.length} 项</small>
          </h2>
          {stops.map((row) => (
            <p key={row.id}>
              {row.id === recovery?.ticket ? "已于封版后复验通过" : nextStep(row)?.label} · {row.title}
            </p>
          ))}
          <p>
            <a href="#batch">返回原始交付记录 →</a>
          </p>
        </div>
      </div>
    </>
  );
}
