import type { PreviewBuildArtifact } from "../types";

interface Props {
  builds: PreviewBuildArtifact[];
  onJumpWalkthrough: (reqId: string) => void;
  onJumpQa: (reqId: string) => void;
}

export function BuildsPreviewView(props: Props) {
  return (
    <div>
      <div className="page-head">
        <div>
          <h2>提测包与构建记录</h2>
          <p>
            仅列出已核对签名来源、目标渠道、安装包指纹和真机冒烟的提测包。
          </p>
        </div>
      </div>

      {props.builds.length === 0 ? (
        <div className="card">
          <p className="card-desc" style={{ margin: 0 }}>
            暂无可下载的提测包。请核对当前身份、平台报告和安装包。
          </p>
        </div>
      ) : (
        <div className="grid-3">
          {props.builds.map((b) => (
            <div className="card" key={[b.version, b.platform, b.buildId].join("-")} style={{ display: "flex", flexDirection: "column", gap: 12 }}>
              <div style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-start", gap: 12 }}>
                <div>
                  <div style={{ display: "flex", gap: 6, marginBottom: 6 }}>
                    <span className="badge badge-indigo">{b.platform.toUpperCase()}</span>
                    <span className="badge badge-neutral">{b.format} · {b.sizeMb} MB</span>
                  </div>
                  <div style={{ fontSize: 15, fontWeight: 700 }}>{b.version}</div>
                  <div style={{ fontSize: 12, color: "var(--muted)", marginTop: 2 }}>
                    {b.reqId} · {b.reqTitle}
                  </div>
                </div>

              </div>

              <div
                style={{
                  padding: "10px 12px",
                  borderRadius: 10,
                  background: "var(--surface-subtle)",
                  fontSize: 12,
                  lineHeight: 1.6,
                }}
              >
                <div>构建编号 {b.buildId} · {b.channel}</div>
                <div>验收轮次 {b.attemptId}</div>
                <code style={{ overflowWrap: "anywhere" }}>SHA-256 {b.sha256}</code>
              </div>

              <div style={{ display: "flex", gap: 8, marginTop: "auto" }}>
                <a className="btn btn-sm" download
                  href={`/api/requirements/${b.reqId}/build/${b.version}/${b.attemptId}/${b.platform}/${b.sha256}`}>下载提测包</a>
                <button
                  className="btn btn-secondary btn-sm"
                  onClick={() => props.onJumpWalkthrough(b.reqId)}
                >
                  进入走查室
                </button>
                <button
                  className="btn btn-secondary btn-sm"
                  onClick={() => props.onJumpQa(b.reqId)}
                >
                  去验收 Bug
                </button>
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
