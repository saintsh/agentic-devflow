import { realpathSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { DeliveryError } from "@client-agent-os/durable-engine";
import { digest, sha256 } from "@client-agent-os/verifier-engine";
import { nativeSnapshot, targetRuntime } from "@client-agent-os/verifier-engine/native";
import { rebuildComposition, type Member } from "./shared-delivery.js";
import type { EnterpriseDirectory } from "./enterprise-directory.js";
import type { Checkpoint, IntegrationView } from "./enterprise-client.js";
import { readFlow } from "./native-flow.js";

// Trusted host bindings only. Cross-module checkpoints must be freshly read
// from the participating stores, not from the browser or the launch snapshot.
export type IntegrationMember = Member & { module: string; reqId: string; current: () => Checkpoint };
export type IntegrationConfig = { members: IntegrationMember[]; output: string; hidden?: string[] };
type Product = Awaited<ReturnType<typeof rebuildComposition>>;
function requireCurrent(ok: unknown): asserts ok {
  if (!ok) throw new DeliveryError("合版成员或授权已变化，请重新核对回执", 409);
}
export function eligibleMember(member: IntegrationMember) {
  const c = member.current();
  return (
    c.reqId === member.reqId &&
    c.receipt === member.receipt &&
    c.job?.calls === 1 &&
    c.verified &&
    c.bound &&
    c.decision.engineeringAccepted &&
    c.decision.status === "accepted" &&
    !c.quality?.draft &&
    !c.quality?.takeover &&
    !c.progress?.calibrated &&
    !c.correction &&
    c.patch
  );
}
export class WorkbenchIntegration {
  private active = false;
  private readonly hidden: string[];
  private readonly members: IntegrationMember[];
  private readonly out: string;
  private readonly key: string;
  private readonly modules: string[];
  constructor(config: IntegrationConfig, private directory: EnterpriseDirectory, private repo: string, anchor: string) {
    this.hidden = [...(config.hidden ?? [])];
    const all = config.members;
    requireCurrent(all.length >= 2 && all.length <= 6 && all.some((m) => m.module === anchor));
    this.members = all.map((m) => ({ ...m })).sort((a, b) => a.module.localeCompare(b.module));
    this.modules = this.members.map((m) => m.module);
    requireCurrent(new Set(this.modules).size === all.length && new Set(all.map((m) => m.receipt)).size === all.length);
    for (const m of all) {
      const p = readFlow(join(m.directory, "profile.json"));
      requireCurrent(p.repo === repo && p.module === m.module && /^[a-f0-9]{64}$/.test(m.receipt));
    }
    this.key = digest(this.members.map(({ module, reqId, receipt }) => ({ module, reqId, receipt })));
    this.out = join(realpathSync(config.output), this.key);
    requireCurrent(!this.out.startsWith(repo + "/"));
  }
  private access() {
    for (const module of this.modules) {
      this.directory.require(module, "rd", "owner");
      requireCurrent(!this.directory.state(module).suspended);
    }
  }
  private current() {
    this.access();
    return this.members.map((m) => {
      const patch = eligibleMember(m);
      requireCurrent(patch);
      return { module: m.module, receipt: m.receipt, patch };
    });
  }
  private path(file: string) {
    return join(this.out, file);
  }
  private validate(data: Omit<Product, "diff">) {
    const { report, proof } = data;
    const { id, ...body } = report,
      { id: pid, ...record } = proof;
    requireCurrent(
      digest(this.current()) === digest(report.members) &&
        digest(body) === id &&
        digest(record) === pid &&
        proof.integration === id &&
        proof.patch === report.patch &&
        proof.tests === report.regression.tests &&
        report.normal.failures === 0 &&
        report.regression.failures === 0 &&
        sha256(readFileSync(this.path("integrated.diff"))) === report.patch &&
        digest(nativeSnapshot(this.repo)) === digest({ head: report.head, tree: report.tree }) &&
        targetRuntime(this.repo).fingerprint === report.environment
    );
    const { artifacts: a } = proof;
    for (const b of [a.ios, a.android]) {
      requireCurrent(/^[a-f0-9]{64}$/.test(b.sha256) && b.fingerprint === a.fingerprint);
      const bytes = readFileSync(this.path("objects/" + b.sha256));
      requireCurrent(bytes.length === b.size && sha256(bytes) === b.sha256);
    }
    return {
      id: pid,
      tests: proof.tests,
      compatibility: report.normal.tests,
      paths: report.paths,
      capabilities: report.capabilities.length,
    };
  }
  view(): IntegrationView {
    this.access();
    const base = { modules: this.modules, key: this.key };
    try {
      this.current();
      if (this.active) return { ...base, status: "running" };
      if (!existsSync(this.out)) return { ...base, status: "ready" };
      if (existsSync(this.path("receipt.json"))) {
        const data = JSON.parse(readFileSync(this.path("receipt.json"), "utf8"));
        return { ...base, status: "passed", ...this.validate(data) };
      }
      return { ...base, status: existsSync(this.path("blocked.json")) ? "blocked" : "interrupted" };
    } catch {
      return { ...base, status: "blocked" };
    }
  }
  launch(command: unknown): IntegrationView {
    this.access();
    requireCurrent(
      command &&
        typeof command === "object" &&
        Object.keys(command).length === 1 &&
        "key" in command &&
        command.key === this.key
    );
    const v = this.view();
    if (v.status !== "ready") return v; // Idempotent across retries and process restarts.
    mkdirSync(this.out, { mode: 0o700 });
    this.active = true;
    const user = this.directory.principal()!;
    const epochs = this.modules.map((m) => this.directory.state(m).epoch);
    const guard = () => {
      this.current();
      requireCurrent(this.modules.every((m, i) => this.directory.state(m).epoch === epochs[i]));
    };
    const save = (name: string, data: unknown) =>
      writeFileSync(this.path(name), JSON.stringify(data), { flag: "wx", mode: 0o600 });
    save("launch.json", { key: this.key, actor: user.id, at: Date.now() });
    setImmediate(async () => {
      try {
        guard();
        const { report, diff, proof } = await rebuildComposition(
          this.members,
          this.path("objects"),
          [this.out, ...this.hidden, ...this.members.map((m) => m.directory)],
          guard
        );
        writeFileSync(this.path("integrated.diff"), diff, { flag: "wx", mode: 0o600 });
        guard();
        this.validate({ report, proof });
        save("verified.tmp", { report, proof });
        renameSync(this.path("verified.tmp"), this.path("receipt.json"));
      } catch (error) {
        const code =
          error instanceof Error && /^integration-[a-z-]+$/.test(error.message) ? error.message : "verification";
        try {
          save("blocked.json", { key: this.key, code, at: Date.now() });
        } catch {
          /* missing closure stays interrupted */
        }
      } finally {
        this.active = false;
      }
    });
    return { ...v, status: "running" };
  }
}
