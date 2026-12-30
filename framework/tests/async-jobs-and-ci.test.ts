import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { startControlPlane } from "@client-agent-os/control-plane";

const cleanups: Array<() => Promise<void> | void> = [];

afterEach(async () => {
  while (cleanups.length) {
    await cleanups.pop()!();
  }
});

describe("Async Background Jobs (HTTP 202) & One-Click Independent CI Verify Guards", () => {
  it("accepts long-running requirement actions asynchronously via HTTP 202 and serves job completion over /api/jobs/:jobId", async () => {
    const tmpDir = mkdtempSync(join(tmpdir(), "aos-async-jobs-"));
    cleanups.push(() => rmSync(tmpDir, { recursive: true, force: true }));

    const cp = await startControlPlane({
      port: 0,
      configPath: "agentic.config.example.yaml",
      sqlitePath: join(tmpDir, "db.sqlite"),
      artifactsDir: join(tmpDir, "artifacts"),
      seedDemo: true,
    });
    cleanups.push(() => cp.close());

    // 1. Dispatch dev asynchronously -> immediate 202 Accepted with jobId
    const res = await fetch(`${cp.url}/api/requirements/REQ-CHECKOUT/dev`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        driverMode: "mock-triad",
        async: true,
        requestId: "async-dev-1",
      }),
    });
    expect(res.status).toBe(202);
    const accepted = (await res.json()) as { accepted: boolean; jobId: string; status: string };
    expect(accepted.accepted).toBe(true);
    expect(accepted.jobId).toMatch(/^job-/);

    // 2. Poll /api/jobs/:jobId until completed
    let job: { status: string; result?: { requirement?: { candidate?: { id: string } } } } | null = null;
    for (let i = 0; i < 40; i += 1) {
      const jr = await fetch(`${cp.url}/api/jobs/${accepted.jobId}`);
      expect(jr.status).toBe(200);
      job = (await jr.json()) as typeof job;
      if (job?.status !== "running") break;
      await new Promise((r) => setTimeout(r, 100));
    }
    expect(job?.status).toBe("completed");
    expect(job?.result?.requirement?.candidate?.id).toBeTruthy();

    // 3. List jobs includes this job
    const listRes = await fetch(`${cp.url}/api/jobs`);
    expect(listRes.status).toBe(200);
    const list = (await listRes.json()) as { jobs: Array<{ jobId: string }> };
    expect(list.jobs.some((j) => j.jobId === accepted.jobId)).toBe(true);

    // 4. One-click CI verify strictly rejects simulated candidates with HTTP 409 (never bypasses delivery gate)
    const ciRes = await fetch(`${cp.url}/api/requirements/REQ-CHECKOUT/ci-verify`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ figmaFile: "figma-demo-kmp-checkout" }),
    });
    expect(ciRes.status).toBe(409);
  });
});
