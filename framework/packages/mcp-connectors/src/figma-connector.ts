import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";

export type FigmaFetchSource =
  | "live-figma-api"
  | "demo-figma-api"
  | "local-token-fallback";

export type FigmaImageSource =
  | "live-figma-api"
  | "demo-figma-api"
  | "local-token-render";

export interface FigmaFrameSpec {
  source: FigmaFetchSource;
  apiBaseUrl?: string;
  fileKey: string;
  nodeId: string;
  frameName: string;
  widthPx: number;
  heightPx: number;
  tokens: Record<string, unknown>;
  designNotes: string[];
}

export interface FigmaRenderedImage {
  source: FigmaImageSource;
  apiBaseUrl?: string;
  fileKey: string;
  nodeId: string;
  imageUrl?: string;
  outputPath?: string;
  pngBuffer: Buffer;
  byteLength: number;
  note: string;
}

function resolveApiBaseUrl(explicit?: string): { baseUrl: string; isLiveCloud: boolean } {
  const raw = (explicit ?? process.env.FIGMA_API_BASE_URL ?? "https://api.figma.com").replace(/\/$/, "");
  const isLiveCloud = /^https:\/\/api\.figma\.com$/i.test(raw);
  return { baseUrl: raw, isLiveCloud };
}

export async function fetchFigmaFrameSpec(options: {
  fileKey: string;
  nodeId: string;
  localTokensPath?: string;
  figmaAccessToken?: string;
  apiBaseUrl?: string;
}): Promise<FigmaFrameSpec> {
  const token = options.figmaAccessToken ?? process.env.FIGMA_ACCESS_TOKEN;
  const { baseUrl, isLiveCloud } = resolveApiBaseUrl(options.apiBaseUrl);

  if (token) {
    try {
      const url = `${baseUrl}/v1/files/${encodeURIComponent(options.fileKey)}/nodes?ids=${encodeURIComponent(options.nodeId)}`;
      const res = await fetch(url, {
        headers: { "X-Figma-Token": token },
      });
      if (res.ok) {
        const data = (await res.json()) as {
          nodes?: Record<
            string,
            {
              document?: {
                name?: string;
                absoluteBoundingBox?: { width?: number; height?: number };
              };
            }
          >;
        };
        const node = data.nodes?.[options.nodeId]?.document;
        return {
          source: isLiveCloud ? "live-figma-api" : "demo-figma-api",
          apiBaseUrl: baseUrl,
          fileKey: options.fileKey,
          nodeId: options.nodeId,
          frameName: node?.name ?? `Node ${options.nodeId}`,
          widthPx: Math.round(node?.absoluteBoundingBox?.width ?? 390),
          heightPx: Math.round(node?.absoluteBoundingBox?.height ?? 844),
          tokens: loadLocalTokens(options.localTokensPath),
          designNotes: [
            isLiveCloud
              ? "Fetched live from Figma Cloud REST API v1"
              : `Fetched via HTTP from local Demo Figma REST API v1 (${baseUrl})`,
          ],
        };
      }
    } catch {
      // Fall through cleanly to local design-tokens.json fallback
    }
  }

  return {
    source: "local-token-fallback",
    fileKey: options.fileKey,
    nodeId: options.nodeId,
    frameName: "CheckoutSummaryFrame (Local Token Spec)",
    widthPx: 390,
    heightPx: 844,
    tokens: loadLocalTokens(options.localTokensPath),
    designNotes: [
      "Card cornerRadius = DesignTokens.Radius.md (12dp)",
      "Card padding = DesignTokens.Spacing.lg (16dp)",
      "Item title maxLines = 2 with TextOverflow.Ellipsis",
      "Support light/dark theme and 1.3x system font scale across Android / iOS",
    ],
  };
}

/**
 * Fetches a real rendered PNG from Figma Images REST API v1 (`GET /v1/images/:fileKey`)
 * when `FIGMA_ACCESS_TOKEN` is configured (works identically against both `https://api.figma.com`
 * and local Demo Figma REST API via `FIGMA_API_BASE_URL`). Falls back cleanly to a deterministic
 * token PNG renderer when offline or unconfigured.
 */
export async function fetchFigmaNodePng(options: {
  fileKey: string;
  nodeId: string;
  scale?: number;
  outputPath?: string;
  figmaAccessToken?: string;
  apiBaseUrl?: string;
  fallbackRenderer: () => Buffer;
}): Promise<FigmaRenderedImage> {
  const token = options.figmaAccessToken ?? process.env.FIGMA_ACCESS_TOKEN;
  const { baseUrl, isLiveCloud } = resolveApiBaseUrl(options.apiBaseUrl);
  const scale = options.scale ?? 2;

  if (token && options.fileKey && options.nodeId) {
    try {
      const apiUrl = `${baseUrl}/v1/images/${encodeURIComponent(options.fileKey)}?ids=${encodeURIComponent(options.nodeId)}&format=png&scale=${scale}`;
      const res = await fetch(apiUrl, {
        headers: { "X-Figma-Token": token },
      });
      if (res.ok) {
        const data = (await res.json()) as {
          err?: string | null;
          images?: Record<string, string | null>;
        };
        const imageUrl = data.images?.[options.nodeId];
        if (!data.err && imageUrl) {
          const imgRes = await fetch(imageUrl);
          if (imgRes.ok) {
            const pngBuffer = Buffer.from(await imgRes.arrayBuffer());
            if (pngBuffer.length > 8) {
              if (options.outputPath) {
                mkdirSync(dirname(resolve(options.outputPath)), { recursive: true });
                writeFileSync(resolve(options.outputPath), pngBuffer);
              }
              return {
                source: isLiveCloud ? "live-figma-api" : "demo-figma-api",
                apiBaseUrl: baseUrl,
                fileKey: options.fileKey,
                nodeId: options.nodeId,
                imageUrl,
                outputPath: options.outputPath ? resolve(options.outputPath) : undefined,
                pngBuffer,
                byteLength: pngBuffer.length,
                note: isLiveCloud
                  ? `Downloaded live Figma Cloud PNG (${pngBuffer.length} bytes) at ${scale}x scale.`
                  : `Downloaded Demo Figma REST API PNG (${pngBuffer.length} bytes) from ${baseUrl}.`,
              };
            }
          }
        }
      }
    } catch {
      // Fall through cleanly to local deterministic token renderer
    }
  }

  const pngBuffer = options.fallbackRenderer();
  if (options.outputPath) {
    mkdirSync(dirname(resolve(options.outputPath)), { recursive: true });
    writeFileSync(resolve(options.outputPath), pngBuffer);
  }
  return {
    source: "local-token-render",
    fileKey: options.fileKey,
    nodeId: options.nodeId,
    outputPath: options.outputPath ? resolve(options.outputPath) : undefined,
    pngBuffer,
    byteLength: pngBuffer.length,
    note: token
      ? "Figma API unreachable; rendered deterministic reference PNG from local design-tokens.json."
      : "FIGMA_ACCESS_TOKEN not set; rendered deterministic reference PNG from local design-tokens.json.",
  };
}

function loadLocalTokens(localTokensPath?: string): Record<string, unknown> {
  if (!localTokensPath) return {};
  const abs = resolve(localTokensPath);
  if (!existsSync(abs)) return {};
  try {
    return JSON.parse(readFileSync(abs, "utf-8")) as Record<string, unknown>;
  } catch {
    return {};
  }
}
