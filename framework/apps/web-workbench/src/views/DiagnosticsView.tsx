import { useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { Icon, type IconName } from "../components/Icon";
import { captureOutcome, displayTime, type CapturePlatform } from "../lib/operations";
import { readJson } from "../lib/useWorkspace";
import type { DoctorResponse, KmpContractsResponse, Tier1DevicesResponse } from "../types";

type CheckState<T> =
  | { status: "idle" | "loading" }
  | { status: "failed"; error: string }
  | { status: "done"; result: T; at: number };

function useCheck<T>(path: string) {
  const [state, setState] = useState<CheckState<T>>({ status: "idle" });
  const running = useRef(false);
  async function run() {
    if (running.current) return;
    running.current = true;
    setState({ status: "loading" });
    try {
      const result = await readJson<T>(path);
      setState({ status: "done", result, at: Date.now() });
    } catch (e) {
      setState({ status: "failed", error: e instanceof Error ? e.message : "检查失败，请重试。" });
    } finally {
      running.current = false;
    }
  }
  return { state, run };
}

const platformNames = { ios: "iOS", android: "Android" };

// Retain results and the capture lock when switching pages in the same workspace.
export function useDiagnostics() {
  const kmp = useCheck<KmpContractsResponse>("/api/kmp/contracts");
  const doctor = useCheck<DoctorResponse>("/api/doctor");
  const devices = useCheck<Tier1DevicesResponse>("/api/devices");
  const [busy, setBusy] = useState<CapturePlatform>();
  const [result, setResult] = useState<ReturnType<typeof captureOutcome>>();
  const running = useRef(false);

  async function capture(platform: CapturePlatform) {
    if (running.current) return;
    running.current = true;
    setBusy(platform);
    setResult(undefined);
    try {
      const response = await fetch("/api/devices/capture", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ platform }),
      });
      setResult(captureOutcome(platform, response.ok, await response.json()));
    } catch {
      setResult({
        name: platformNames[platform],
        tone: "warn",
        message: "未收到有效响应，执行结果未知。请先核对设备状态。",
        output: "",
      });
    } finally {
      running.current = false;
      setBusy(undefined);
    }
  }

  return { kmp, doctor, devices, busy, result, capture };
}

function Check<T>({
  title,
  description,
  icon,
  check,
  children,
}: {
  title: string;
  description: string;
  icon: IconName;
  check: { state: CheckState<T>; run: () => void };
  children: (result: T) => ReactNode;
}) {
  const { state, run } = check;
  const pending = state.status === "loading";
  const action = { idle: "开始检查", loading: "检查中…", failed: "重试", done: "重新检查" }[state.status];
  return (
    <section className="dl-panel ops-card ops-probe" aria-label={title}>
      <h2>
        <Icon name={icon} size={18} />
        {title}
      </h2>
      <div className="ops-body">
        <div role="status">
          {state.status === "done" ? (
            children(state.result)
          ) : state.status === "failed" ? (
            <div className="ops-mode caution">
              <Icon name="alert" size={16} />
              {state.error}
            </div>
          ) : (
            <p>{description}</p>
          )}
        </div>
        <div className="ops-line">
          <span className="wb-small">
            {state.status === "done"
              ? "检查于 " + displayTime(state.at)
              : state.status === "failed"
                ? "读取失败"
                : pending
                  ? "正在读取"
                  : "尚未检查"}
          </span>
          <button
            className="btn btn-sm btn-secondary"
            disabled={pending}
            aria-label={action + " " + title}
            onClick={run}
          >
            <Icon name={pending ? "loader" : "refresh"} size={14} />
            {action}
          </button>
        </div>
      </div>
    </section>
  );
}

function Contracts({ report, figmaSpec }: KmpContractsResponse) {
  const source =
    figmaSpec.source === "live-figma-api"
      ? "Figma 在线"
      : figmaSpec.source === "demo-figma-api"
        ? "Figma 演示"
        : "本地设计变量";
  return (
    <>
      <div className="ops-line">
        <strong>{report.overallScore} / 100 分</strong>
        <span className="dl-tag" data-tone={report.passed ? "good" : "warn"}>
          {report.passed ? "通过" : "未通过"}
        </span>
      </div>
      <p className="wb-small">
        {report.targetsDetected.join(" · ") || "未检测到目标平台"} · 共享{" "}
        {Math.round(report.commonCodeRatio * 100)}%
      </p>
      <p className="wb-small">
        {source} · {figmaSpec.frameName}（{figmaSpec.widthPx} × {figmaSpec.heightPx}）
      </p>
      {report.checks.map((check) => (
        <details key={check.contractId}>
          <summary>
            {check.contractId} · {check.name}{" "}
            <span className="dl-tag" data-tone={check.passed ? "good" : "warn"}>
              {check.passed ? "通过" : "未通过"}
            </span>
          </summary>
          <div className="wb-small">{check.details.join(" · ") || "无附加信息"}</div>
        </details>
      ))}
    </>
  );
}

function Tools({ cliDrivers, toolchains }: DoctorResponse) {
  return (
    <>
      <strong>
        {cliDrivers.filter((d) => d.ready).length} / {cliDrivers.length} 个驱动就绪
      </strong>
      {cliDrivers.map((d) => (
        <div key={d.driverId} className="ops-item">
          <div className="ops-line">
            <b>{d.driverId}</b>
            <span className="dl-tag" data-tone={d.ready ? "good" : "warn"}>
              {d.ready ? "就绪" : d.installed ? "未就绪" : "未安装"}
            </span>
          </div>
          <small>{d.version && d.ready ? d.version : d.note || d.version}</small>
        </div>
      ))}
      <details>
        <summary>
          工具链 · 已安装 {toolchains.filter((t) => t.installed).length} / {toolchains.length}
        </summary>
        {toolchains.map((tool) => (
          <p className="wb-small" key={tool.name}>
            {tool.name} · {tool.installed ? tool.version || "已安装" : "未安装"}
          </p>
        ))}
      </details>
    </>
  );
}

