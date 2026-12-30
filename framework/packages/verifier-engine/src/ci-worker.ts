import { createPublicKey, sign, type KeyObject } from "node:crypto";
import { execFileSync } from "node:child_process";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { JvmReceiptSchema, type CandidateManifest } from "@client-agent-os/core-types";
import { runCandidateCiVerification } from "./ci-verifier.js";
import { sha256, verifyManifest } from "./manifest.js";

export interface CiAssignment {
  manifest: CandidateManifest;
  attemptId: string;
  signal: AbortSignal;
}
type Worker = {
  url: string;
  job: string;
  token?: string;
  scope: "shared" | "platform";
  execute: (job: CiAssignment) => Promise<void>;
};

/** Claim one exact task. The trusted adapter sees no lease or control-plane credentials. */
export async function runCiJob(options: Worker) {
  const url = new URL(options.url);
  if (url.username || url.password || !(url.protocol === "https:" ||
    (url.protocol === "http:" && ["127.0.0.1", "localhost", "[::1]"].includes(url.hostname))) ||
      !/^[\w-]{1,160}$/.test(options.job)) throw new Error("验收任务地址或编号无效");
  const call = async (op: string, lease?: string) => {
    const response = await fetch(new URL("/api/jobs/" + options.job + "/" + op, url), {
      method: "POST", redirect: "error", signal: AbortSignal.timeout(10_000),
      headers: { "Content-Type": "application/json", ...(options.token ? { Authorization: "Bearer " + options.token } : {}) },
      body: JSON.stringify({ lease, scope: options.scope }),
    });
    const data = await response.json() as Record<string, unknown>;
    if (!response.ok) throw new Error(String(data.error ?? "CI " + op + " " + response.status));
    return data;
  };
  const claim = await call("claim");
  if (typeof claim.lease !== "string") throw new Error("未收到验收租约");
  const lease = claim.lease;
  const controller = new AbortController();
  let busy = false;
  const timer = setInterval(async () => {
    if (busy) return;
    busy = true;
    try {
      if (!(await call("heartbeat", lease)).active) controller.abort();
    } catch { controller.abort(); }
    finally { busy = false; }
  }, 8_000);
  try {
    if (claim.attemptId !== options.job || claim.scope !== options.scope) throw new Error("验收轮次或范围不一致");
    await options.execute({ manifest: verifyManifest(claim.manifest), attemptId: options.job, signal: controller.signal });
    controller.signal.throwIfAborted();
    if (!(await call("heartbeat", lease)).active) throw new Error("验收租约已失效");
    return await call("receipt", lease);
  } catch (error) {
    await call("stopped", lease).catch(() => undefined);
    throw error;
  } finally { clearInterval(timer); }
}

/** For a trusted local KMP checkout. Run on an isolated worker, never give the signing key to Gradle. */
export async function verifySharedJob(job: CiAssignment, options: {
  privateKey: KeyObject; repoRoot: string; artifactsDir: string; module: string; worktreesRoot?: string;
}) {
  const { manifest, attemptId, signal } = job;
  const { privateKey, repoRoot, artifactsDir, module, worktreesRoot } = options;
  if (privateKey.type !== "private" || privateKey.asymmetricKeyType !== "ed25519") throw new Error("需要 Ed25519 共享复核密钥");
  const head = execFileSync("git", ["rev-parse", "HEAD"], { cwd: repoRoot, encoding: "utf8" }).trim();
  const headers = manifest.patch.split("\n").filter(line => line.startsWith("diff --git "));
  if (head !== manifest.baseRevision || manifest.contract.module !== module || !headers.length ||
      !/^[\w-]+(?:\/[\w-]+)*$/.test(module) || headers.some(line => {
        const match = /^diff --git a\/(\S+) b\/(\S+)$/.exec(line);
        return !match || match[1] !== match[2] || !match[1]!.startsWith(module + "/") ||
          !/^shared\/src\/(commonMain|commonTest|jvmTest)\/kotlin\/[\w/.-]+\.kt$/.test(match[1]!);
      }) || /^(?:new file mode (?!100644)|new mode|rename from|GIT binary patch)/m.test(manifest.patch))
    throw new Error("基线或补丁超出共享执行器的授权范围");
  signal.throwIfAborted();
  const result = await runCandidateCiVerification({ manifest, attemptId, repoRoot, artifactsDir, worktreesRoot, jvmOnly: true });
  signal.throwIfAborted();
  const runner = sha256(createPublicKey(privateKey).export({ type: "spki", format: "der" })).slice(0, 12);
  const receipt = JvmReceiptSchema.parse({
    schemaVersion: "m2.jvm", candidateId: manifest.candidateId, manifestHash: manifest.manifestHash,
    sourceHash: manifest.sourceHash, treeHash: manifest.treeHash, attemptId, runner: "jvm-" + runner,
    toolchain: result.tier0.command, executedAt: result.generatedAt, passed: result.tier0.passed,
    sharedJUnit: [...new Set(result.tier0.executions.map(m => m.reportSha256))],
  });
  const bytes = Buffer.from(JSON.stringify(receipt));
  writeFileSync(join(result.outDir, "jvm.json"), bytes, { flag: "wx" });
  writeFileSync(join(result.outDir, "jvm.sig"), sign(null, bytes, privateKey), { flag: "wx" });
}
