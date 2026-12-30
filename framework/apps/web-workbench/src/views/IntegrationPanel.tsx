import { useEffect, useState } from "react";
import type { EnterpriseClient, IntegrationView } from "../../../control-plane/src/enterprise-client";
const label = {
  ready: "已登记，等待合版",
  running: "正在核验成员并复建双端内置包",
  passed: "合版核验通过",
  blocked: "合版已阻断，请核对成员当前回执、兼容性和产物",
  interrupted: "未找到完整合版回执，已暂停重复执行",
};
export function IntegrationPanel({ api }: { api: EnterpriseClient }) {
  const [view, setView] = useState<IntegrationView>(),
    [sending, send] = useState(false),
    [failed, fail] = useState(false);
  useEffect(() => {
    if (sending) return;
    let cancelled = false,
      timer: number | undefined;
    async function refresh() {
      try {
        const result = await api.integration();
        if (cancelled) return;
        setView(result);
        fail(false);
        timer = window.setTimeout(refresh, result.status === "running" ? 3000 : 15000);
      } catch {
        if (cancelled) return;
        setView(undefined);
        fail(true);
        timer = window.setTimeout(refresh, 10000);
      }
    }
    void refresh();
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [api, sending]);
  async function launch() {
    if (!view || sending || view.status !== "ready") return;
    send(true);
    try {
      setView(await api.integration(view.key));
    } catch {
      setView(undefined);
      fail(true);
    } finally {
      send(false);
    }
  }
  return (
    <section aria-label="多需求合版" data-testid="integration-panel" data-status={view?.status}>
      <small>版本交付 · 无设备验证</small>
      <h2>多需求合版</h2>
      {view && (
        <ul>
          {view.modules.map((m) => (
            <li key={m}>{m}</li>
          ))}
        </ul>
      )}
      <p aria-live="polite">
        {failed ? "暂时无法核对合版回执，请检查访问权限。" : view ? label[view.status] : "正在核对合版成员…"}
      </p>
      {view?.status === "ready" && (
        <button className="primary" disabled={sending} onClick={launch}>
          发起合版验证
        </button>
      )}
      {view?.status === "passed" && (
        <>
          <p>
            公共能力 {view.capabilities} 项 · 变更 {view.paths} 个文件 · 工程测试 {view.tests} 项 · 兼容性检查{" "}
            {view.compatibility} 项
          </p>
          <small>
            合版回执 <code>{view.id}</code>
          </small>
        </>
      )}
    </section>
  );
}
