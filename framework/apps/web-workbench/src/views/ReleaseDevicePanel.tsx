import { useOperation } from "./DeliveryStatus";
type Selection = { attemptId: string; integrationHash: string; buildReceiptHash: string; activation: string };
export type RestoreTarget = Selection & { previous: string };
export type DeviceView = {
  status: "pending" | "invalid" | "superseded" | "preflight" | "blocked" | "failed" | "verified";
  activation: string;
  readyForQa: boolean;
  previousDeviceAttemptId: string | null;
  roundHash?: string;
  round?: { execution: { mode: "preflight" | "physical" }; deviceAttemptId: string; memberHash: string };
  preflight?: {
    packages: {
      platform: "android" | "ios";
      artifactSha256: string;
      installedSha256: string;
      executableSha256?: string;
    }[];
  };
  review?: { receiptHash: string; platforms: { platform: string; smokePassed: boolean; blockers: string[] }[] };
  reason?: string;
  history: { id: string; at: string; stage: string }[];
};
type Props = {
  releaseId: string;
  selection: Selection;
  device: DeviceView;
  disabled: boolean;
  onRefresh: () => Promise<void>;
};
const statusText = {
  pending: "待原包预检",
  invalid: "证据已失效",
  superseded: "待重新预检",
  preflight: "双端原包预检通过",
  blocked: "运行证据不足",
  failed: "运行验证失败",
  verified: "双端运行冒烟通过",
};
async function submit(id: string, action: string, data: unknown) {
  const r = await fetch("/api/releases/" + id + "/" + action, {
    method: "POST",
    redirect: "error",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(data),
  });
  if (!r.ok) throw Error((await r.json()).error ?? "版本操作失败");
}
export function ReleaseDevicePanel({ releaseId, selection, device, disabled, onRefresh }: Props) {
  const { busy, notice, run } = useOperation();
  const { round, preflight, review } = device;
  const open = () =>
    run("preflight", async () => {
      await submit(releaseId, "device-round", {
        ...selection,
        previousDeviceAttemptId: device.previousDeviceAttemptId,
      });
      await onRefresh();
    });
  const action = (
    <button className="btn btn-secondary btn-sm" disabled={disabled || !!busy} onClick={() => void open()}>
      {busy === "preflight" ? "正在核验原包…" : device.previousDeviceAttemptId ? "重新预检双端原包" : "预检双端原包"}
    </button>
  );
  return (
    <section className="release-runtime" aria-label="版本运行验收">
      <div className="release-head">
        <strong>运行验收</strong>
        <span className={"badge " + (review && device.status === "verified" ? "badge-green" : "badge-neutral")}>
          {statusText[device.status]}
        </span>
        {!preflight && action}
      </div>
      {notice}
      {device.reason && <p>{device.reason}</p>}
      {preflight && (
        <div className="release-packages">
          {preflight.packages.map((p) => {
            const outcome = review?.platforms.find((r) => r.platform === p.platform);
            return (
              <div key={p.platform}>
                <strong>{p.platform === "ios" ? "iOS" : "Android"}</strong> ·{" "}
                {outcome?.smokePassed ? "运行冒烟通过" : outcome?.blockers.join("、") || "待运行验证"}
                {device.readyForQa && round && outcome?.smokePassed && !disabled && (
                  <a
                    href={
                      "/api/releases/" +
                      releaseId +
                      "/packages/" +
                      round.deviceAttemptId +
                      "/" +
                      p.platform +
                      "/" +
                      p.artifactSha256
                    }
                    download
                  >
                    {" "}
                    · 下载提测包
                  </a>
                )}
                <small>
                  {p.platform === "ios" ? "签名资源" : "安装包"} ·{" "}
                  <code title={p.installedSha256}>{p.installedSha256.slice(0, 16)}</code>
                </small>
                {p.executableSha256 && (
                  <small>
                    主程序 · <code title={p.executableSha256}>{p.executableSha256.slice(0, 16)}</code>
                  </small>
                )}
              </div>
            );
          })}
        </div>
      )}
      <p>
        {review
          ? "运行证据已签收，业务验收、设计走查与 QA 签收仍待完成。"
          : round?.execution.mode === "physical"
          ? "已登记设备目标，需独立执行器与限时授权。"
          : "原包预检不访问设备。尚无运行证据，暂不可提测。"}
      </p>
      {round?.execution.mode === "physical" && !review && (
        <button
          className="btn btn-secondary btn-sm"
          disabled={disabled || !!busy}
          onClick={() =>
            void run("review", async () => {
              await submit(releaseId, "device-review", { ...selection, deviceAttemptId: round.deviceAttemptId });
              await onRefresh();
            })
          }
        >
          复核已归档运行证据
        </button>
      )}
      {device.history.length > 0 && (
        <details>
          <summary>验收历史与轮次</summary>
          {round && (
            <p>
              验收摘要 · <code>{device.roundHash}</code>
              <br />
              成员摘要 · <code>{round.memberHash}</code>
            </p>
          )}
          {review && (
            <p>
              运行回执 · <code>{review.receiptHash}</code>
            </p>
          )}
          {device.history.map((r) => (
            <p key={r.id + r.stage}>
              {r.stage === "review" ? "复核" : "预检"} · {r.at} · {r.id}
            </p>
          ))}
          {preflight && (
            <>
              <p>重新预检将开启新的验收轮次，原运行结果只保留在历史中。</p>
              {action}
            </>
          )}
        </details>
      )}
    </section>
  );
}
export function RestoreRelease({
  target,
  id,
  items,
  onRefresh,
}: {
  target: RestoreTarget;
  id: string;
  items: string;
  onRefresh: () => Promise<void>;
}) {
  const { busy, notice, run } = useOperation();
  return (
    <details>
      <summary>恢复此版本的原包</summary>
      <p>目标需求 · {items}</p>
      <p>复核原签名和双端包后切换内部版本。旧运行证据失效，需重新预检。此操作不安装或发布应用。</p>
      {notice}
      <form
        onSubmit={(e) => {
          e.preventDefault();
          const reason = new FormData(e.currentTarget).get("reason");
          void run("restore", async () => {
            await submit(id, "restore", { ...target, reason });
            await onRefresh();
          });
        }}
      >
        <label>
          恢复原因
          <input name="reason" className="input" maxLength={256} required />
        </label>
        <button className="btn btn-secondary btn-sm" disabled={!!busy}>
          {busy ? "正在复核…" : "复核并恢复原包"}
        </button>
      </form>
    </details>
  );
}
