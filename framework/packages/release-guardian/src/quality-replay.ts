import {
  QualityArchiveSchema,
  QualityReviewsSchema,
  diagnosticSignals,
  qualityMetrics,
  type QualityPoint,
  type QualityPlatform,
  type QualityMetric,
  type QualityWindow,
  type QualityReport,
  type QualityReview,
  type QualityScores,
} from "@client-agent-os/core-types";

// Frozen pilot thresholds, in ms, percentage points or MB. They have no canary authority.
export const QUALITY_POLICY = {
  days: 7,
  minimumHistory: 5,
  minSamples: 100,
  lagHours: 24,
  relative: 0.15,
  mad: 3,
  floor: {
    coldStart: 100,
    exploreFcp: 100,
    exploreFailure: 1,
    roomEntry: 100,
    firstToken: 200,
    slowToken: 5,
    memory: 32,
    longTask: 50,
  },
} as const;
const dayMs = 86400000;
const midnight = (day: string) => Date.parse(day + "T00:00:00+08:00");
const offset = (day: string, n: number) => new Date(Date.parse(day) + n * dayMs).toISOString().slice(0, 10);
const identity = (r: Pick<QualityReview, "platform" | "metric" | "day">) => [r.platform, r.metric, r.day].join("/");
const value = (p: QualityPoint) => (p.bad === null ? p.value! : (100 * p.bad) / p.n);

function median(values: number[]) {
  const a = [...values].sort((a, b) => a - b);
  const i = Math.floor(a.length / 2);
  return a.length % 2 ? a[i]! : (a[i - 1]! + a[i]!) / 2;
}
function peak(rows: QualityPoint[]) {
  const worst = Math.max(...rows.map(value));
  const leaders = rows.filter((p) => value(p) === worst);
  return { worst, leader: leaders.length === 1 ? leaders[0] : undefined };
}

function detect(
  day: string,
  platform: QualityPlatform,
  metric: QualityMetric,
  points: QualityPoint[],
  history: number[],
  settled: boolean
): QualityWindow {
  const rows = points.filter((p) => p.n >= QUALITY_POLICY.minSamples);
  const window: QualityWindow = {
    day,
    platform,
    metric,
    state: "missing",
    candidates: rows.length,
    baseline: null,
    limit: null,
    peak: null,
    build: null,
    samples: null,
    storeConfirmed: false,
    context: {},
    reference: null,
    reviewed: null,
  };
  if (!settled) return { ...window, state: "late" };
  if (!rows.length) return { ...window, state: points.length ? "sparse" : "missing" };
  if (history.length < QUALITY_POLICY.minimumHistory) return { ...window, state: "learning" };
  const baseline = median(history);
  const spread = median(history.map((x) => Math.abs(x - baseline)));
  const limit =
    baseline + Math.max(QUALITY_POLICY.floor[metric], baseline * QUALITY_POLICY.relative, QUALITY_POLICY.mad * spread);
  const { worst, leader } = peak(rows);
  const alert = worst > limit;
  return {
    ...window,
    baseline,
    limit,
    peak: worst,
    state: alert ? "alert" : "normal",
    build: alert && leader ? leader.build : null,
    samples: alert && leader ? leader.n : null,
  };
}

// A held-out, next-day observation measures persistence / forecasting, not incident truth.
// In particular neither the predicted build nor the detector's noise threshold defines this label.
function nextDay(w: QualityWindow, rows: QualityPoint[]): QualityWindow["reference"] {
  if (w.baseline === null || !rows.length) return null;
  const { worst, leader } = peak(rows);
  const incident = worst > w.baseline + Math.max(QUALITY_POLICY.floor[w.metric], w.baseline * QUALITY_POLICY.relative);
  return {
    day: offset(w.day, 1),
    platform: w.platform,
    metric: w.metric,
    incident,
    peak: worst,
    candidates: rows.length,
    affectedBuild: incident && leader ? leader.build : null,
  };
}

export function scoreQuality(windows: QualityWindow[], source: "reference" | "reviewed"): QualityScores {
  let tp = 0,
    fp = 0,
    tn = 0,
    fn = 0,
    attributed = 0,
    correct = 0;
  for (const w of windows) {
    const truth = w[source];
    if (!truth || (w.state !== "alert" && w.state !== "normal")) continue;
    if (w.state === "alert") {
      if (!truth.incident) {
        fp++;
        continue;
      }
      tp++;
      if (truth.affectedBuild !== null) {
        attributed++;
        if (w.build === truth.affectedBuild) correct++;
      }
    } else if (truth.incident) fn++;
    else tn++;
  }
  return {
    tp,
    fp,
    tn,
    fn,
    falsePositiveRate: fp + tn ? fp / (fp + tn) : null,
    falseNegativeRate: tp + fn ? fn / (tp + fn) : null,
    attributed,
    correct,
    accuracy: attributed ? correct / attributed : null,
  };
}

