import { mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it, expect } from "vitest";
import { startControlPlane } from "@client-agent-os/control-plane";
import { replayQuality } from "@client-agent-os/release-guardian";
import type { QualityArchive, QualityPoint, QualityReview, QualityReport } from "@client-agent-os/core-types";

const date = (i: number) => "2026-01-" + String(i).padStart(2, "0");
const v1 = "1.2.0(18)",
  v2 = "1.2.0(19)";
function point(i: number, value = 1000, build = v1): QualityPoint {
  return { day: date(i), platform: "android", metric: "coldStart", build, n: 100, value, bad: null };
}
function archive(): QualityArchive {
  return {
    schema: "reference-aggregate-v1",
    environment: "prod",
    timezone: "Asia/Shanghai",
    start: date(1),
    end: date(10),
    asOf: "2026-01-12T00:00:00Z",
    excluded: { nonStandardBuild: 0, unavailable: 0 },
    network: null,
    diagnostics: [],
    store: [],
    points: [1000, 1000, 1000, 1000, 1000, 1400, 1300, 1000, 1000, 1600].map((v, i) =>
      point(i + 1, v, i === 6 ? v2 : v1)
    ),
  };
}
const android = (r: QualityReport, i: number) =>
  r.windows.find((w) => w.day === date(i) && w.platform === "android" && w.metric === "coldStart")!;
const review = (i: number, incident: boolean, affectedBuild: string | null = null): QualityReview => ({
  platform: "android",
  metric: "coldStart",
  day: date(i),
  incident,
  affectedBuild,
});

describe("M5.3 quality replay", () => {
  it("scores distinct platform-days with correct denominators and compares builds within a version", () => {
    const data = archive();
    const r = replayQuality(data);
    expect(r.proxy).toEqual({
      tp: 1,
      fp: 1,
      tn: 1,
      fn: 1,
      falsePositiveRate: 0.5,
      falseNegativeRate: 0.5,
      attributed: 1,
      correct: 0,
      accuracy: 0,
    });
    expect(r.reviewed).toMatchObject({ falsePositiveRate: null, falseNegativeRate: null, accuracy: null });
    expect(android(r, 6)).toMatchObject({
      baseline: 1000,
      limit: 1150,
      state: "alert",
      build: v1,
      reference: { day: date(7), affectedBuild: v2 },
    });
    expect(android(r, 10).reference).toBeNull();
    expect(r.multipleBuilds.accuracy).toBeNull();
    expect(replayQuality({ ...data, points: [...data.points].reverse() })).toEqual(r);
  });
  it("keeps next-day observations and human reviews out of every earlier decision", () => {
    const data = archive(),
      r = replayQuality(data);
    data.points[6] = point(7);
    const revised = replayQuality(data, [review(6, false)]);
    expect({ ...android(r, 6), reference: null }).toEqual({ ...android(revised, 6), reference: null, reviewed: null });
    expect(android(revised, 6).reference?.incident).toBe(false);
    expect(revised.reviewed).toMatchObject({ fp: 1, falsePositiveRate: 1, falseNegativeRate: null });
    const reviews = [review(6, true, v1), review(7, true), review(8, true, v2), review(9, false), review(10, false)];
    const adjudicated = replayQuality(archive(), reviews);
    expect(adjudicated.proxy).toEqual(r.proxy);
    expect(adjudicated.reviewed).toEqual({
      tp: 2,
      fp: 1,
      tn: 1,
      fn: 1,
      falsePositiveRate: 0.5,
      falseNegativeRate: 1 / 3,
      correct: 1,
      attributed: 1,
      accuracy: 1,
    });
    expect(() => replayQuality(data, [review(6, true), review(6, false)])).toThrow();
    expect(() => replayQuality(data, [review(11, true)])).toThrow();
    expect(() => replayQuality(data, [review(7, false, v1)])).toThrow();
  });
  it("declines ties, counts unresolved predictions against unique labels, excludes ambiguous truth", () => {
    const data = archive();
    data.points.push(point(6, 1400, v2));
    expect(android(replayQuality(data), 6).build).toBeNull();
    expect(replayQuality(data).proxy).toMatchObject({ correct: 0, attributed: 1 });
    data.points.push(point(7, 1300, v1));
    const r = replayQuality(data);
    expect(r.multipleBuilds).toMatchObject({ tp: 1, attributed: 0, accuracy: null });
    expect(r.proxy).toMatchObject({ tp: 1, attributed: 0, accuracy: null });
  });
  it("protects sparse samples, gaps and the 24-hour settling boundary in Shanghai time", () => {
    const data = archive();
    data.points[6]!.n = 99;
    data.points.splice(7, 1);
    data.asOf = "2026-01-11T15:59:59Z";
    const r = replayQuality(data);
    expect(android(r, 5).state).toBe("learning");
    expect(android(r, 6).reference).toBeNull();
    expect(android(r, 7).state).toBe("sparse");
    expect(android(r, 8).state).toBe("missing");
    expect(android(r, 9).reference).toBeNull();
    expect(android(r, 10).state).toBe("late");
    data.asOf = "2026-01-11T16:00:00Z";
    expect(android(replayQuality(data), 10).state).toBe("alert");
    data.points = data.points.filter((p) => p.day <= date(5) || p.day === date(10));
    expect(android(replayQuality(data), 10).state).toBe("learning");
  });
  it("checks relative, absolute, noise and rate thresholds before rounding", () => {
    const a = archive();
    a.points[5] = point(6, 1150);
    expect(android(replayQuality(a), 6).state).toBe("normal");
    a.points = [700, 800, 1000, 1200, 1300, 1550, 1300].map((v, i) => point(i + 1, v));
    expect(android(replayQuality(a), 6)).toMatchObject({ state: "normal", limit: 1600, reference: { incident: true } });
    a.points = a.points.map((p, i) => ({
      ...p,
      metric: "exploreFailure",
      value: null,
      n: 100000,
      bad: i === 5 ? 1001 : 0,
    }));
    expect(replayQuality(a).windows.find((w) => w.metric === "exploreFailure" && w.day === date(6))).toMatchObject({
      state: "alert",
      limit: 1,
      peak: 1.001,
    });
    expect(() => replayQuality({ ...a, points: [{ ...a.points[0], bad: 100001 }] })).toThrow();
  });
  it("does not mix platforms, future store receipts, different builds or contextual counts", () => {
    const a = archive();
    a.store = [
      { platform: "android", build: v1, confirmedAt: "2026-01-05T16:00:01Z" },
      { platform: "ios", build: v1, confirmedAt: "2026-01-01T00:00:00Z" },
      { platform: "android", build: v2, confirmedAt: "2026-02-10T00:00:00Z" },
    ];
    a.diagnostics = [
      { platform: "ios", build: v1, signal: "anr", day: date(6), events: 90 },
      { platform: "android", build: v2, signal: "fatal", day: date(6), events: 100 },
      { platform: "android", build: v1, signal: "fatal", day: date(6), events: 7 },
    ];
    const r = replayQuality(a);
    expect(android(r, 6)).toMatchObject({ context: { fatal: 7 }, storeConfirmed: false });
    expect(android(r, 6).context.anr).toBeUndefined();
    expect(android(r, 7).storeConfirmed).toBe(false);
    expect(android(r, 10).storeConfirmed).toBe(true);
    expect(r.coverage.futureReceipts).toBe(1);
    expect(r.proxy).toEqual(replayQuality(archive()).proxy);
  });
  it("rejects duplicates, unknown fields, invalid days, bad denominators and cross-environment data", () => {
    const a = archive();
    for (const invalid of [
      { points: [...a.points, point(1)] },
      { points: [point(11)] },
      { points: [{ ...point(1), n: 0 }] },
      { points: [{ ...point(1), userId: "private" }] },
      { points: [{ ...point(1), bad: 1 }] },
      { events: [] },
      { environment: "dev" },
      { start: "2026-02-30" },
      { timezone: "UTC" },
    ]) {
      expect(() => replayQuality({ ...a, ...invalid })).toThrow();
    }
  });
});

