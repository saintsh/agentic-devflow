import { ReleaseDevicePanel, type DeviceView } from "./ReleaseDevicePanel";
import { useOperation } from "./DeliveryStatus";

type PackageReport = {
  platform: "android" | "ios";
  appId: string;
  channel: string;
  artifactSha256: string;
  embedded: { sha256: string };
  size: number;
};
export type BuildView = {
  enabled: boolean;
  status: "pending" | "queued" | "running" | "verified" | "invalid" | "failed";
  packagesVerified: boolean;
  round?: { attemptId: string; appVersion: string; buildId: string; members: { reqId: string; candidateId: string }[] };
  review?: { receiptHash: string; receipt: { reports: PackageReport[] } };
  history: { attemptId: string; status: BuildView["status"]; at: string }[];
};
const labels = {
  pending: "等待登记",
  queued: "等待构建执行器",
  running: "已领取，待回执",
  failed: "构建失败",
  invalid: "证据失效",
  verified: "双端验包通过",
};

type Props = {
  releaseId: string;
  integrationHash: string;
  build: BuildView;
  device?: DeviceView;
  selectionChanged: boolean;
  onRefresh: () => Promise<void>;
};
export function ReleaseBuildPanel({ releaseId, integrationHash, build, device, selectionChanged, onRefresh }: Props) {
  const { run, busy, notice } = useOperation();
  const { round, review, status, enabled } = build;
  const root = "/api/releases/" + releaseId;
  const submit = (reviewing: boolean) =>
    run("build", async () => {
      const selection = reviewing ? { attemptId: round?.attemptId } : { previousAttemptId: round?.attemptId ?? null };
      const res = await fetch(root + (reviewing ? "/build-review" : "/build"), {
        method: "POST",
        redirect: "error",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ integrationHash, ...selection }),
      });
      if (!res.ok) throw Error((await res.json()).error ?? "版本构建操作失败");
      await onRefresh();
    });
  const disabled = selectionChanged || !!busy || !enabled;
  const verified = build.packagesVerified && status === "verified" && review;
  return (
    <section className="release-build" aria-label="版本构建">
      <div className="release-head">
        <strong>版本构建</strong>
        <span className={"badge " + (verified ? "badge-green" : "badge-neutral")}>{labels[status]}</span>
        {round && (
          <small>
            Reference {round.appVersion} ({round.buildId}) · {round.members.length} 项需求
          </small>
        )}
        {verified && !selectionChanged && device?.status !== "superseded" && device?.status !== "invalid" && (
          <a href={root + "/delivery"} download={releaseId + "-delivery.json"}>
            下载交付清单
          </a>
        )}
      </div>
      {notice}
      {verified && (
        <div className="release-packages">
          {review.receipt.reports.map((r) => (
            <div key={r.platform}>
              <strong>{r.platform === "android" ? "Android APK" : "iOS IPA"}</strong> · {(r.size / 1048576).toFixed(1)}{" "}
              MiB
              <small>
                {r.appId} · {r.channel}
              </small>
              <div>
                内置 JS 一致 · <code title={r.embedded.sha256}>{r.embedded.sha256.slice(0, 16)}</code>
              </div>
              <small>
                安装包 SHA-256 · <code title={r.artifactSha256}>{r.artifactSha256.slice(0, 16)}</code>
              </small>
            </div>
          ))}
        </div>
      )}
      {verified && <p>开发签名 · 仅供内部验证</p>}
      {verified && round && device && (
        <ReleaseDevicePanel
          device={device}
          releaseId={releaseId}
          selection={{
            integrationHash,
            attemptId: round.attemptId,
            activation: device.activation,
            buildReceiptHash: review.receiptHash,
          }}
          disabled={disabled}
          onRefresh={onRefresh}
        />
      )}
      {!enabled && <p>需要在本机登记独立 CI 公钥和 Reference 双端签名目标。</p>}
      {selectionChanged && <p>选择与本轮封版不同。新范围须先封版并重新通过集成回归。</p>}
      {enabled && !round && (
        <button className="btn btn-sm" disabled={disabled} onClick={() => void submit(false)}>
          登记双端构建
        </button>
      )}
      {round && (
        <>
          {(status === "queued" || status === "running") && (
            <p>
              构建轮次 · <code>{round.attemptId}</code>
              <br />
              集成回执 · <code>{integrationHash}</code>
            </p>
          )}
          {status === "running" && (
            <button className="btn btn-secondary btn-sm" disabled={disabled} onClick={() => void submit(true)}>
              复核已归档安装包
            </button>
          )}
          <details>
            <summary>构建记录与重新登记</summary>
            <p>纳入成员 · {round.members.map((m) => m.reqId).join("、")}</p>
            {verified && (
              <p>
                构建回执 · <code>{review.receiptHash}</code>
              </p>
            )}
            {build.history.map((h) => (
              <p key={h.attemptId + h.status}>
                {labels[h.status]} · {h.at} · {h.attemptId}
              </p>
            ))}
            <p>登记新轮次会使旧回执失效，已在运行的构建无法再晋级。</p>
            <button className="btn btn-secondary btn-sm" disabled={disabled} onClick={() => void submit(false)}>
              重新登记双端构建
            </button>
          </details>
        </>
      )}
    </section>
  );
}
