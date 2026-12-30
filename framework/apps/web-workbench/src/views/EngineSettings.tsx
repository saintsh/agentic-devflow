import { useEffect, useRef } from "react";
import { Icon } from "../components/Icon";
import { Link, settingsPath, type Role } from "../lib/router";
import { driverLabels, engineMode } from "../lib/operations";
import type { useDiagnostics } from "./DiagnosticsView";

interface Props {
  diagnostics: ReturnType<typeof useDiagnostics>;
  role: Role;
  theme: string;
  setTheme: (value: string) => void;
  compact: boolean;
  setCompact: (value: boolean) => void;
  collapsed: boolean;
  setCollapsed: (value: boolean) => void;
  driverMode: string;
  onDriverModeChange: (v: string) => void;
  runLiveGradle: boolean;
  onRunLiveGradleChange: (v: boolean) => void;
  demoFallback: boolean;
  onDemoFallbackChange: (v: boolean) => void;
}

export function KeyboardHelp() {
  return <div className="ops-body">
    {[
      ["打开快速查找", "⌘ K / Ctrl K"],
      ["切换查找结果或已聚焦的待办", "↑ ↓"],
      ["打开选中结果", "Enter"],
      ["切换需求分区", "1 – 7"],
      ["在分区栏中切换", "← →"],
      ["关闭当前浮层", "Esc"],
      ["查看键盘快捷键", "?"],
    ].map(([label, keys]) => <div key={label} className="ops-help">{label}<kbd>{keys}</kbd></div>)}
  </div>;
}

export function ShortcutButton() {
  const modal = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const showHelp = (event: KeyboardEvent) => {
      if (event.key !== "?" || event.isComposing || event.repeat || event.defaultPrevented ||
        event.metaKey || event.ctrlKey || event.altKey || document.querySelector("dialog[open]") ||
        (event.target instanceof HTMLElement && event.target.closest("input,textarea,select,[contenteditable]"))) return;
      event.preventDefault();
      modal.current?.showModal();
    };
    document.addEventListener("keydown", showHelp);
    return () => document.removeEventListener("keydown", showHelp);
  }, []);
  return <>
    <button className="wb-icon flow-help" aria-label="键盘快捷键" title="键盘快捷键（?）" aria-haspopup="dialog"
      onClick={() => modal.current?.showModal()}><Icon name="keyboard" size={17}/></button>
    <dialog className="ops-confirm" aria-label="键盘快捷键" ref={modal}>
      <h2>键盘快捷键</h2>
      <KeyboardHelp/>
      <form method="dialog" className="wb-line"><button className="btn btn-sm">知道了</button></form>
    </dialog>
  </>;
}

