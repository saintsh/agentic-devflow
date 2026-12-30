import { describe, expect, it } from "vitest";
import { resolve } from "node:path";
import {
  comparePngBuffers,
  decodePng,
  encodePng,
  loadCheckoutTokenRenderDefaults,
  renderCheckoutVisualPng,
  runDualEngineVisualCritique,
} from "@client-agent-os/verifier-engine";
import { fetchFigmaNodePng } from "@client-agent-os/mcp-connectors";

describe("PNG Pixel Diff Engine & Figma Image Connector", () => {
  it("encodes and decodes RGBA PNG buffers losslessly", () => {
    const rgba = new Uint8Array(4 * 4 * 4);
    for (let i = 0; i < 16; i += 1) {
      rgba[i * 4] = (i * 17) & 0xff;
      rgba[i * 4 + 1] = (255 - i * 11) & 0xff;
      rgba[i * 4 + 2] = (i * 29) & 0xff;
      rgba[i * 4 + 3] = 255;
    }
    const png = encodePng(4, 4, rgba);
    const decoded = decodePng(png);
    expect(decoded.width).toBe(4);
    expect(decoded.height).toBe(4);
    expect(Buffer.from(decoded.data).equals(Buffer.from(rgba))).toBe(true);
  });

  it("returns 0.00% diff on identical token-compliant Checkout PNGs", () => {
    const defaults = loadCheckoutTokenRenderDefaults(
      resolve("examples/kmp-showcase-app/design-tokens.json"),
    );
    const refPng = renderCheckoutVisualPng({
      ...defaults,
      platform: "harmonyos",
      theme: "light",
      fontScale: 1.3,
    });
    const actualPng = renderCheckoutVisualPng({
      ...defaults,
      platform: "harmonyos",
      theme: "light",
      fontScale: 1.3,
    });

    const result = comparePngBuffers(refPng, actualPng);
    expect(result.matched).toBe(true);
    expect(result.diffPixels).toBe(0);
    expect(result.diffRatioPct).toBe(0);
    expect(result.similarityScore).toBe(1);
    expect(decodePng(result.diffPngBuffer).width).toBe(390);
    expect(decodePng(result.diffPngBuffer).height).toBe(220);
  });

  it("detects corner-radius, color, and overflow regressions and produces a Diff Heatmap PNG", () => {
    const defaults = loadCheckoutTokenRenderDefaults(
      resolve("examples/kmp-showcase-app/design-tokens.json"),
    );
    const referencePng = renderCheckoutVisualPng({
      ...defaults,
      platform: "harmonyos",
      theme: "light",
      fontScale: 1.3,
    });
    const regressedPng = renderCheckoutVisualPng({
      ...defaults,
      platform: "harmonyos",
      theme: "light",
      fontScale: 1.3,
      cardRadius: 2,
      buttonColorHex: "#DC2626",
      ellipsis: false,
    });

    const result = comparePngBuffers(referencePng, regressedPng);
    expect(result.matched).toBe(false);
    expect(result.diffPixels).toBeGreaterThan(5000);
    expect(result.diffRatioPct).toBeGreaterThan(5);
    expect(result.similarityScore).toBeLessThan(0.95);

    const critique = runDualEngineVisualCritique({
      diffChunks: [],
      screenshots: { referencePng, actualPng: regressedPng },
    });
    expect(critique.passed).toBe(false);
    expect(critique.layoutFindings.some((f) => f.includes("PNG pixel diff exceeded"))).toBe(true);
  });

  it("falls back cleanly to deterministic token-rendered PNG when FIGMA_ACCESS_TOKEN is unset", async () => {
    const prev = process.env.FIGMA_ACCESS_TOKEN;
    delete process.env.FIGMA_ACCESS_TOKEN;
    try {
      const rendered = await fetchFigmaNodePng({
        fileKey: "figma-demo-kmp-checkout",
        nodeId: "104:882",
        fallbackRenderer: () =>
          renderCheckoutVisualPng({
            platform: "android",
            theme: "dark",
            fontScale: 1,
          }),
      });
      expect(rendered.source).toBe("local-token-render");
      expect(rendered.byteLength).toBeGreaterThan(500);
      expect(decodePng(rendered.pngBuffer).width).toBe(390);
    } finally {
      if (prev !== undefined) process.env.FIGMA_ACCESS_TOKEN = prev;
    }
  });
});