function DeviceList({ android, ios, harmonyos }: Tier1DevicesResponse) {
  const targets = [
    { name: "Android · ADB", ready: android.adbReady, items: android.devices },
    { name: "iOS · simctl", ready: ios.simctlReady, items: ios.simulators },
    { name: "HarmonyOS · HDC", ready: harmonyos.hdcReady, items: harmonyos.devices },
  ];
  return (
    <>
      {targets.map(({ name, ready, items }) => (
        <div key={name} className="ops-item">
          <div className="ops-line">
            <b>{name}</b>
            <span className="dl-tag" data-tone={ready ? undefined : "warn"}>
              {ready ? "检测到 " + items.length + " 台" : "工具不可用"}
            </span>
          </div>
          {items.map((item) => (
            <p className="wb-small" key={item.deviceId}>
              {item.name} {"osVersion" in item && String(item.osVersion)} ·{" "}
              {item.state === "booted"
                ? "已启动"
                : item.state === "available"
                  ? "未启动"
                  : item.state === "connected"
                    ? "已连接"
                    : item.state}
            </p>
          ))}
        </div>
      ))}
      <p className="wb-small">HarmonyOS · hvigorw {harmonyos.hvigorwReady ? "可用" : "不可用"}</p>
    </>
  );
}

function CaptureConfirm({
  platform,
  cancel,
  confirm,
}: {
  platform: CapturePlatform;
  cancel: () => void;
  confirm: () => void;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  useLayoutEffect(() => {
    const dialog = ref.current!;
    dialog.showModal();
    return () => dialog.close();
  }, []);
  return (
    <dialog
      ref={ref}
      className="ops-confirm"
      aria-labelledby="ops-title"
      aria-describedby="ops-impact"
      onCancel={(event) => {
        event.preventDefault();
        cancel();
      }}
    >
      <h2 id="ops-title">确认在 {platformNames[platform]} 上执行？</h2>
      <p id="ops-impact">
        将编译示例应用，在{platform === "ios" ? "已启动的 iOS 模拟器" : "已连接的 Android 真机或模拟器"}
        上安装或覆盖应用，启动或重启应用并保存屏幕截图。请先确认目标设备和屏幕内容。
      </p>
      <div className="wb-line">
        <button className="btn btn-secondary" onClick={cancel}>
          取消
        </button>
        <button className="btn" onClick={confirm}>
          确认安装并截图
        </button>
      </div>
    </dialog>
  );
}

export function DiagnosticsView({
  kmp,
  doctor,
  devices,
  busy,
  result,
  capture,
}: ReturnType<typeof useDiagnostics>) {
  const [requested, setRequested] = useState<CapturePlatform>();
  const checking = [kmp, doctor, devices].some((check) => check.state.status === "loading");
  return (
    <>
      <div className="wb-title">
        <h1>环境诊断</h1>
        <button
          className="btn"
          disabled={checking}
          onClick={() => {
            void kmp.run();
            void doctor.run();
            void devices.run();
          }}
        >
          <Icon name="refresh" size={16} />
          {checking ? "正在检查…" : "检查全部"}
        </button>
      </div>
      <div className="ops-probes">
        <Check
          icon="layers"
          title="KMP 架构契约"
          check={kmp}
          description="检查目标平台、共享代码占比和架构契约，并读取设计来源。"
        >
          {(value) => <Contracts {...value} />}
        </Check>
        <Check
          icon="terminal"
          title="CLI 与工具链"
          check={doctor}
          description="检测本机驱动、登录准备情况及构建工具的可用性。"
        >
          {(value) => <Tools {...value} />}
        </Check>
        <Check
          icon="monitor"
          title="设备池"
          check={devices}
          description="列出 Android、iOS 和 HarmonyOS 设备，区分已启动和可用的模拟器。"
        >
          {(value) => <DeviceList {...value} />}
        </Check>
      </div>
      <section className="dl-panel ops-card">
        <h2>
          <Icon name="play" size={17} />
          设备执行
        </h2>
        <div className="ops-body">
          <p>单独运行示例应用会编译、安装并截图。“检查全部”不会执行这些操作。</p>
          <div className="wb-line">
            {(["ios", "android"] as const).map((platform) => (
              <button
                key={platform}
                disabled={!!busy}
                className="btn btn-secondary"
                onClick={() => setRequested(platform)}
              >
                {platformNames[platform]} {busy === platform ? "正在执行…" : "安装并截图"}
              </button>
            ))}
          </div>
          {busy && <p role="status">{platformNames[busy]} 正在执行，请勿重复提交。</p>}
          {result && (
            <div role="status" className="ops-output">
              <strong className="dl-tag" data-tone={result.tone}>
                {result.name} · {result.message}
              </strong>
              {result.image && <img src={result.image} alt={result.name + " 设备截图"} />}
              {result.output && <pre className="code-block">{result.output}</pre>}
            </div>
          )}
        </div>
      </section>
      {requested && (
        <CaptureConfirm
          platform={requested}
          cancel={() => setRequested(undefined)}
          confirm={() => {
            setRequested(undefined);
            void capture(requested);
          }}
        />
      )}
    </>
  );
}
