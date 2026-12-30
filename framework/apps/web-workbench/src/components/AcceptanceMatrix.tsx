import type { RequirementView } from "../types";

export function AcceptanceMatrix({ req }: { req: RequirementView }) {
  return (
    <div className="card" style={{ marginBottom: 16 }}>
      <h3 className="card-title">验收用例矩阵 · {req.testCases.length} 项</h3>
      {!req.testCases.length ? <p className="card-desc">尚未生成验收用例，请先确认需求与澄清。</p> :
      <table className="data-table wb-acceptance">
        <thead>
          <tr>
            <th>ID</th>
            <th>平台/层级</th>
            <th>用例场景</th>
            <th>正式验收</th>
          </tr>
        </thead>
        <tbody>
          {req.testCases.map((tc) => (
            <tr key={tc.caseId}>
              <td style={{ fontFamily: "var(--mono)" }}>{tc.caseId}</td>
              <td>
                <span className="badge badge-purple">{[...new Set(req.candidate?.checks.flatMap(c =>
                  c.tests?.find(t => t.caseId === tc.caseId)?.methods.map(m => m.scope) ?? []))].join(" / ") || [tc.platform, tc.layer].filter(Boolean).join(" / ") || "未映射"}</span>
              </td>
              <td>{tc.title}
                {req.candidate?.regression?.cases.find(c => c.caseId === tc.caseId)?.matched &&
                  <div className="card-desc">JVM 方法已匹配，待审查</div>}
              </td>
              <td>
                <span className={tc.status === "passed" ? "badge badge-green" : "badge badge-amber"}>
                  {tc.status === "passed" ? "通过 ✓" : tc.status === "failed" ? "失败" : tc.status === "uncovered" ? "缺少正式映射" : tc.status === "blocked" ? "阻塞" : "待验证"}
                </span>
              </td>
            </tr>
          ))}
        </tbody>
      </table>}
    </div>
  );
}
