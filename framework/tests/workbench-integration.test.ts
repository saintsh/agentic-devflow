import { afterEach, it, expect, vi } from "vitest";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname, basename } from "node:path";
import { setImmediate as tick } from "node:timers/promises";
import { digest, sha256 } from "@client-agent-os/verifier-engine";
import type { Checkpoint } from "../apps/control-plane/src/enterprise-client.js";
import type { EnterpriseDirectory } from "../apps/control-plane/src/enterprise-directory.js";
import { WorkbenchIntegration, type IntegrationMember } from "../apps/control-plane/src/workbench-integration.js";

const { build } = vi.hoisted(() => ({ build: vi.fn() }));
vi.mock("../apps/control-plane/src/shared-delivery.js", () => ({ rebuildComposition: build }));
vi.mock("../apps/control-plane/src/native-flow.js", () => ({
  readFlow: (name: string) => ({ module: basename(dirname(name)), repo: "/fixture" }),
}));
vi.mock("@client-agent-os/verifier-engine/native", () => ({
  nativeSnapshot: () => ({ head: "head", tree: "tree" }),
  targetRuntime: () => ({ fingerprint: "runtime" }),
}));
const created: string[] = [];
afterEach(() => {
  build.mockReset();
  for (const dir of created.splice(0)) rmSync(dir, { recursive: true, force: true });
});
function rig() {
  const output = mkdtempSync(join(tmpdir(), "integration-state-"));
  created.push(output);
  const peer = { suspended: false, epoch: 1 };
  const requireRole = vi.fn();
  const directory = {
    require: requireRole,
    principal: () => ({ id: "rd" }),
    state: (name: string) => (name === "feed" ? peer : { epoch: 1 }),
  } as unknown as EnterpriseDirectory;
  const members = ["feed", "chat"].map((module) => {
    const reqId = "task-" + module,
      receipt = sha256(module);
    const c = {
      reqId,
      receipt,
      patch: sha256(reqId),
      bound: true,
      verified: true,
      job: { calls: 1 },
      decision: { engineeringAccepted: true, status: "accepted" },
    } as Checkpoint;
    return { module, reqId, receipt, directory: module, current: () => c };
  });
  const open = (list: IntegrationMember[] = members) =>
    new WorkbenchIntegration({ members: list, output }, directory, "/fixture", "chat");
  const original = open(),
    cmd = { key: original.view().key };
  return { output, peer, requireRole, members, open, original, cmd };
}

it("uses fresh permissions and receipts for all members and rejects stale or extended requests", () => {
  const { peer, requireRole, members, open, original, cmd } = rig();
  expect(open([...members].reverse()).view().key).toBe(cmd.key);
  expect(requireRole).toHaveBeenCalledWith("feed", "rd", "owner");
  expect(() => open([members[1]!, members[1]!])).toThrow();
  expect(() => original.launch({ ...cmd, patch: "extra" })).toThrow();
  expect(() => original.launch({ key: "stale" })).toThrow();
  peer.suspended = true;
  expect(() => original.launch(cmd)).toThrow();
  peer.suspended = false;
  members[0]!.current().receipt = sha256("replacement");
  expect(original.launch(cmd).status).toBe("blocked");
  expect(build).not.toHaveBeenCalled();
});

it("closes the launch race, rejects epoch changes during a build and never regenerates lost evidence", async () => {
  const { original, cmd, open, peer } = rig();
  build.mockImplementationOnce(async (_members, _output, _hidden, guard) => {
    peer.epoch++;
    guard();
  });
  expect(original.launch(cmd).status).toBe("running");
  expect(original.launch(cmd).status).toBe("running");
  expect(open().launch(cmd).status).toBe("interrupted");
  await tick();
  expect(open().launch(cmd).status).toBe("blocked");
  expect(build).toHaveBeenCalledTimes(1);
});

it("rechecks both artifact bytes and member state after restart", async () => {
  const { original, cmd, open, output, members } = rig();
  build.mockImplementationOnce(async (rows: IntegrationMember[], dir: string) => {
    mkdirSync(dir);
    const binary = (bytes: string) => {
      const hash = sha256(bytes);
      writeFileSync(join(dir, hash), bytes);
      return { sha256: hash, size: bytes.length, fingerprint: "fp" };
    };
    const diff = "patch";
    const report = {
      members: rows.map((m) => ({ module: m.module, receipt: m.receipt, patch: m.current().patch })),
      patch: sha256(diff),
      head: "head",
      tree: "tree",
      environment: "runtime",
      normal: { failures: 0, tests: 2 },
      regression: { failures: 0, tests: 4 },
      capabilities: [],
      paths: 8,
    };
    const proof = {
      integration: digest(report),
      patch: report.patch,
      tests: 4,
      artifacts: { ios: binary("ios"), android: binary("android"), fingerprint: "fp" },
    };
    return { diff, report: { ...report, id: digest(report) }, proof: { ...proof, id: digest(proof) } };
  });
  original.launch(cmd);
  await tick();
  expect(open().launch(cmd).status).toBe("passed");
  const row = members[0]!.current();
  row.verified = false;
  expect(open().view().status).toBe("blocked");
  row.verified = true;
  writeFileSync(join(output, cmd.key, "objects", sha256("android")), "changed");
  expect(open().launch(cmd).status).toBe("blocked");
  expect(build).toHaveBeenCalledTimes(1);
});
