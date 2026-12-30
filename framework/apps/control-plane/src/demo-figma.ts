import type { IncomingMessage, ServerResponse } from "node:http";
import { join } from "node:path";
import type { PlatformTarget } from "@client-agent-os/core-types";
import {
  loadCheckoutTokenRenderDefaults,
  renderCheckoutVisualPng,
  type CheckoutSurfaceRenderSpec,
} from "@client-agent-os/verifier-engine";

export const DEMO_FIGMA_TOKEN = "demo-figma-local-token";

interface DemoFigmaFrameVariant {
  fileKey: string;
  fileName: string;
  nodeId: string;
  frameName: string;
  description: string;
  overrides: Partial<CheckoutSurfaceRenderSpec>;
}

const DEMO_FIGMA_FILES: Record<string, DemoFigmaFrameVariant> = {
  "figma-demo-kmp-checkout": {
    fileKey: "figma-demo-kmp-checkout",
    fileName: "ClientAgentOS · KMP Checkout Design System (v1 Baseline)",
    nodeId: "104:882",
    frameName: "CheckoutSummary / v1 Baseline (12dp Radius · Brand Blue CTA)",
    description: "标准结账页基线设计稿：12dp 圆角、16dp 边距、2 行省略号、#2563EB 主按钮（与当前 KMP 代码 0.00% 像素一致）。",
    overrides: {},
  },
  "figma-demo-kmp-checkout-v2": {
    fileKey: "figma-demo-kmp-checkout-v2",
    fileName: "ClientAgentOS · KMP Checkout Refresh (v2 Visual Drift Demo)",
    nodeId: "208:901",
    frameName: "CheckoutSummary / v2 Refresh (16dp Radius · Indigo CTA)",
    description: "设计稿改版 v2（用于演示视觉偏移检测）：圆角调整为 16dp、主按钮升级为 Indigo #4F46E5，对比现有代码会触发真实像素差异热力图。",
    overrides: {
      cardRadius: 16,
      buttonColorHex: "#4F46E5",
    },
  },
};

function parseSlotFromNodeId(
  nodeId: string,
  fallbackPlatform: PlatformTarget = "android",
): { platform: PlatformTarget; theme: "light" | "dark"; fontScale: number } {
  // Supports structured node IDs like `checkout:android:light:1.3` or `ios-dark-1`
  const m = nodeId.match(/(android|ios|harmonyos)[:\-_](light|dark)[:\-_](1\.3|1(?:\.0)?)/i);
  if (m) {
    return {
      platform: m[1]!.toLowerCase() as PlatformTarget,
      theme: m[2]!.toLowerCase() as "light" | "dark",
      fontScale: Number(m[3]!),
    };
  }
  return { platform: fallbackPlatform, theme: "light", fontScale: 1 };
}

function sendJson(res: ServerResponse, status: number, payload: unknown): void {
  res.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Access-Control-Allow-Origin": "*",
  });
  res.end(JSON.stringify(payload));
}

/**
 * Self-hosted Figma REST API v1 compatible Demo server mounted at `/api/demo-figma`.
 *
 * Implements the exact Figma REST API v1 wire contract:
 *  - `GET /api/demo-figma/catalog`
 *  - `GET /api/demo-figma/v1/files/:fileKey/nodes?ids=:nodeId`
 *  - `GET /api/demo-figma/v1/images/:fileKey?ids=:nodeId&format=png&scale=2`
 *  - `GET /api/demo-figma/assets/:fileKey/:nodeId.png`
 *
 * Switching from this Demo to live Figma Cloud requires ZERO code changes — only set
 * `FIGMA_ACCESS_TOKEN=<real token>` and unset `FIGMA_API_BASE_URL`.
 */
