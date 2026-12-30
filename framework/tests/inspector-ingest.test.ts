import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { startControlPlane } from "@client-agent-os/control-plane";

const cleanupCallbacks: Array<() => Promise<void> | void> = [];

afterEach(async () => {
  while (cleanupCallbacks.length) {
    const fn = cleanupCallbacks.pop()!;
    await fn();
  }
});

describe("KMP Inspector SDK HTTP Intake (POST /api/inspector/ingest)", () => {
  it("routes raw ui_walkthrough and wrapped bug ReproBundles from Debug builds into the active requirement", async () => {
    const tmpDir = mkdtempSync(join(tmpdir(), "aos-inspector-test-"));
    cleanupCallbacks.push(() => rmSync(tmpDir, { recursive: true, force: true }));

    const server = await startControlPlane({
      port: 0,
      configPath: "agentic.config.example.yaml",
      sqlitePath: join(tmpDir, "control-plane.sqlite"),
      artifactsDir: join(tmpDir, "artifacts"),
      seedDemo: true,
    });
    cleanupCallbacks.push(() => server.close());

    // 1. Seeded workspace has REQ-CHECKOUT; first move it through mock dev so it has an active candidate
    const clarifyRes = await fetch(`${server.url}/api/requirements/REQ-CHECKOUT/clarify`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ autoDevelop: true, driverMode: "mock-triad" }),
    });
    expect(clarifyRes.status).toBe(200);

    // 2. Submit a raw ReproBundle (kind = ui_walkthrough) just like kmp-inspector-sdk posts
    const uiBundle = {
      schemaVersion: "1.0",
      bundleId: "rb-ohos-ui-99",
      kind: "ui_walkthrough",
      title: "1.3x 大字体下卡片标题折行超出安全边距",
      description: "Mate 70 Pro 1.3x 字体下商品标题右侧缺少省略号",
      platform: "harmonyos",
      osVersion: "HarmonyOS NEXT 5.0",
      deviceModel: "HUAWEI Mate 70 Pro",
      theme: "light",
      fontScale: 1.3,
      route: "/checkout",
      moduleHint: "shared",
      stateSnapshot: { reqId: "REQ-CHECKOUT", pinX: 62, pinY: 38 },
      uiNodeRef: { testTag: "checkout.screen.summary_card" },
    };

    const uiRes = await fetch(`${server.url}/api/inspector/ingest`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(uiBundle),
    });
    expect(uiRes.status).toBe(200);
    const uiJson = (await uiRes.json()) as {
      routedTo: string;
      reqId: string;
      issue: { issueId: string; pinX: number; pinY: number; note: string; platform: string };
    };
    expect(uiJson.routedTo).toBe("requirement_ui_issue");
    expect(uiJson.reqId).toBe("REQ-CHECKOUT");
    expect(uiJson.issue.platform).toBe("harmonyos");
    expect(uiJson.issue.pinX).toBe(62);
    expect(uiJson.issue.pinY).toBe(38);
    expect(uiJson.issue.note).toContain("HUAWEI Mate 70 Pro");
    expect(uiJson.issue.note).toContain("checkout.screen.summary_card");

    // 3. Submit a wrapped ReproBundle (kind = bug + crashTrace) with idempotency requestId
    const bugPayload = {
      reqId: "REQ-CHECKOUT",
      requestId: "req-inspector-bug-1",
      bundle: {
        schemaVersion: "1.0",
        bundleId: "rb-ios-bug-77",
        kind: "bug",
        title: "连续点击提交按钮触发状态竞态异常",
        description: "弱网下快速连点下单出现重复提交",
        platform: "ios",
        osVersion: "iOS 18.2",
        deviceModel: "iPhone 16 Pro",
        theme: "dark",
        fontScale: 1.0,
        route: "/checkout",
        crashTrace: "IllegalStateException at CheckoutReducer.reduce(CheckoutContract.kt:44)",
      },
    };

    const bugRes1 = await fetch(`${server.url}/api/inspector/ingest`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(bugPayload),
    });
    expect(bugRes1.status).toBe(200);
    const bugJson1 = (await bugRes1.json()) as {
      routedTo: string;
      bug: { bugId: string; severity: string; description: string };
    };
    expect(bugJson1.routedTo).toBe("requirement_qa_bug");
    expect(bugJson1.bug.severity).toBe("P0");
    expect(bugJson1.bug.description).toContain("iPhone 16 Pro");
    expect(bugJson1.bug.description).toContain("IllegalStateException");

    // Idempotent retry returns the exact same bugId without duplicating
    const bugRes2 = await fetch(`${server.url}/api/inspector/ingest`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(bugPayload),
    });
    expect(bugRes2.status).toBe(200);
    const bugJson2 = (await bugRes2.json()) as { bug: { bugId: string } };
    expect(bugJson2.bug.bugId).toBe(bugJson1.bug.bugId);

    // 4. Rejects malformed ReproBundle cleanly with HTTP 400
    const badRes = await fetch(`${server.url}/api/inspector/ingest`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ kind: "unknown_kind" }),
    });
    expect(badRes.status).toBe(400);
  });

  it("executes standalone workflow when no matching requirement candidate exists", async () => {
    const tmpDir = mkdtempSync(join(tmpdir(), "aos-inspector-standalone-"));
    cleanupCallbacks.push(() => rmSync(tmpDir, { recursive: true, force: true }));

    const server = await startControlPlane({
      port: 0,
      sqlitePath: join(tmpDir, "control-plane.sqlite"),
      artifactsDir: join(tmpDir, "artifacts"),
      seedDemo: false,
    });
    cleanupCallbacks.push(() => server.close());

    const res = await fetch(`${server.url}/api/inspector/ingest`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        schemaVersion: "1.0",
        bundleId: "rb-android-standalone-1",
        kind: "bug",
        title: "Standalone crash repro",
        description: "NPE on coupon dismiss",
        platform: "android",
        osVersion: "Android 15",
        deviceModel: "Pixel 9 Pro",
        route: "/checkout",
      }),
    });
    expect(res.status).toBe(200);
    const json = (await res.json()) as { routedTo: string; card: { runId: string } };
    expect(json.routedTo).toBe("standalone_workflow");
    expect(json.card.runId).toBeTruthy();
  });
});