export function EngineSettings(props: Props) {
  const mode = engineMode(props.driverMode, props.runLiveGradle);
  const { doctor,kmp,devices } = props.diagnostics;
  const status = {idle:"尚未检查",loading:"检查中",failed:"检查失败",done:"已检查"};
  return (
    <>
      <div className="wb-title">
        <div><h1>设置</h1><p>管理执行引擎、界面偏好与本地环境诊断。</p></div>
        <Link className="wb-link" to={settingsPath(props.role, "diagnostics")}>
          检查运行环境 <Icon name="arrowRight" size={15} />
        </Link>
      </div>
      <div className="ops-grid">
        <div>
          <section className="dl-panel ops-card">
            <h2>
              <Icon name="terminal" size={18} /> 执行引擎 <small>仅在当前工作台会话生效</small>
            </h2>
            <div className="ops-body">
              <label className="ops-driver">
                编码与修复驱动模式
                <select
                  className="select"
                  value={props.driverMode}
                  onChange={(e) => props.onDriverModeChange(e.target.value)}
                >
                  {Object.entries(driverLabels).map(([id, label]) => (
                    <option key={id} value={id}>
                      {label}
                    </option>
                  ))}
                </select>
              </label>
              <div className={"ops-mode" + (mode.warn ? " caution" : "")} role="status">
                <Icon name={mode.warn ? "alert" : "info"} size={17} />
                <div>
                  <strong>{mode.label}</strong>
                  <p>{mode.hint}</p>
                </div>
              </div>
              <label className="ops-check">
                <input
                  type="checkbox"
                  checked={props.runLiveGradle}
                  onChange={(e) => props.onRunLiveGradleChange(e.target.checked)}
                />
                <span>
                  启用真实 JVM 验证
                  <small>
                    执行时使用 <code>./gradlew :shared:jvmTest</code>
                  </small>
                </span>
              </label>
              <label className="ops-check">
                <input
                  type="checkbox"
                  checked={props.demoFallback}
                  onChange={(e) => props.onDemoFallbackChange(e.target.checked)}
                />
                <span>
                  模拟防刷分拦截与跨 CLI 接力<small>用于演示 QA 修复时的拦截与驱动切换过程。</small>
                </span>
              </label>
            </div>
          </section>
          <section className="dl-panel ops-card">
            <h2><Icon name="monitor" size={18}/> 环境诊断 <small>当前会话</small></h2>
            <div className="ops-body">
              {([["CLI 与工具链",doctor.state],["KMP 契约",kmp.state],["设备环境",devices.state]] as const)
                .map(([title,state]) => <div className="flow-between" key={title}>
                  <strong>{title}</strong>
                  <span>{status[state.status]}{state.status === "done" && " · " + new Date(state.at).toLocaleTimeString()}</span>
                </div>)}
              <Link className="wb-link" to={settingsPath(props.role,"diagnostics")}>打开环境诊断 <Icon name="arrowRight" size={15}/></Link>
            </div>
          </section>
          <details className="dl-panel ops-guide">
            <summary>开发者 IDE 接入指南</summary>
            <p>在 Cursor、Windsurf 或 Antigravity 中配置当前项目的 MCP 服务。</p>
            <pre className="code-block">
              {JSON.stringify(
                { mcpServers: { "client-agent-os": { command: "pnpm", args: ["mcp:server"] } } },
                null,
                2,
              )}
            </pre>
          </details>
        </div>
        <div>
          <section className="dl-panel ops-card">
            <h2>
              <Icon name="panel" size={18} /> 显示偏好 <small>保存在当前浏览器</small>
            </h2>
            <div className="ops-body">
              <div className="ops-pref" role="group" aria-label="主题">
                <b>主题</b>
                <div>
                  {(["light", "dark"] as const).map((key) => (
                    <button key={key} aria-pressed={props.theme === key} onClick={() => props.setTheme(key)}>
                      <Icon name={key === "light" ? "sun" : "moon"} size={15} />
                      {key === "light" ? "浅色" : "暗色"}
                    </button>
                  ))}
                </div>
              </div>
              <div className="ops-pref" role="group" aria-label="收件箱密度">
                <b>收件箱密度</b>
                <div>
                  {[false, true].map((value) => (
                    <button
                      key={String(value)}
                      aria-pressed={props.compact === value}
                      onClick={() => props.setCompact(value)}
                    >
                      <Icon name={value ? "rows" : "list"} size={15} />
                      {value ? "紧凑" : "标准"}
                    </button>
                  ))}
                </div>
              </div>
              <div className="ops-pref" role="group" aria-label="桌面侧栏">
                <b>桌面侧栏</b>
                <div>
                  {[false,true].map(value => <button key={String(value)} aria-pressed={props.collapsed === value}
                    onClick={() => props.setCollapsed(value)}>{value ? "收起" : "展开"}</button>)}
                </div>
              </div>
            </div>
          </section>
          <section className="dl-panel ops-card">
            <h2>
              <Icon name="keyboard" size={18} /> 键盘快捷操作
            </h2>
            <KeyboardHelp/>
          </section>
        </div>
      </div>
    </>
  );
}