export function handleDemoFigmaRequest(
  req: IncomingMessage,
  res: ServerResponse,
  url: URL,
  repoRoot: string,
): boolean {
  const pathname = url.pathname;
  if (!pathname.startsWith("/api/demo-figma")) return false;

  const host = req.headers.host ?? "127.0.0.1:4310";
  const origin = `http://${host}`;
  const tokensPath = join(repoRoot, "design-tokens.json");
  const tokenDefaults = loadCheckoutTokenRenderDefaults(tokensPath);

  if (req.method === "GET" && pathname === "/api/demo-figma/catalog") {
    const files = Object.values(DEMO_FIGMA_FILES).map((f) => ({
      ...f,
      apiBaseUrl: `${origin}/api/demo-figma`,
      sampleToken: DEMO_FIGMA_TOKEN,
      nodesEndpoint: `${origin}/api/demo-figma/v1/files/${encodeURIComponent(f.fileKey)}/nodes?ids=${encodeURIComponent(f.nodeId)}`,
      imagesEndpoint: `${origin}/api/demo-figma/v1/images/${encodeURIComponent(f.fileKey)}?ids=${encodeURIComponent(f.nodeId)}&format=png&scale=2`,
      previewPngUrl: `${origin}/api/demo-figma/assets/${encodeURIComponent(f.fileKey)}/${encodeURIComponent("checkout:android:light:1")}.png`,
      iosPreviewPngUrl: `${origin}/api/demo-figma/assets/${encodeURIComponent(f.fileKey)}/${encodeURIComponent("checkout:ios:light:1.3")}.png`,
    }));
    sendJson(res, 200, {
      mode: "demo-figma-rest-v1",
      usageHint: `export FIGMA_API_BASE_URL=${origin}/api/demo-figma && export FIGMA_ACCESS_TOKEN=${DEMO_FIGMA_TOKEN}`,
      files,
    });
    return true;
  }

  // Real Figma REST API v1: GET /v1/files/:fileKey/nodes?ids=...
  const nodesMatch = pathname.match(/^\/api\/demo-figma\/v1\/files\/([^/]+)\/nodes$/);
  if (req.method === "GET" && nodesMatch) {
    const token = req.headers["x-figma-token"];
    if (!token) {
      sendJson(res, 403, { status: 403, err: "Missing X-Figma-Token header" });
      return true;
    }
    const fileKey = decodeURIComponent(nodesMatch[1]!);
    const variant = DEMO_FIGMA_FILES[fileKey] ?? DEMO_FIGMA_FILES["figma-demo-kmp-checkout"]!;
    const ids = (url.searchParams.get("ids") ?? variant.nodeId)
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean);

    const nodes: Record<string, unknown> = {};
    for (const id of ids) {
      const slot = parseSlotFromNodeId(id);
      nodes[id] = {
        document: {
          id,
          name: `${variant.frameName} [${slot.platform.toUpperCase()} ${slot.theme} ${slot.fontScale}x]`,
          type: "FRAME",
          absoluteBoundingBox: { x: 0, y: 0, width: 390, height: 220 },
          cornerRadius: variant.overrides.cardRadius ?? tokenDefaults.cardRadius ?? 12,
          paddingLeft: variant.overrides.cardPadding ?? tokenDefaults.cardPadding ?? 16,
          paddingRight: variant.overrides.cardPadding ?? tokenDefaults.cardPadding ?? 16,
          children: [
            { id: `${id}:card`, name: "checkout.screen.summary_card", type: "FRAME" },
            { id: `${id}:cta`, name: "checkout.screen.submit_button", type: "RECTANGLE" },
          ],
        },
      };
    }

    sendJson(res, 200, {
      name: variant.fileName,
      lastModified: new Date().toISOString(),
      version: "demo-v1",
      nodes,
    });
    return true;
  }

  // Real Figma Images API v1: GET /v1/images/:fileKey?ids=...&format=png&scale=2
  const imagesMatch = pathname.match(/^\/api\/demo-figma\/v1\/images\/([^/]+)$/);
  if (req.method === "GET" && imagesMatch) {
    const token = req.headers["x-figma-token"];
    if (!token) {
      sendJson(res, 403, { status: 403, err: "Missing X-Figma-Token header" });
      return true;
    }
    const fileKey = decodeURIComponent(imagesMatch[1]!);
    const variant = DEMO_FIGMA_FILES[fileKey] ?? DEMO_FIGMA_FILES["figma-demo-kmp-checkout"]!;
    const ids = (url.searchParams.get("ids") ?? variant.nodeId)
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean);

    const images: Record<string, string> = {};
    for (const id of ids) {
      images[id] = `${origin}/api/demo-figma/assets/${encodeURIComponent(fileKey)}/${encodeURIComponent(id)}.png`;
    }

    sendJson(res, 200, { err: null, images });
    return true;
  }

  // PNG Asset CDN Endpoint: GET /api/demo-figma/assets/:fileKey/:nodeId.png
  const assetMatch = pathname.match(/^\/api\/demo-figma\/assets\/([^/]+)\/(.+)\.png$/);
  if (req.method === "GET" && assetMatch) {
    const fileKey = decodeURIComponent(assetMatch[1]!);
    const nodeId = decodeURIComponent(assetMatch[2]!);
    const variant = DEMO_FIGMA_FILES[fileKey] ?? DEMO_FIGMA_FILES["figma-demo-kmp-checkout"]!;
    const slot = parseSlotFromNodeId(nodeId);

    const png = renderCheckoutVisualPng({
      ...tokenDefaults,
      ...variant.overrides,
      platform: slot.platform,
      theme: slot.theme,
      fontScale: slot.fontScale,
    });

    res.writeHead(200, {
      "Content-Type": "image/png",
      "Cache-Control": "no-store",
      "X-Figma-Demo-File": variant.fileKey,
      "X-Figma-Demo-Node": nodeId,
    });
    res.end(png);
    return true;
  }

  sendJson(res, 404, { err: `Demo Figma endpoint not found: ${pathname}` });
  return true;
}
