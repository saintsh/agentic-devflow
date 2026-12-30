import { z } from "zod";

// Only aggregate production observations can cross the offline import boundary.
export const qualityMetrics = [
  "coldStart",
  "exploreFcp",
  "exploreFailure",
  "roomEntry",
  "firstToken",
  "slowToken",
  "memory",
  "longTask",
] as const;
export const diagnosticSignals = ["fatal", "anr"] as const;
export type QualityMetric = (typeof qualityMetrics)[number];
export type DiagnosticSignal = (typeof diagnosticSignals)[number];

const day = z.string().date();
const platform = z.enum(["android", "ios"]);
const build = z.string().regex(/^\d{1,4}\.\d{1,4}\.\d{1,4}\(\d{1,12}\)$/);
const count = z.number().int().min(0).max(1_000_000_000);
const key = { day, platform, metric: z.enum(qualityMetrics) };
const point = z
  .object({
    ...key,
    build,
    n: count.positive(),
    value: z.number().nonnegative().max(1_000_000).nullable(),
    bad: count.nullable(),
  })
  .strict()
  .refine(
    (p) =>
      p.metric === "exploreFailure" || p.metric === "slowToken"
        ? p.bad !== null && p.bad <= p.n && p.value === null
        : p.bad === null && p.value !== null,
    "Invalid aggregate or denominator"
  );
const diagnostic = z
  .object({ day, platform, build, signal: z.enum(diagnosticSignals), events: count.positive() })
  .strict();
const receipt = z.object({ platform, build, confirmedAt: z.string().datetime({ offset: true }) }).strict();

export const QualityArchiveSchema = z
  .object({
    schema: z.literal("reference-aggregate-v1"),
    environment: z.literal("prod"),
    timezone: z.literal("Asia/Shanghai"),
    start: day,
    end: day,
    asOf: z.string().datetime({ offset: true }),
    points: z.array(point).min(1).max(50000),
    diagnostics: z.array(diagnostic).max(50000),
    network: z
      .object({ start: day, end: day, failed: count, slow: count })
      .strict()
      .refine((x) => x.start <= x.end)
      .nullable(),
    store: z.array(receipt).max(2000),
    excluded: z.object({ nonStandardBuild: count, unavailable: count }).strict(),
  })
  .strict()
  .superRefine((a, ctx) => {
    const span = (Date.parse(a.end) - Date.parse(a.start)) / 86400000;
    if (span < 0 || span > 365 || Date.parse(a.asOf) < Date.parse(a.end + "T00:00:00+08:00"))
      ctx.addIssue({ code: "custom", message: "Invalid observation range" });
    const seen = new Set<string>();
    for (const p of [...a.points, ...a.diagnostics, ...a.store]) {
      const k = [p.platform, p.build, ...("day" in p ? [p.day, "metric" in p ? p.metric : p.signal] : [])].join("/");
      if (seen.has(k) || ("day" in p && (p.day < a.start || p.day > a.end))) {
        ctx.addIssue({ code: "custom", message: "Duplicate or out-of-window aggregate" });
        return;
      }
      seen.add(k);
    }
  });
export type QualityArchive = z.infer<typeof QualityArchiveSchema>;
export type QualityPoint = z.infer<typeof point>;
export type QualityPlatform = QualityPoint["platform"];

// Independent incident reviews are loaded only by the scorer, never by detection.
export const QualityReviewsSchema = z
  .array(
    z
      .object({ ...key, incident: z.boolean(), affectedBuild: build.nullable() })
      .strict()
      .refine((r) => r.incident || r.affectedBuild === null)
  )
  .max(6000);
export type QualityReview = z.infer<typeof QualityReviewsSchema>[number];
export interface QualityScores {
  tp: number;
  fp: number;
  tn: number;
  fn: number;
  falsePositiveRate: number | null;
  falseNegativeRate: number | null;
  attributed: number;
  correct: number;
  accuracy: number | null;
}
export interface QualityWindow {
  day: string;
  platform: QualityPlatform;
  metric: QualityMetric;
  state: "late" | "missing" | "sparse" | "learning" | "alert" | "normal";
  candidates: number;
  baseline: number | null;
  limit: number | null;
  peak: number | null;
  build: string | null;
  samples: number | null;
  storeConfirmed: boolean;
  context: Partial<Record<DiagnosticSignal, number>>;
  reference: (QualityReview & { peak: number; candidates: number }) | null;
  reviewed: QualityReview | null;
}
export interface QualityReport {
  schema: "quality-replay-v1";
  readOnly: true;
  environment: "prod";
  timezone: "Asia/Shanghai";
  start: string;
  end: string;
  asOf: string;
  minSamples: number;
  lagHours: number;
  coverage: {
    points: number;
    builds: number;
    sparse: number;
    excluded: QualityArchive["excluded"];
    network: QualityArchive["network"];
    signals: Record<DiagnosticSignal, { rows: number; events: number }>;
    confirmedBuilds: number;
    futureReceipts: number;
  };
  proxy: QualityScores;
  multipleBuilds: QualityScores;
  reviewed: QualityScores;
  windows: QualityWindow[];
}
