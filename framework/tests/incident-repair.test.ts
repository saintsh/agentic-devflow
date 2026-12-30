import { mkdtempSync, rmSync, writeFileSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { startControlPlane } from "@client-agent-os/control-plane";
import {
  incidentDigest as hash,
  incidentView,
  repairIncident,
  sealIncidentRun,
  type IncidentPorts,
} from "@client-agent-os/release-guardian";
import type { IncidentCheck, IncidentPlan, IncidentRecord } from "@client-agent-os/core-types";

const plan: IncidentPlan = {
  kind: "host",
  platform: "android",
  version: "1.2.3",
  source: "RN/Host.tsx",
  frames: [25],
  sourceHash: hash("old"),
  evidenceHash: hash("incident"),
  publicHash: hash("trigger"),
  independentHash: hash("suite"),
  builds: [1, 2].map((code) => ({
    code,
    reservation: String(code).repeat(40),
    parent: "a".repeat(40),
    sourceHash: hash("old"),
  })),
};
const turn = { commands: 1, elapsedMs: 77, input: 100, cached: 0, output: 20, promptHash: hash("diagnose") };
const scenario = { kind: "host", attached: false, frame: "run" } as const;
const diagnosis = { source: plan.source, line: 25, cause: "Missing host at frame dispatch", scenario };
const candidate = { sourceHash: hash("new"), patchHash: hash("diff"), turn: { ...turn, promptHash: hash("repair") } };
function setup(change: (k: string, t: IncidentCheck) => void = () => {}) {
  const calls: string[] = [],
    saved: IncidentRecord[] = [];
  const ports: IncidentPorts = {
    async diagnose() {
      calls.push("diagnosis");
      return { turn, diagnosis };
    },
    async repair() {
      calls.push("repair");
      return candidate;
    },
    async verify(k, s) {
      calls.push(k);
      const red = k === "baseline" || k === "counterexample";
      const independent = k === "counterexample" || k === "regression";
      const t: IncidentCheck = {
        sourceHash: red ? plan.sourceHash : candidate.sourceHash,
        protocolHash: independent ? plan.independentHash : plan.publicHash,
        scenarioHash: hash(independent ? { kind: "host", suite: "independent" } : s),
        outcome: red ? "host" : "passed",
        controls: independent ? 3 : 1,
        checks: 1,
      };
      change(k, t);
      return t;
    },
    checkpoint(r) {
      saved.push(structuredClone(r));
    },
  };
  return { ports, calls, saved };
}
const seal = (r: IncidentRecord) => sealIncidentRun(hash("freeze"), [r]);
describe("M5.4 historical fault gates", () => {
  it("requires the exact production signature twice before launching a repair, then stops at review", async () => {
    const { ports, calls } = setup();
    const r = await repairIncident(plan, ports);
    const view = incidentView(seal(r));
    expect(calls).toEqual(["diagnosis", "baseline", "counterexample", "repair", "retest", "regression"]);
    expect(view).toMatchObject({
      pending: 1,
      deviceVerified: false,
      readyForRelease: false,
      applied: false,
      cases: [{ stage: "review" }],
    });
    expect(JSON.stringify(view)).not.toContain(diagnosis.cause);
  });
  it("blocks ambiguous source bindings before invoking the driver", async () => {
    const { calls, ports } = setup();
    const builds = structuredClone(plan.builds);
    builds[1]!.sourceHash = hash("other");
    await expect(repairIncident({ ...plan, builds }, ports)).rejects.toThrow();
    await expect(repairIncident({ ...plan, independentHash: plan.publicHash }, ports)).rejects.toThrow();
    expect(calls).toEqual([]);
  });
  it("does not accept a wrong site or an arbitrary command as a reproducer", async () => {
    const { calls, ports } = setup();
    ports.diagnose = async () => ({ turn, diagnosis: { ...diagnosis, line: 1 } });
    expect((await repairIncident(plan, ports)).failure).toBe("attribution");
    const injected = { ...scenario, command: "do not execute" };
    ports.diagnose = async () => ({ turn, diagnosis: { ...diagnosis, scenario: injected } });
    expect((await repairIncident(plan, ports)).failure).toBe("engine");
    expect(calls).toEqual([]);
  });
  it.each([
    ["baseline", { outcome: "passed" }, "not-reproduced"],
    ["baseline", { outcome: "runtime" }, "runtime"],
    ["baseline", { outcome: "clock" }, "not-reproduced"],
    ["counterexample", { controls: 0 }, "controls"],
    ["counterexample", { outcome: "assertion" }, "not-reproduced"],
    ["counterexample", { scenarioHash: hash(scenario) }, "runtime"],
  ] as const)("stops on invalid %s receipt %j", async (step, fields, reason) => {
    const { calls, ports } = setup((k, t) => {
      if (k === step) Object.assign(t, fields);
    });
    const r = await repairIncident(plan, ports);
    expect(r.failure).toBe(reason);
    expect(calls).not.toContain("repair");
    expect(incidentView(seal(r)).pending).toBe(0);
  });
  it("retains the last valid checkpoint when a verifier throws or fails its response schema", async () => {
    for (const malformed of [false, true]) {
      const { ports, calls } = setup();
      ports.verify = async () => {
        if (!malformed) throw Error("private failure");
        return {} as IncidentCheck;
      };
      const r = await repairIncident(plan, ports);
      expect(r.diagnosis).toBeTruthy();
      expect(r.baseline).toBeUndefined();
      expect(incidentView(seal(r)).cases[0]).toMatchObject({ stage: "reproduce", reason: "runtime" });
      expect(calls).not.toContain("repair");
    }
  });
  it("refuses a no-op, wrong patch, missing controls and regression failures", async () => {
    const { ports } = setup();
    ports.repair = async () => ({ ...candidate, sourceHash: plan.sourceHash });
    expect((await repairIncident(plan, ports)).failure).toBe("candidate");
    for (const fields of [
      { sourceHash: hash("other") },
      { controls: 1 },
      { checks: 2 },
      { outcome: "assertion" },
      { protocolHash: plan.publicHash },
    ]) {
      const sample = setup((k, t) => {
        if (k === "regression") Object.assign(t, fields);
      });
      const r = await repairIncident(plan, sample.ports);
      expect(r.candidate).toEqual(candidate);
      expect(incidentView(seal(r)).pending).toBe(0);
    }
  });
  it("rejects reordered, missing, duplicated and tampered evidence even on reload", async () => {
    const r = await repairIncident(plan, setup().ports);
    expect(() => seal({ ...r, counterexample: undefined })).toThrow();
    expect(() => seal({ ...r, baseline: r.retest })).toThrow();
    expect(() => sealIncidentRun(hash("freeze"), [r, r])).toThrow();
    const run = seal(r);
    run.records[0]!.candidate!.patchHash = hash("substitute");
    expect(() => incidentView(run)).toThrow();
  });
  it("exposes verified summaries only via loopback same-origin GET", async () => {
    const dir = mkdtempSync(join(tmpdir(), "aos-incidents-"));
    const file = join(dir, "result.json");
    const options = {
      incidentRepairFile: file,
      seedDemo: false,
      port: 0,
      host: "127.0.0.1",
      sqlitePath: join(dir, "db"),
      artifactsDir: join(dir, "data"),
    };
    const run = seal(await repairIncident(plan, setup().ports));
    try {
      writeFileSync(file, JSON.stringify(run));
      const cp = await startControlPlane(options);
      const path = "/api/incident-repairs";
      try {
        const url = cp.url + path;
        const res = await fetch(url);
        expect(res.headers.get("cache-control")).toBe("no-store");
        expect(res.headers.has("access-control-allow-origin")).toBe(false);
        expect(await res.json()).toEqual(JSON.parse(JSON.stringify(incidentView(run))));
        expect((await fetch(url, { method: "POST" })).status).toBe(405);
        expect((await fetch(url + "?file=other")).status).toBe(400);
        expect((await fetch(url, { headers: { origin: "http://other.invalid" } })).status).toBe(403);
        expect((await fetch(cp.url + "/api/quality-replay")).status).toBe(404);
      } finally {
        await cp.close();
      }
      const team = await startControlPlane({
        ...options,
        team: { space: "team", members: [{ id: "tester", role: "qa", tokenSha256: "0".repeat(64) }] },
      });
      try {
        expect((await fetch(team.url + path)).status).toBe(404);
      } finally {
        await team.close();
      }
      const link = join(dir, "link");
      symlinkSync(file, link);
      await expect(startControlPlane({ ...options, incidentRepairFile: link })).rejects.toThrow("修复回执");
      writeFileSync(file, JSON.stringify({ ...run, digest: hash("other") }));
      await expect(startControlPlane(options)).rejects.toThrow("修复回执");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
