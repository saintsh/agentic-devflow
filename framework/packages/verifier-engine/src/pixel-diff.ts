import { existsSync, readFileSync } from "node:fs";
import { deflateSync, inflateSync } from "node:zlib";
import type { PlatformTarget } from "@client-agent-os/core-types";

const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

const CRC32_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n += 1) {
    let c = n;
    for (let k = 0; k < 8; k += 1) {
      c = (c & 1) !== 0 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[n] = c >>> 0;
  }
  return table;
})();

function crc32(buf: Uint8Array): number {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i += 1) {
    c = CRC32_TABLE[(c ^ buf[i]!) & 0xff]! ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

function makeChunk(type: string, data: Buffer): Buffer {
  const typeBytes = Buffer.from(type, "ascii");
  const lengthBuf = Buffer.alloc(4);
  lengthBuf.writeUInt32BE(data.length, 0);
  const crcInput = Buffer.concat([typeBytes, data]);
  const crcBuf = Buffer.alloc(4);
  crcBuf.writeUInt32BE(crc32(crcInput), 0);
  return Buffer.concat([lengthBuf, typeBytes, data, crcBuf]);
}

function paethPredictor(a: number, b: number, c: number): number {
  const p = a + b - c;
  const pa = Math.abs(p - a);
  const pb = Math.abs(p - b);
  const pc = Math.abs(p - c);
  if (pa <= pb && pa <= pc) return a;
  if (pb <= pc) return b;
  return c;
}

export interface DecodedPng {
  width: number;
  height: number;
  /** Tightly packed RGBA8888 pixels (length = width * height * 4) */
  data: Uint8Array;
}

export function encodePng(width: number, height: number, rgba: Uint8Array): Buffer {
  if (width <= 0 || height <= 0) {
    throw new Error(`Invalid PNG dimensions: ${width}x${height}`);
  }
  if (rgba.length !== width * height * 4) {
    throw new Error(
      `Expected ${width * height * 4} RGBA bytes, received ${rgba.length}`,
    );
  }

  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // color type RGBA
  ihdr[10] = 0; // compression
  ihdr[11] = 0; // filter
  ihdr[12] = 0; // interlace

  const stride = width * 4;
  const raw = Buffer.alloc(height * (stride + 1));
  for (let y = 0; y < height; y += 1) {
    const rowStart = y * (stride + 1);
    raw[rowStart] = 0; // Filter type 0: None
    raw.set(rgba.subarray(y * stride, (y + 1) * stride), rowStart + 1);
  }

  const compressed = deflateSync(raw, { level: 6 });
  return Buffer.concat([
    PNG_SIGNATURE,
    makeChunk("IHDR", ihdr),
    makeChunk("IDAT", compressed),
    makeChunk("IEND", Buffer.alloc(0)),
  ]);
}

export function decodePng(buffer: Buffer): DecodedPng {
  if (buffer.length < 8 || !buffer.subarray(0, 8).equals(PNG_SIGNATURE)) {
    throw new Error("Invalid PNG signature");
  }

  let offset = 8;
  let width = 0;
  let height = 0;
  let bitDepth = 0;
  let colorType = 0;
  let interlace = 0;
  let palette: Uint8Array | null = null;
  let trns: Uint8Array | null = null;
  const idatChunks: Buffer[] = [];

  while (offset + 8 <= buffer.length) {
    const length = buffer.readUInt32BE(offset);
    const type = buffer.subarray(offset + 4, offset + 8).toString("ascii");
    const dataStart = offset + 8;
    const dataEnd = dataStart + length;
    if (dataEnd + 4 > buffer.length) {
      throw new Error(`Truncated PNG chunk: ${type}`);
    }
    const chunkData = buffer.subarray(dataStart, dataEnd);

    if (type === "IHDR") {
      width = chunkData.readUInt32BE(0);
      height = chunkData.readUInt32BE(4);
      bitDepth = chunkData[8] ?? 0;
      colorType = chunkData[9] ?? 0;
      interlace = chunkData[12] ?? 0;
    } else if (type === "PLTE") {
      palette = new Uint8Array(chunkData);
    } else if (type === "tRNS") {
      trns = new Uint8Array(chunkData);
    } else if (type === "IDAT") {
      idatChunks.push(chunkData);
    } else if (type === "IEND") {
      break;
    }
    offset = dataEnd + 4;
  }

  if (!width || !height) {
    throw new Error("PNG missing IHDR dimensions");
  }
  if (bitDepth !== 8) {
    throw new Error(`Unsupported PNG bit depth: ${bitDepth} (only 8-bit is supported)`);
  }
  if (interlace !== 0) {
    throw new Error("Interlaced PNG is not supported");
  }

  const channelsMap: Record<number, number> = { 0: 1, 2: 3, 3: 1, 4: 2, 6: 4 };
  const bpp = channelsMap[colorType];
  if (!bpp) {
    throw new Error(`Unsupported PNG color type: ${colorType}`);
  }

  const inflated = inflateSync(Buffer.concat(idatChunks));
  const scanlineBytes = width * bpp;
  const expectedLen = height * (scanlineBytes + 1);
  if (inflated.length < expectedLen) {
    throw new Error(`PNG IDAT too short: got ${inflated.length}, expected ${expectedLen}`);
  }

  const unfiltered = new Uint8Array(height * scanlineBytes);
  for (let y = 0; y < height; y += 1) {
    const srcRow = y * (scanlineBytes + 1);
    const dstRow = y * scanlineBytes;
    const filter = inflated[srcRow]!;

    for (let x = 0; x < scanlineBytes; x += 1) {
      const rawByte = inflated[srcRow + 1 + x]!;
      const left = x >= bpp ? unfiltered[dstRow + x - bpp]! : 0;
      const up = y > 0 ? unfiltered[dstRow - scanlineBytes + x]! : 0;
      const upLeft =
        y > 0 && x >= bpp ? unfiltered[dstRow - scanlineBytes + x - bpp]! : 0;

      let recon: number;
      switch (filter) {
        case 0:
          recon = rawByte;
          break;
        case 1:
          recon = (rawByte + left) & 0xff;
          break;
        case 2:
          recon = (rawByte + up) & 0xff;
          break;
        case 3:
          recon = (rawByte + ((left + up) >> 1)) & 0xff;
          break;
        case 4:
          recon = (rawByte + paethPredictor(left, up, upLeft)) & 0xff;
          break;
        default:
          throw new Error(`Unknown PNG scanline filter: ${filter}`);
      }
      unfiltered[dstRow + x] = recon;
    }
  }

  const rgba = new Uint8Array(width * height * 4);
  for (let i = 0; i < width * height; i += 1) {
    const out = i * 4;
    if (colorType === 6) {
      const src = i * 4;
      rgba[out] = unfiltered[src]!;
      rgba[out + 1] = unfiltered[src + 1]!;
      rgba[out + 2] = unfiltered[src + 2]!;
      rgba[out + 3] = unfiltered[src + 3]!;
    } else if (colorType === 2) {
      const src = i * 3;
      rgba[out] = unfiltered[src]!;
      rgba[out + 1] = unfiltered[src + 1]!;
      rgba[out + 2] = unfiltered[src + 2]!;
      rgba[out + 3] = 255;
    } else if (colorType === 0) {
      const gray = unfiltered[i]!;
      rgba[out] = gray;
      rgba[out + 1] = gray;
      rgba[out + 2] = gray;
      rgba[out + 3] = 255;
    } else if (colorType === 4) {
      const src = i * 2;
      const gray = unfiltered[src]!;
      rgba[out] = gray;
      rgba[out + 1] = gray;
      rgba[out + 2] = gray;
      rgba[out + 3] = unfiltered[src + 1]!;
    } else if (colorType === 3) {
      const idx = unfiltered[i]!;
      if (!palette || idx * 3 + 2 >= palette.length) {
        throw new Error("Invalid indexed PNG palette entry");
      }
      rgba[out] = palette[idx * 3]!;
      rgba[out + 1] = palette[idx * 3 + 1]!;
      rgba[out + 2] = palette[idx * 3 + 2]!;
      rgba[out + 3] = trns && idx < trns.length ? trns[idx]! : 255;
    }
  }

  return { width, height, data: rgba };
}

export interface PixelDiffOptions {
  /** Maximum per-channel RGB/A delta tolerated before counting a pixel as different (0-255, default 10). */
  channelThreshold?: number;
  /** Maximum allowed diff pixel percentage before marking visual comparison failed (default 1.5%). */
  maxDiffRatioPct?: number;
}

export interface PixelDiffMetrics {
  matched: boolean;
  width: number;
  height: number;
  dimensionMismatch: boolean;
  totalPixels: number;
  diffPixels: number;
  diffRatioPct: number;
  similarityScore: number;
  threshold: number;
  maxDiffRatioPct: number;
}

export interface PixelDiffResult extends PixelDiffMetrics {
  diffPngBuffer: Buffer;
}

export function comparePngBuffers(
  referencePng: Buffer,
  actualPng: Buffer,
  options: PixelDiffOptions = {},
): PixelDiffResult {
  const threshold = options.channelThreshold ?? 10;
  const maxDiffRatioPct = options.maxDiffRatioPct ?? 1.5;

  const ref = decodePng(referencePng);
  const act = decodePng(actualPng);

  const width = Math.max(ref.width, act.width);
  const height = Math.max(ref.height, act.height);
  const dimensionMismatch = ref.width !== act.width || ref.height !== act.height;
  const totalPixels = width * height;
  const diffRgba = new Uint8Array(totalPixels * 4);

  let diffPixels = 0;

  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const outIdx = (y * width + x) * 4;
      const inRef = x < ref.width && y < ref.height;
      const inAct = x < act.width && y < act.height;

      if (!inRef || !inAct) {
        diffPixels += 1;
        diffRgba[outIdx] = 239;
        diffRgba[outIdx + 1] = 68;
        diffRgba[outIdx + 2] = 68;
        diffRgba[outIdx + 3] = 255;
        continue;
      }

      const refIdx = (y * ref.width + x) * 4;
      const actIdx = (y * act.width + x) * 4;

      const r1 = ref.data[refIdx]!;
      const g1 = ref.data[refIdx + 1]!;
      const b1 = ref.data[refIdx + 2]!;
      const a1 = ref.data[refIdx + 3]!;

      const r2 = act.data[actIdx]!;
      const g2 = act.data[actIdx + 1]!;
      const b2 = act.data[actIdx + 2]!;
      const a2 = act.data[actIdx + 3]!;

      const maxDelta = Math.max(
        Math.abs(r1 - r2),
        Math.abs(g1 - g2),
        Math.abs(b1 - b2),
        Math.abs(a1 - a2),
      );

      if (maxDelta > threshold) {
        diffPixels += 1;
        const heat = Math.min(1, Math.max(0.45, maxDelta / 96));
        diffRgba[outIdx] = Math.round(255 * heat + 244 * (1 - heat));
        diffRgba[outIdx + 1] = Math.round(29 * heat + 114 * (1 - heat));
        diffRgba[outIdx + 2] = Math.round(72 * heat + 182 * (1 - heat));
        diffRgba[outIdx + 3] = 255;
      } else {
        const lum = Math.round(0.299 * r1 + 0.587 * g1 + 0.114 * b1);
        const faded = Math.round(lum * 0.42 + 248 * 0.58);
        diffRgba[outIdx] = faded;
        diffRgba[outIdx + 1] = faded;
        diffRgba[outIdx + 2] = Math.min(255, faded + 3);
        diffRgba[outIdx + 3] = 255;
      }
    }
  }

  const diffRatioPct = Number(((diffPixels / totalPixels) * 100).toFixed(3));
  const similarityScore = Number(Math.max(0, 1 - diffPixels / totalPixels).toFixed(4));
  const matched = !dimensionMismatch && diffRatioPct <= maxDiffRatioPct;

  return {
    matched,
    width,
    height,
    dimensionMismatch,
    totalPixels,
    diffPixels,
    diffRatioPct,
    similarityScore,
    threshold,
    maxDiffRatioPct,
    diffPngBuffer: encodePng(width, height, diffRgba),
  };
}

