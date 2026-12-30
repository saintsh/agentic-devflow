import { existsSync, readFileSync } from "node:fs";
import type { VisualCritiqueResult } from "@client-agent-os/core-types";
import type { FileDiffChunk } from "./anti-hack.js";
import { comparePngBuffers, type PixelDiffMetrics } from "./pixel-diff.js";

export interface DesignTokenCatalog {
  colors: Record<string, string>;
  spacing: Record<string, number>;
  radius: Record<string, number>;
  typography: Record<string, { fontSizeSp: number; lineHeightSp: number }>;
}

export interface VisualAuditInput {
  diffChunks: FileDiffChunk[];
  designTokensPath?: string;
  designerNote?: string;
  semanticScore?: number;
  semanticFindings?: string[];
  /** Optional pre-computed pixel diff metrics from real PNG screenshot comparison */
  pixelDiff?: PixelDiffMetrics;
  /** Optional raw PNG buffers to compare automatically inside the dual-engine critic */
  screenshots?: {
    referencePng: Buffer;
    actualPng: Buffer;
    maxDiffRatioPct?: number;
  };
}

export function loadDesignTokenCatalog(
  filePath?: string,
): DesignTokenCatalog | null {
  if (!filePath || !existsSync(filePath)) return null;
  try {
    return JSON.parse(readFileSync(filePath, "utf-8")) as DesignTokenCatalog;
  } catch {
    return null;
  }
}

export function runDualEngineVisualCritique(
  input: VisualAuditInput,
): VisualCritiqueResult {
  const tokenViolations: string[] = [];
  const layoutFindings: string[] = [...(input.semanticFindings ?? [])];
  const catalog = loadDesignTokenCatalog(input.designTokensPath);

  const validTokenNames = new Set<string>();
  if (catalog) {
    for (const k of Object.keys(catalog.colors ?? {})) validTokenNames.add(k);
    for (const k of Object.keys(catalog.spacing ?? {})) validTokenNames.add(k);
    for (const k of Object.keys(catalog.radius ?? {})) validTokenNames.add(k);
    for (const k of Object.keys(catalog.typography ?? {})) {
      validTokenNames.add(k);
    }
  }

  for (const chunk of input.diffChunks) {
    for (const line of chunk.addedLines) {
      if (/Color\(\s*0x[0-9A-Fa-f]{6,8}\s*\)/.test(line)) {
        tokenViolations.push(`${chunk.file}: raw hex color (${line.trim()})`);
      }
      if (catalog) {
        const refMatches = line.matchAll(
          /DesignTokens\.(?:Colors|Spacing|Radius|Typography)\.(\w+)/g,
        );
        for (const m of refMatches) {
          const tokenKey = m[1];
          if (tokenKey && !validTokenNames.has(tokenKey)) {
            tokenViolations.push(
              `${chunk.file}: unknown DesignToken "${tokenKey}" not defined in catalog`,
            );
          }
        }
      }
    }
  }

  // Deterministic overflow guard check if designer explicitly flagged truncation/ellipsis
  if (
    input.designerNote &&
    /(省略|ellipsis|overflow|两行|maxLines)/i.test(input.designerNote)
  ) {
    const addedAll = input.diffChunks
      .flatMap((c) => c.addedLines)
      .join("\n");
    if (addedAll && !/TextOverflow\.Ellipsis|maxLines/.test(addedAll)) {
      layoutFindings.push(
        "Designer flagged text overflow/truncation, but patch does not explicitly set maxLines / TextOverflow.Ellipsis.",
      );
    }
  }

  const computedPixelDiff =
    input.pixelDiff ??
    (input.screenshots
      ? comparePngBuffers(input.screenshots.referencePng, input.screenshots.actualPng, {
          maxDiffRatioPct: input.screenshots.maxDiffRatioPct,
        })
      : undefined);

  if (computedPixelDiff && !computedPixelDiff.matched) {
    layoutFindings.push(
      `PNG pixel diff exceeded threshold (${computedPixelDiff.diffRatioPct}% > ${computedPixelDiff.maxDiffRatioPct}%, diffPixels=${computedPixelDiff.diffPixels}/${computedPixelDiff.totalPixels}).`,
    );
  }

  const baseScore = computedPixelDiff
    ? Math.min(input.semanticScore ?? 0.98, computedPixelDiff.similarityScore)
    : (input.semanticScore ?? 0.94);
  const penalty = tokenViolations.length * 0.25 + layoutFindings.length * 0.15;
  const score = Math.max(0, Math.min(1, Number((baseScore - penalty).toFixed(2))));
  const passed =
    tokenViolations.length === 0 &&
    (computedPixelDiff ? computedPixelDiff.matched : true) &&
    score >= 0.85;

  const pixelNote = computedPixelDiff
    ? `, pixelDiff=${computedPixelDiff.diffRatioPct}% (similarity=${(computedPixelDiff.similarityScore * 100).toFixed(1)}%)`
    : "";

  return {
    passed,
    score,
    tokenViolations,
    layoutFindings,
    diffSummary: passed
      ? `Dual-engine visual gate passed (score=${score}, 0 token violations${pixelNote}).`
      : `Visual gate rejected (score=${score}, tokenViolations=${tokenViolations.length}, layoutFindings=${layoutFindings.length}${pixelNote}).`,
  };
}