describe("M5.3 local HTTP boundary", () => {
  it("opens only a configured aggregate, serves immutable same-origin GET, denies writes, path overrides and teams", async () => {
    const dir = mkdtempSync(join(tmpdir(), "quality-test-")),
      file = join(dir, "in.json"),
      reviews = join(dir, "labels.json");
    const options = {
      port: 0,
      host: "127.0.0.1",
      seedDemo: false,
      sqlitePath: join(dir, "state.sqlite"),
      artifactsDir: join(dir, "evidence"),
      qualityReplayFile: file,
      qualityReviewsFile: reviews,
    };
    const path = "/api/quality-replay";
    try {
      writeFileSync(file, JSON.stringify(archive()));
      writeFileSync(reviews, JSON.stringify([review(6, true, v1)]));
      const app = await startControlPlane(options);
      try {
        const url = app.url + path;
        const response = await fetch(url);
        expect(response.headers.get("cache-control")).toBe("no-store");
        expect(response.headers.has("access-control-allow-origin")).toBe(false);
        expect(await response.json()).toEqual(replayQuality(archive(), [review(6, true, v1)]));
        expect((await fetch(url, { method: "POST" })).status).toBe(405);
        expect((await fetch(url, { method: "OPTIONS" })).status).toBe(405);
        expect((await fetch(url + "?file=other")).status).toBe(400);
        expect((await fetch(url, { headers: { origin: "http://untrusted.invalid" } })).status).toBe(403);
        expect(readFileSync(file, "utf8")).toBe(JSON.stringify(archive()));
        expect(await (await fetch(app.url + "/api/session")).json()).toMatchObject({ qualityReplay: true });
      } finally {
        await app.close();
      }
      const team = await startControlPlane({
        ...options,
        team: { space: "test", members: [{ id: "user", role: "qa", tokenSha256: "0".repeat(64) }] },
      });
      try {
        expect((await fetch(team.url + path)).status).toBe(404);
      } finally {
        await team.close();
      }
      const link = join(dir, "link.json");
      symlinkSync(file, link);
      await expect(startControlPlane({ ...options, qualityReplayFile: link })).rejects.toThrow("只读格式");
      writeFileSync(file, JSON.stringify({ ...archive(), events: [{ message: "private" }] }));
      await expect(startControlPlane(options)).rejects.toThrow("只读格式");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