// --- Deterministic Checkout Visual Renderer (bit-identical with Kotlin JVM Tier-0 renderer) ---

export interface CheckoutSurfaceRenderSpec {
  platform: PlatformTarget;
  theme: "light" | "dark";
  fontScale: number;
  width?: number;
  height?: number;
  cardRadius?: number;
  cardPadding?: number;
  maxLines?: number;
  ellipsis?: boolean;
  cardColorHex?: string;
  buttonColorHex?: string;
  surfaceColorHex?: string;
  textPrimaryHex?: string;
  textSecondaryHex?: string;
  totalLabel?: string;
}

const FONT_5X7: Record<string, string[]> = {
  A: ["01110", "10001", "10001", "11111", "10001", "10001", "10001"],
  B: ["11110", "10001", "10001", "11110", "10001", "10001", "11110"],
  C: ["01111", "10000", "10000", "10000", "10000", "10000", "01111"],
  D: ["11110", "10001", "10001", "10001", "10001", "10001", "11110"],
  E: ["11111", "10000", "10000", "11110", "10000", "10000", "11111"],
  F: ["11111", "10000", "10000", "11110", "10000", "10000", "10000"],
  G: ["01111", "10000", "10000", "10111", "10001", "10001", "01111"],
  H: ["10001", "10001", "10001", "11111", "10001", "10001", "10001"],
  I: ["01110", "00100", "00100", "00100", "00100", "00100", "01110"],
  K: ["10001", "10010", "10100", "11000", "10100", "10010", "10001"],
  L: ["10000", "10000", "10000", "10000", "10000", "10000", "11111"],
  M: ["10001", "11011", "10101", "10101", "10001", "10001", "10001"],
  N: ["10001", "11001", "10101", "10011", "10001", "10001", "10001"],
  O: ["01110", "10001", "10001", "10001", "10001", "10001", "01110"],
  P: ["11110", "10001", "10001", "11110", "10000", "10000", "10000"],
  R: ["11110", "10001", "10001", "11110", "10100", "10010", "10001"],
  S: ["01111", "10000", "10000", "01110", "00001", "00001", "11110"],
  T: ["11111", "00100", "00100", "00100", "00100", "00100", "00100"],
  U: ["10001", "10001", "10001", "10001", "10001", "10001", "01110"],
  V: ["10001", "10001", "10001", "10001", "10001", "01010", "00100"],
  W: ["10001", "10001", "10001", "10101", "10101", "11011", "10001"],
  X: ["10001", "10001", "01010", "00100", "01010", "10001", "10001"],
  Y: ["10001", "10001", "01010", "00100", "00100", "00100", "00100"],
  "0": ["01110", "10011", "10101", "10101", "11001", "10001", "01110"],
  "1": ["00100", "01100", "00100", "00100", "00100", "00100", "01110"],
  "2": ["01110", "10001", "00001", "00110", "01000", "10000", "11111"],
  "3": ["11110", "00001", "00001", "01110", "00001", "00001", "11110"],
  "4": ["00010", "00110", "01010", "10010", "11111", "00010", "00010"],
  "5": ["11111", "10000", "11110", "00001", "00001", "10001", "01110"],
  "6": ["01110", "10000", "11110", "10001", "10001", "10001", "01110"],
  "7": ["11111", "00001", "00010", "00100", "01000", "01000", "01000"],
  "8": ["01110", "10001", "10001", "01110", "10001", "10001", "01110"],
  "9": ["01110", "10001", "10001", "01111", "00001", "00001", "01110"],
  ".": ["00000", "00000", "00000", "00000", "00000", "01100", "01100"],
  ":": ["00000", "01100", "01100", "00000", "01100", "01100", "00000"],
  "-": ["00000", "00000", "00000", "11111", "00000", "00000", "00000"],
  " ": ["00000", "00000", "00000", "00000", "00000", "00000", "00000"],
};

