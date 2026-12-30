import { DatabaseSync } from "node:sqlite";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { it, expect } from "vitest";
import { startControlPlane } from "@client-agent-os/control-plane";
import { RequirementLifecycleStore, type RequirementRecord, type ReleaseReadinessSummary } from "@client-agent-os/durable-engine";
import { sha256 } from "@client-agent-os/verifier-engine";
import { fixtureApp } from "./acceptance-fixture.js";

it("replays both legacy snapshots once without editing original records, approvals or artifacts", async () => {
  const root = mkdtempSync(join(tmpdir(), "aos-migration-"));
  const sqlitePath = join(root, "db.sqlite");
  const seed = new RequirementLifecycleStore(":memory:");
  const old = new DatabaseSync(sqlitePath);
  const paths: string[] = [];
  try {
    old.exec(`
      CREATE TABLE requirements(req_id TEXT PRIMARY KEY, title TEXT, stage TEXT, record_json TEXT, updated_at TEXT);
      CREATE TABLE delivery_candidates(candidate_id TEXT PRIMARY KEY, req_id TEXT, record_json TEXT, patch TEXT, created_at TEXT);
    `);
    for (const kind of ["simulator", "framework"] as const) {
      const id = "REQ-" + kind;
      const candidateId = id + "-v1-rc1";
      seed.createRequirement({ title: "结算", platforms: ["ios"], prdMarkdown: "检查空购物车提交" }, id);
      const r = seed.confirmClarifications(id);
      const path = join(root, "verification", candidateId);
      mkdirSync(path, { recursive: true });
      const bytes = fixtureApp(root, kind);
      writeFileSync(join(path, "ios.ipa"), bytes);
      writeFileSync(join(path, "ios.json"), JSON.stringify({ candidateId, visual: "passed" }));
      writeFileSync(join(path, "visual-diff.json"), JSON.stringify({ slots: {
        "ios-light-1": { referenceSource: "demo-figma-api", matched: true },
      } }));
      paths.push(...["ios.ipa", "ios.json", "visual-diff.json"].map(n => join(path, n)));
      const before = { id: candidateId, revision: 1, simulated: false, needsReview: true,
        checks: [{ platform: "ios", status: "NOT_RUN" }] };
      const candidate = { ...before, reviewedAt: kind === "simulator" ? r.updatedAt : undefined,
        checks: [{ platform: "ios", visualPassed: true, status: "PASSED", build: { sha256: sha256(bytes) } }] };
      const currentStage = candidate.reviewedAt ? "release_ready" : "qa_test_bugfix";
      const record = { ...r, currentStage, candidate, execution: "PASSED", liveStarted: true,
        codeReview: { passed: true, tier0GradlePassed: true }, testCases: r.testCases.map(t => ({ ...t, status: "passed" })) };
      old.prepare("INSERT INTO requirements VALUES (?,?,?,?,?)").run(id, r.title, currentStage, JSON.stringify(record), r.updatedAt);
      old.prepare("INSERT INTO delivery_candidates VALUES (?,?,?,?,?)").run(candidateId, id, JSON.stringify(before), kind, r.createdAt);
    }
    const originals = () => [
      ...old.prepare("SELECT * FROM requirements").all(), ...old.prepare("SELECT * FROM delivery_candidates").all(),
      ...paths.map(p => sha256(readFileSync(p))),
    ];
    const before = originals();
    for (let n = 0; n < 2; n++) {
      const cp = await startControlPlane({ sqlitePath, port: 0, artifactsDir: root, seedDemo: false, configPath: "agentic.config.example.yaml" });
      try {
        const get = async <T>(path: string) => (await fetch(cp.url + "/api/" + path)).json() as Promise<T>;
        const { requirements } = await get<{ requirements: Array<RequirementRecord & {
          readiness: ReleaseReadinessSummary; candidate: NonNullable<RequirementRecord["candidate"]>;
        }> }>("requirements");
        expect(requirements).toHaveLength(2);
        for (const r of requirements) {
          const simulator = r.reqId === "REQ-simulator";
          expect(r.readiness.readyForIntegration).toBe(false);
          expect(r.candidate.reviewedAt).toBeUndefined();
          expect(r.candidate.checks[0]!.artifactKind).toBe(simulator ? "ios-simulator" : "framework-only");
          expect(r.candidate.checks[0]!.detail).toContain("demo-figma-api");
          const { events } = await get<{ events: ReturnType<RequirementLifecycleStore["acceptanceHistory"]> }>(
            "requirements/" + r.reqId + "/history");
          expect(events.map((e: { kind: string }) => e.kind)).toEqual(["legacy-comparison", "legacy-creation"]);
          expect(events[0]!.evidence.previousReadyForRelease).toBe(simulator);
          expect(events[0]!.evidence.previousApproved).toBe(simulator);
          expect(events[0]!.snapshot.candidate.checks[0].status).toBe("PASSED");
          expect(events[1]!.snapshot.checks[0].status).toBe("NOT_RUN");
          const res = await fetch(cp.url + "/api/requirements/" + r.reqId + "/qa/run-tests", {
            method: "POST", headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ candidateId: r.candidate.id, attemptId: "fake", passed: true }),
          });
          expect(res.status).toBe(409);
        }
        expect(await get("workspace/overview")).toMatchObject({ previewBuilds: [], metrics: { total: 0, ready: 0 } });
      } finally { await cp.close(); }
      expect(originals()).toEqual(before);
    }
  } finally {
    seed.close();
    old.close();
    rmSync(root, { recursive: true, force: true });
  }
});
