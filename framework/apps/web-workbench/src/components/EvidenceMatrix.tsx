import { flagLabel, type Evidence } from "../lib/evidence";
import { platformName } from "../lib/workbench";

const columns = { build: "签名包", device: "设备运行", designer: "设计签收", qa: "QA 签收" };
export function EvidenceMatrix({ rows, label }: { rows: Evidence[]; label: string }) {
  if (!rows.length) return <p>尚未指定验收平台。</p>;
  return (
    <table className="dl-evidence" aria-label={label}>
      <thead>
        <tr>
          <th scope="col">平台</th>
          {Object.values(columns).map((title) => (
            <th key={title} scope="col">
              {title}
            </th>
          ))}
        </tr>
      </thead>
      <tbody>
        {rows.map((row) => (
          <tr key={row.platform}>
            <th scope="row">{platformName(row.platform)}</th>
            {(Object.keys(columns) as (keyof typeof columns)[]).map((key) => {
              const flag = flagLabel(row[key]);
              return (
                <td key={key}>
                  <span className="dl-tag" data-tone={flag.tone}>
                    {flag.text}
                  </span>
                </td>
              );
            })}
          </tr>
        ))}
      </tbody>
    </table>
  );
}
