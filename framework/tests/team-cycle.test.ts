import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { startControlPlane } from "@client-agent-os/control-plane";
import { expect, it } from "vitest";
import { digest } from "@client-agent-os/verifier-engine";
import { type TeamCycle } from "@client-agent-os/core-types";
import { measureTeamCycle } from "../apps/control-plane/src/team-cycle.js";

it("binds the displayed threshold to the plan and leaves unversioned historical goals unknown",()=>{
  const c=sample();
  expect(measureTeamCycle(c).verdict).toBeUndefined();
  c.plan.goal={firstPassBps:9500,maxWallMs:960000,maxTokensPerFirst:200000};
  expect(()=>measureTeamCycle(c)).toThrow();
  c.planPin=digest(c.plan);
  expect(measureTeamCycle(c).verdict).toMatchObject({minimum:3,meetsTarget:false});
});

const at = (v: number) => new Date(v * 1000).toISOString();
function sample(): TeamCycle {
  const members = ["feed", "profile", "chat"].map((id) => ({
    id,
    module: id,
    title: id,
    registration: digest(["registration", id]),
  }));
  const plan: TeamCycle["plan"] = {
    id: "one",
    members,
    platform: digest("platform"),
    identity: "isolated",
    window: "post-handoff-replay",
    frozenAt: at(1),
  };
  return {
    version: "team-cycle.v1",
    plan,
    planPin: digest(plan),
    started: at(2),
    cutoff: at(20),
    observedThrough: at(32),
    evidence: digest("trial"),
    results: members.map(({ id, registration }, i) => ({
      id,
      registration,
      reqId: "REQ-" + id,
      receipt: digest(id),
      started: at(3),
      finished: at(9 + i),
      received: i === 2 ? null : at(25),
      jobs: 1,
      calls: 1,
      approvals: 0,
      takeovers: 0,
      manualEdits: 0,
      calibrated: false,
      retried: false,
      recovered: true,
      status: i === 2 ? "blocked" : "delivered",
      stage: i === 2 ? "public" : "receipt",
      usage: { input: 12, cached: 9, output: 4 },
    })),
    reviews: members.map(({ id }, i) => ({
      id,
      receipt: digest(id),
      at: at(29),
      evidence: digest(["check", id]),
      verdict: i ? "defect" : "pass",
      defects: i ? [id] : [],
    })),
  };
}
it("keeps a late escape distinct from a pre-delivery finding and counts the failed job's cost", () => {
  const s = measureTeamCycle(sample());
  expect(s).toMatchObject({
    first: 2,
    delivered: 2,
    before: 1,
    escaped: 1,
    defectEscapeRate: 0.5,
    affectedDeliveryRate: 0.5,
    tokens: 48,
    tokensPerFirst: 24,
    medianJobMs: 7000,
    p90JobMs: 8000,
    medianReceiptMs: 22000,
  });
});
it("does not turn unobserved defects, missing usage or missing reviews into zero", () => {
  const a = sample();
  for (const r of a.reviews) {
    r.verdict = "pass";
    r.defects = [];
  }
  expect(measureTeamCycle(a)).toMatchObject({ defectEscapeRate: null, affectedDeliveryRate: 0 });
  a.reviews[1]!.verdict = "unknown";
  a.results[2]!.usage = null;
  expect(measureTeamCycle(a)).toMatchObject({
    unknown: 1,
    affectedDeliveryRate: null,
    tokens: null,
    tokensPerFirst: null,
  });
});
it("counts interventions separately, including approved or corrected deliveries", () => {
  const a = sample();
  Object.assign(a.results[0]!, { takeovers: 1, approvals: 2, manualEdits: 1 });
  a.results[1]!.calibrated = true;
  expect(measureTeamCycle(a)).toMatchObject({ first: 0, received: 2, interventions: 4, tokensPerFirst: null });
});
it("rejects spliced receipts, changed membership, impossible windows and duplicate defects", () => {
  for (const modify of [
    (a: TeamCycle) => a.plan.members.reverse(),
    (a: TeamCycle) => a.reviews.pop(),
    (a: TeamCycle) => a.results.pop(),
    (a: TeamCycle) => (a.reviews[1]!.receipt = a.results[0]!.receipt),
    (a: TeamCycle) => (a.reviews[2]!.defects = [a.reviews[1]!.id]),
    (a: TeamCycle) => (a.results[2]!.received = at(25)),
    (a: TeamCycle) => (a.reviews[1]!.at = at(24)),
    (a: TeamCycle) => (a.results[1]!.usage!.cached = 50),
    (a: TeamCycle) => (a.reviews[0]!.at = at(100)),
  ]) {
    const a = sample();
    modify(a);
    expect(() => measureTeamCycle(a)).toThrow();
  }
});

it("pins the redacted review to local startup and rejects file selection or tampering", async () => {
  const dir = mkdtempSync(join(tmpdir(), "team-cycle-"));
  const file = join(dir, "cycle.json");
  const options = {
    host: "127.0.0.1",
    port: 0,
    seedDemo: false,
    sqlitePath: join(dir, "state.sqlite"),
    artifactsDir: join(dir, "evidence"),
    teamCycleFile: file,
  };
  try {
    const body = sample();
    const hash = digest(body);
    writeFileSync(file, JSON.stringify({ ...body, hash }));
    const app = await startControlPlane(options);
    try {
      const endpoint = app.url + "/api/team-cycle";
      writeFileSync(file, JSON.stringify({ ...body, cutoff: at(22), hash }));
      const response = await fetch(endpoint);
      expect(response.headers.get("cache-control")).toBe("no-store");
      expect(await response.json()).toEqual(measureTeamCycle(body));
      expect((await fetch(endpoint + "?file=elsewhere")).status).toBe(400);
      expect((await fetch(endpoint, { method: "POST" })).status).toBe(405);
      expect((await fetch(endpoint, { headers: { origin: "https://untrusted.invalid" } })).status).toBe(403);
    } finally {
      await app.close();
    }
    await expect(startControlPlane(options)).rejects.toThrow("团队交付归档无效");
    const team = await startControlPlane({
      ...options,
      team: { space: "trial", members: [{ id: "user", role: "qa", tokenSha256: "0".repeat(64) }] },
    });
    try {
      expect((await fetch(team.url + "/api/team-cycle")).status).toBe(404);
    } finally {
      await team.close();
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
