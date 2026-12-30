import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { startControlPlane } from "@client-agent-os/control-plane";
import {
  fetchFigmaFrameSpec,
  fetchFigmaNodePng,
} from "@client-agent-os/mcp-connectors";
import {
  comparePngBuffers,
  decodePng,
  loadCheckoutTokenRenderDefaults,
  renderCheckoutVisualPng,
} from "@client-agent-os/verifier-engine";

const cleanups: Array<() => Promise<void> | void> = [];

afterEach(async () => {
  while (cleanups.length) {
    await cleanups.pop()!();
  }
});

describe("Self-Hosted Demo Figma REST API v1 (Protocol-Compatible with Figma Cloud)", () => {
  it("serves real Figma v1 node specs & PNG assets over HTTP and detects v2 design drift via pixel diff", async () => {
    const tmpDir = mkdtempSync(join(tmpdir(), "aos-demo-figma-"));
    cleanups.push(() => rmSync(tmpDir, { recursive: true, force: true }));

    const cp = await startControlPlane({
      port: 0,
      configPath: "agentic.config.example.yaml",
      sqlitePath: join(tmpDir, "db.sqlite"),
      artifactsDir: join(tmpDir, "artifacts"),
      seedDemo: false,
    });
    cleanups.push(() => cp.close());

    const apiBaseUrl = `${cp.url}/api/demo-figma`;

    // 1. Catalog endpoint lists both v1 Baseline and v2 Refresh Demo files
    const catRes = await fetch(`${apiBaseUrl}/catalog`);
    expect(catRes.status).toBe(200);
    const catalog = (await catRes.json()) as { files: Array<{ fileKey: string }> };
    expect(catalog.files.map((f) => f.fileKey)).toEqual([
      "figma-demo-kmp-checkout",
      "figma-demo-kmp-checkout-v2",
    ]);

    // 2. Enforces X-Figma-Token header just like Figma Cloud
    const unauthRes = await fetch(
      `${apiBaseUrl}/v1/images/figma-demo-kmp-checkout?ids=checkout:ios:light:1.3`,
    );
    expect(unauthRes.status).toBe(403);

    // 3. Real HTTP fetchFigmaFrameSpec + fetchFigmaNodePng for v1 Baseline -> 0.00% diff vs KMP tokens
    const spec = await fetchFigmaFrameSpec({
      fileKey: "figma-demo-kmp-checkout",
      nodeId: "checkout:ios:light:1.3",
      apiBaseUrl,
      figmaAccessToken: "demo-figma-local-token",
    });
    expect(spec.source).toBe("demo-figma-api");
    expect(spec.widthPx).toBe(390);
    expect(spec.heightPx).toBe(220);

    const v1Img = await fetchFigmaNodePng({
      fileKey: "figma-demo-kmp-checkout",
      nodeId: "checkout:ios:light:1.3",
      apiBaseUrl,
      figmaAccessToken: "demo-figma-local-token",
      fallbackRenderer: () => Buffer.alloc(0),
    });
    expect(v1Img.source).toBe("demo-figma-api");
    expect(decodePng(v1Img.pngBuffer).width).toBe(390);

    const tokenDefaults = loadCheckoutTokenRenderDefaults(
      resolve("examples/kmp-showcase-app/design-tokens.json"),
    );
    const currentKmpPng = renderCheckoutVisualPng({
      ...tokenDefaults,
      platform: "ios",
      theme: "light",
      fontScale: 1.3,
    });

    const v1Diff = comparePngBuffers(v1Img.pngBuffer, currentKmpPng);
    expect(v1Diff.matched).toBe(true);
    expect(v1Diff.diffRatioPct).toBe(0);

    // 4. Real HTTP fetchFigmaNodePng for v2 Design Refresh -> triggers real visual drift heatmap!
    const v2Img = await fetchFigmaNodePng({
      fileKey: "figma-demo-kmp-checkout-v2",
      nodeId: "checkout:ios:light:1.3",
      apiBaseUrl,
      figmaAccessToken: "demo-figma-local-token",
      fallbackRenderer: () => Buffer.alloc(0),
    });
    expect(v2Img.source).toBe("demo-figma-api");
    const v2Diff = comparePngBuffers(v2Img.pngBuffer, currentKmpPng);
    expect(v2Diff.matched).toBe(false);
    expect(v2Diff.diffPixels).toBeGreaterThan(10_000);
    expect(v2Diff.diffRatioPct).toBeGreaterThan(10);
  });
});
