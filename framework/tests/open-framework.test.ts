import { expect, it } from "vitest";
import { mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { startControlPlane } from "@client-agent-os/control-plane";
import { loadReferenceTarget } from "@client-agent-os/core-types";

it("keeps the reference adapter optional and rejects unknown settings, unsafe target names and incomplete pins", () => {
  const defaults = loadReferenceTarget();
  expect(defaults.appId).toBe("org.example.reference");
  expect(defaults.shared).toEqual({});
  const dir = mkdtempSync(join(tmpdir(), "native-config-"));
  try {
    const file = join(dir, "target.json");
    expect(() => loadReferenceTarget("local.json")).toThrow();
    const active = { ...defaults, appId: "org.example.checkout", iosProduct: "Checkout",
      iosScheme: "Checkout", androidActivity: "org.example.checkout.MainActivity",
      shared: { client: { sourcePin: "b".repeat(64), suitePin: "c".repeat(64) } } };
    writeFileSync(file, JSON.stringify(active));
    expect(loadReferenceTarget(file)).toEqual(active);
    const link = join(dir, "link.json");
    symlinkSync(file, link);
    expect(() => loadReferenceTarget(link)).toThrow();
    for (const patch of [{ iosProduct: "../escape" }, { command: "test" }, { iosScheme: "-target" },
      { appId: "bad/id" }, { shared: { client: { sourcePin: "b".repeat(64) } } }, { pods: {} }]) {
      writeFileSync(file, JSON.stringify({ ...active, ...patch }));
      expect(() => loadReferenceTarget(file)).toThrow();
    }
    writeFileSync(file, " ".repeat(65537));
    expect(() => loadReferenceTarget(file)).toThrow();
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

it("keeps the same requirement and replacement across restarts, invalidates stale sign-off and isolates storage", async () => {
  const dir = mkdtempSync(join(tmpdir(), "devflow-lifecycle-"));
  const start = (name: string) => startControlPlane({
    host: "127.0.0.1", port: 0, configPath: "agentic.config.example.yaml", seedDemo: false, exampleOnly: true,
    sqlitePath: join(dir, name + ".sqlite"), artifactsDir: join(dir, name + "-artifacts"),
  });
  let service = await start("checks");
  async function post(route: string, body: object, status = 200) {
    const response = await fetch(service.url + "/api/requirements" + route, {
      method: "POST", headers: { "Content-Type": "application/json", Origin: service.url },
      body: JSON.stringify(body),
    });
    const payload = await response.json();
    expect(response.status, JSON.stringify(payload).slice(0, 100)).toBe(status);
    return payload;
  }
  try {
    const request = { title: "示例商品详情", prdMarkdown: "活动结束后禁止下单", targetModule: "shared/product", requestId: "one-request" };
    const { requirement } = await post("", request);
    const path = "/" + requirement.reqId;
    await post(path + "/clarify", {});
    await post(path + "/dev", { driverMode: "codex-cli", runLiveTier0Gradle: true }, 403);
    const { requirement: dev } = await post(path + "/dev", { driverMode: "mock-triad" });
    const { issue, requirement: update } = await post(path + "/ui-issues", {
      platform: "android", theme: "light", fontScale: 1.3, pinX: 32, pinY: 40, note: "大字体标题截断",
    });
    const accept = path + "/ui-issues/" + issue.issueId + "/accept";
    expect(update.candidate.parentId).toBe(dev.candidate.id);
    await post(accept, { candidateId: update.candidate.id });
    const { bug, requirement: next } = await post(path + "/qa/bugs", {
      title: "到期仍能下单", description: "恢复前台时未刷新", platform: "android",
    });
    expect(next.candidate.parentId).toBe(update.candidate.id);
    await service.close();
    service = await start("checks");
    // Replaying the creation key returns its original response. Read current state
    // through the same projection the workbench consumes after a refresh.
    expect((await post("", request)).requirement.reqId).toBe(requirement.reqId);
    const current = await (await fetch(service.url + "/api/requirements")).json();
    expect(current.requirements).toHaveLength(1);
    const [restored] = current.requirements;
    expect(restored.reqId).toBe(requirement.reqId);
    expect(restored.candidate.id).toBe(next.candidate.id);
    expect(restored.uiIssues[0].status).toBe("ready_for_designer");
    expect(restored.qaBugs[0].status).toBe("ready_for_qa");
    await post(accept, { candidateId: update.candidate.id }, 409);
    const token = { candidateId: next.candidate.id };
    await post(accept, token);
    const { requirement: verified } = await post(path + "/qa/bugs/" + bug.bugId + "/close", token);
    expect(verified.readiness.readyForRelease).toBe(false);
    const cross = await fetch(service.url + "/api/requirements", { headers: { Origin: "https://elsewhere.invalid" } });
    expect(cross.status).toBe(403);
    expect(cross.headers.has("access-control-allow-origin")).toBe(false);
    await service.close();
    service = await start("empty");
    const separate = await (await fetch(service.url + "/api/requirements")).json();
    expect(separate.requirements).toEqual([]);
  } finally {
    await service.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