function parseHexColor(hex: string): [number, number, number] {
  const clean = hex.replace(/^#/, "");
  const full = clean.length === 8 ? clean.slice(2) : clean;
  const value = Number.parseInt(full, 16);
  return [(value >> 16) & 0xff, (value >> 8) & 0xff, value & 0xff];
}

function insideRoundedRect(
  px: number,
  py: number,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number,
): boolean {
  if (px < x || px >= x + w || py < y || py >= y + h) return false;
  const radius = Math.max(0, Math.min(r, Math.floor(Math.min(w, h) / 2)));
  if (radius === 0) return true;
  const left = x + radius;
  const right = x + w - 1 - radius;
  const top = y + radius;
  const bottom = y + h - 1 - radius;
  const cx = px < left ? left : px > right ? right : px;
  const cy = py < top ? top : py > bottom ? bottom : py;
  const dx = px - cx;
  const dy = py - cy;
  return dx * dx + dy * dy <= radius * radius;
}

function fillRoundedRect(
  rgba: Uint8Array,
  width: number,
  height: number,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number,
  rgb: [number, number, number],
  borderRgb?: [number, number, number],
): void {
  const x0 = Math.max(0, Math.floor(x));
  const y0 = Math.max(0, Math.floor(y));
  const x1 = Math.min(width, Math.ceil(x + w));
  const y1 = Math.min(height, Math.ceil(y + h));
  for (let py = y0; py < y1; py += 1) {
    for (let px = x0; px < x1; px += 1) {
      if (!insideRoundedRect(px, py, x, y, w, h, r)) continue;
      const isBorder =
        borderRgb !== undefined &&
        !insideRoundedRect(px, py, x + 1, y + 1, w - 2, h - 2, Math.max(0, r - 1));
      const color = isBorder ? borderRgb! : rgb;
      const idx = (py * width + px) * 4;
      rgba[idx] = color[0];
      rgba[idx + 1] = color[1];
      rgba[idx + 2] = color[2];
      rgba[idx + 3] = 255;
    }
  }
}

function drawBitmapText(
  rgba: Uint8Array,
  width: number,
  height: number,
  text: string,
  startX: number,
  startY: number,
  scale: number,
  rgb: [number, number, number],
  clipMaxX?: number,
): void {
  const upper = text.toUpperCase();
  const maxX = clipMaxX ?? width;
  let cursorX = startX;
  for (const ch of upper) {
    const glyph = FONT_5X7[ch] ?? FONT_5X7[" "]!;
    for (let gy = 0; gy < 7; gy += 1) {
      const row = glyph[gy]!;
      for (let gx = 0; gx < 5; gx += 1) {
        if (row[gx] !== "1") continue;
        for (let sy = 0; sy < scale; sy += 1) {
          for (let sx = 0; sx < scale; sx += 1) {
            const px = cursorX + gx * scale + sx;
            const py = startY + gy * scale + sy;
            if (px < 0 || py < 0 || px >= width || py >= height || px >= maxX) continue;
            const idx = (py * width + px) * 4;
            rgba[idx] = rgb[0];
            rgba[idx + 1] = rgb[1];
            rgba[idx + 2] = rgb[2];
            rgba[idx + 3] = 255;
          }
        }
      }
    }
    cursorX += 6 * scale;
  }
}

export function loadCheckoutTokenRenderDefaults(
  designTokensPath?: string,
): Partial<CheckoutSurfaceRenderSpec> {
  if (!designTokensPath || !existsSync(designTokensPath)) return {};
  try {
    const parsed = JSON.parse(readFileSync(designTokensPath, "utf-8")) as {
      colors?: Record<string, string>;
      spacing?: Record<string, number>;
      radius?: Record<string, number>;
    };
    return {
      cardRadius: parsed.radius?.md ?? 12,
      cardPadding: parsed.spacing?.lg ?? 16,
      surfaceColorHex: parsed.colors?.surfacePrimary ?? "#FFFFFF",
      cardColorHex: parsed.colors?.surfaceCard ?? "#F7F8FA",
      textPrimaryHex: parsed.colors?.textPrimary ?? "#111827",
      textSecondaryHex: parsed.colors?.textSecondary ?? "#6B7280",
      buttonColorHex: parsed.colors?.brandPrimary ?? "#2563EB",
    };
  } catch {
    return {};
  }
}

/**
 * Deterministic 390x220 PNG rasterizer for the KMP Checkout Summary screen.
 * Mirrors `CheckoutVisualSnapshotTest.kt` pixel-for-pixel so local token reference PNGs
 * and JVM KMP test PNGs produce 0.00% diff when DesignTokens & truncation contracts hold,
 * and immediate pixel-diff heatmaps when corner radius, padding, color, or overflow regress.
 */
export function renderCheckoutVisualPng(spec: CheckoutSurfaceRenderSpec): Buffer {
  const width = spec.width ?? 390;
  const height = spec.height ?? 220;
  const dark = spec.theme === "dark";
  const padding = spec.cardPadding ?? 16;
  const cardRadius = spec.cardRadius ?? 12;
  const maxLines = spec.maxLines ?? 2;
  const ellipsis = spec.ellipsis ?? true;
  const largeFont = spec.fontScale >= 1.2;

  const bgRgb = parseHexColor(dark ? "#0F172A" : spec.surfaceColorHex ?? "#FFFFFF");
  const cardRgb = parseHexColor(dark ? "#1E293B" : spec.cardColorHex ?? "#F7F8FA");
  const cardBorderRgb = parseHexColor(dark ? "#334155" : "#E2E8F0");
  const textPrimaryRgb = parseHexColor(dark ? "#F8FAFC" : spec.textPrimaryHex ?? "#111827");
  const textSecondaryRgb = parseHexColor(dark ? "#94A3B8" : spec.textSecondaryHex ?? "#6B7280");
  const buttonRgb = parseHexColor(spec.buttonColorHex ?? "#2563EB");
  const platformAccentRgb = parseHexColor(
    spec.platform === "harmonyos"
      ? "#0D9488"
      : spec.platform === "ios"
        ? "#4F46E5"
        : "#059669",
  );
  const couponBgRgb = parseHexColor(dark ? "#064E3B" : "#ECFDF5");
  const couponInkRgb = parseHexColor(dark ? "#6EE7B7" : "#065F46");
  const whiteRgb: [number, number, number] = [255, 255, 255];

  const rgba = new Uint8Array(width * height * 4);
  for (let i = 0; i < width * height; i += 1) {
    rgba[i * 4] = bgRgb[0];
    rgba[i * 4 + 1] = bgRgb[1];
    rgba[i * 4 + 2] = bgRgb[2];
    rgba[i * 4 + 3] = 255;
  }

  // Top platform status strip
  fillRoundedRect(rgba, width, height, 16, 10, 74, 14, 7, platformAccentRgb);
  const platformTag =
    spec.platform === "harmonyos" ? "OHOS" : spec.platform === "ios" ? "IOS" : "ANDROID";
  drawBitmapText(rgba, width, height, platformTag, 24, 14, 1, whiteRgb);
  const modeTag = `${dark ? "DARK" : "LIGHT"} ${largeFont ? "1.3X" : "1.0X"}`;
  drawBitmapText(rgba, width, height, modeTag, width - 88, 14, 1, textSecondaryRgb);

  // Main Summary Card
  const cardX = padding;
  const cardY = 32;
  const cardW = width - padding * 2;
  const cardH = 110;
  fillRoundedRect(rgba, width, height, cardX, cardY, cardW, cardH, cardRadius, cardRgb, cardBorderRgb);

  // Product thumbnail
  fillRoundedRect(
    rgba,
    width,
    height,
    cardX + 14,
    cardY + 16,
    48,
    48,
    Math.min(cardRadius, 10),
    platformAccentRgb,
  );
  drawBitmapText(rgba, width, height, "KMP", cardX + 21, cardY + 33, 2, whiteRgb);

  // Title lines (respecting maxLines, ellipsis, and fontScale)
  const textX = cardX + 74;
  const clipX = ellipsis ? cardX + cardW - 14 : width;
  const titleScale = largeFont ? 2 : 1;
  drawBitmapText(
    rgba,
    width,
    height,
    ellipsis ? "CHECKOUT SUMMARY..." : "CHECKOUT SUMMARY OVERFLOWING LONG TITLE",
    textX,
    cardY + 18,
    titleScale,
    textPrimaryRgb,
    clipX,
  );
  if (maxLines >= 2) {
    drawBitmapText(
      rgba,
      width,
      height,
      spec.totalLabel ?? "TOTAL: 238.00",
      textX,
      cardY + (largeFont ? 40 : 34),
      largeFont ? 2 : 1,
      textSecondaryRgb,
      clipX,
    );
  }

  // Coupon discount badge
  fillRoundedRect(rgba, width, height, textX, cardY + 72, 138, 22, 6, couponBgRgb);
  drawBitmapText(rgba, width, height, "COUPON -20.00", textX + 10, cardY + 79, 1, couponInkRgb);

  // Primary CTA Submit Button
  const btnY = 154;
  const btnH = 44;
  fillRoundedRect(rgba, width, height, cardX, btnY, cardW, btnH, cardRadius, buttonRgb);
  const btnTextScale = largeFont ? 2 : 1;
  const btnLabel = "SUBMIT ORDER";
  const labelWidth = btnLabel.length * 6 * btnTextScale;
  drawBitmapText(
    rgba,
    width,
    height,
    btnLabel,
    Math.max(cardX + 8, Math.floor((width - labelWidth) / 2)),
    btnY + Math.floor((btnH - 7 * btnTextScale) / 2),
    btnTextScale,
    whiteRgb,
    cardX + cardW - 8,
  );

  // Platform bottom navigation indicator
  const navW = spec.platform === "harmonyos" ? 132 : spec.platform === "ios" ? 116 : 92;
  const navH = spec.platform === "harmonyos" ? 5 : 4;
  fillRoundedRect(
    rgba,
    width,
    height,
    Math.floor((width - navW) / 2),
    height - 9,
    navW,
    navH,
    2,
    cardBorderRgb,
  );

  return encodePng(width, height, rgba);
}