export function replayQuality(input: unknown, reviews: unknown = []): QualityReport {
  const a = QualityArchiveSchema.parse(input);
  const { minSamples, lagHours, days } = QUALITY_POLICY;
  const asOf = Date.parse(a.asOf);
  const settled = (day: string) => midnight(day) + dayMs + lagHours * 3600000 <= asOf;
  const byDay = new Map<string, QualityPoint[]>();
  const builds = new Set<string>();
  const store = new Map(a.store.map((s) => [s.platform + s.build, Date.parse(s.confirmedAt)]));
  const confirmed = new Set<string>();
  let sparse = 0;
  for (const p of a.points) {
    const id = identity(p);
    if (!byDay.has(id)) byDay.set(id, []);
    byDay.get(id)!.push(p);
    if (p.n < minSamples) sparse++;
    builds.add(p.platform + p.build);
    if ((store.get(p.platform + p.build) ?? Infinity) <= midnight(p.day)) confirmed.add(p.platform + p.build);
  }
  const signals = Object.fromEntries(
    diagnosticSignals.map((k) => [k, { rows: 0, events: 0 }])
  ) as QualityReport["coverage"]["signals"];
  const context = new Map<string, QualityWindow["context"]>();
  for (const d of a.diagnostics) {
    const id = d.platform + d.build + d.day;
    if (!context.has(id)) context.set(id, {});
    context.get(id)![d.signal] = d.events;
    signals[d.signal].events += d.events;
    signals[d.signal].rows++;
  }
  const windows: QualityWindow[] = [];
  for (const platform of ["android", "ios"] as const)
    for (const metric of qualityMetrics) {
      const history: (number | null)[] = [];
      for (let day = a.start; day <= a.end; day = offset(day, 1)) {
        const points = byDay.get(identity({ platform, metric, day })) ?? [];
        const w = detect(
          day,
          platform,
          metric,
          points,
          history.filter((x): x is number => x !== null),
          settled(day)
        );
        if (w.build) {
          w.storeConfirmed = (store.get(platform + w.build) ?? Infinity) <= midnight(day);
          w.context = context.get(platform + w.build + day) ?? {};
        }
        windows.push(w);
        // Give every day equal weight. Missing days expire instead of extending the lookback.
        const values = points.filter((p) => p.n >= minSamples).map(value);
        history.push(values.length ? median(values) : null);
        if (history.length > days) history.shift();
      }
    }

  // Seal every decision before attaching either source of evaluation labels.
  const labels = new Map<string, QualityReview>();
  for (const label of QualityReviewsSchema.parse(reviews)) {
    const id = identity(label);
    if (labels.has(id) || label.day < a.start || label.day > a.end) throw Error("Duplicate or out-of-range review");
    labels.set(id, label);
  }
  for (const w of windows) {
    w.reviewed = labels.get(identity(w)) ?? null;
    const day = offset(w.day, 1);
    if (settled(day)) {
      const rows = byDay.get(identity({ ...w, day })) ?? [];
      w.reference = nextDay(
        w,
        rows.filter((p) => p.n >= minSamples)
      );
    }
  }
  return {
    schema: "quality-replay-v1",
    readOnly: true,
    environment: a.environment,
    timezone: a.timezone,
    start: a.start,
    end: a.end,
    asOf: a.asOf,
    minSamples,
    lagHours,
    coverage: {
      points: a.points.length,
      builds: builds.size,
      sparse,
      excluded: a.excluded,
      signals,
      network: a.network,
      confirmedBuilds: confirmed.size,
      futureReceipts: a.store.filter((r) => Date.parse(r.confirmedAt) > asOf).length,
    },
    multipleBuilds: scoreQuality(
      windows.filter((w) => w.candidates >= 2 && (w.reference?.candidates ?? 0) >= 2),
      "reference"
    ),
    proxy: scoreQuality(windows, "reference"),
    reviewed: scoreQuality(windows, "reviewed"),
    windows,
  };
}
