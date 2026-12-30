import { existsSync, lstatSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { DeliveryError, type RequirementLifecycleStore, type RequirementRecord } from "@client-agent-os/durable-engine";
import { digest } from "@client-agent-os/verifier-engine";
import { nativeSnapshot, nativeVersion, type NativeProfile } from "@client-agent-os/verifier-engine/native";
import { analyzeIntake } from "./native-intake.js";
import { runNativeVerifier } from "./native-drafts.js";

type Prepared = { file: string; profile: string; regression: number; head: string; tree: string };
type Result = ReturnType<typeof analyzeIntake>;
type Ports = { snapshot: typeof nativeSnapshot; verify: typeof runNativeVerifier };
const defaults: Ports = { snapshot: nativeSnapshot, verify: runNativeVerifier };

// The preview has no access to a checkout. Only a server-enrolled checkout can run
// fixed local tests. The result is a private profile for separate approval.
export class NativePreflight {
  private readonly repo?: string;
  private readonly directory?: string;
  private readonly baseline?: ReturnType<typeof nativeSnapshot>;
  private running?: { id: string; revision: number; key: string; task: Promise<Prepared> };
  private controller = new AbortController();

  constructor(
    private store: RequirementLifecycleStore,
    repo: string | undefined,
    root: string,
    private hidden: string[],
    private ports = defaults
  ) {
    if (!repo) return;
    this.repo = realpathSync(repo);
    const rn = join(this.repo, "apps/reference/RN");
    if (realpathSync(rn) !== rn) throw Error("请登记真实 Reference 工程");
    // Resolve existing ancestors before creating any directory.
    const path = resolve(root, "native-intake");
    let parent = path;
    while (!existsSync(parent)) parent = resolve(parent, "..");
    const real = resolve(realpathSync(parent), "." + path.slice(parent.length));
    if (
      real === this.repo ||
      real.startsWith(this.repo + "/") ||
      (existsSync(path) && lstatSync(path).isSymbolicLink())
    )
      throw Error("验收配置必须保存在业务仓库外");
    mkdirSync(path, { recursive: true, mode: 0o700 });
    this.directory = realpathSync(path);
    if (this.directory !== real) throw Error("验收归档目录发生变化");
    this.baseline = ports.snapshot(this.repo);
  }

  stop() {
    this.controller.abort();
  }

  preview(body: Record<string, unknown>) {
    if (
      !body ||
      typeof body.title !== "string" ||
      typeof body.prdMarkdown !== "string" ||
      Object.entries(body).some(
        ([key, value]) =>
          !["title", "prdMarkdown", "targetModule", "figmaUrl", "figmaFrameName"].includes(key) ||
          typeof value !== "string"
      )
    )
      throw new DeliveryError("请仅提供需求文本和目标模块", 400);
    const { view } = analyzeIntake({
      title: body.title,
      prdMarkdown: body.prdMarkdown,
      targetModule: body.targetModule as string | undefined,
      figmaUrl: body.figmaUrl as string | undefined,
      figmaFrameName: body.figmaFrameName as string | undefined,
    });
    return { ...view, enabled: !!this.repo && !!view.summary };
  }

  private selected(r: RequirementRecord) {
    if (
      !r.targetModule.startsWith("reference/") ||
      r.nativeDelivery ||
      r.automation ||
      r.activeJob ||
      r.candidate ||
      r.platforms.slice().sort().join() !== "android,ios" ||
      r.clarifications.length !== 1 ||
      r.clarifications[0]?.id !== "RN-01" ||
      r.clarifications.some((c) => c.answer !== undefined && c.answer !== r.prdMarkdown.trim()) ||
      this.store.tasks.list(r.reqId).some((j) => j.revision === r.revision && j.body.nativeSpec)
    )
      throw new DeliveryError("仅支持尚未派发且澄清与原文一致的双端单模块需求");
    const result = analyzeIntake(r, r.revision, r.reqId);
    const profile = this.profile(result);
    const hash = digest([result.view.hash, r.title, r.prdMarkdown, profile ?? null]);
    return { view: { ...result.view, hash }, profile };
  }

  private profile(result: Result): NativeProfile | undefined {
    const { view, checks, requirement } = result;
    if (!checks || !this.repo || !this.baseline || !view.module) return;
    return {
      version: nativeVersion,
      module: view.module,
      mode: "review",
      repo: this.repo,
      ...this.baseline,
      requirement,
      ...checks,
    };
  }

  private archive(file: string, value: unknown) {
    const path = join(this.directory!, file);
    if (realpathSync(this.directory!) !== this.directory) throw Error("archive changed");
    const bytes = JSON.stringify(value, null, 2) + "\n";
    if (!existsSync(path)) writeFileSync(path, bytes, { flag: "wx", mode: 0o600 });
    if (!lstatSync(path).isFile() || readFileSync(path, "utf8") !== bytes) throw Error("archive mismatch");
  }

  private saved(hash: string, profile: NativeProfile) {
    if (realpathSync(this.directory!) !== this.directory) throw Error("archive changed");
    const path = join(this.directory!, hash + ".result.json");
    if (!existsSync(path)) return;
    if (!lstatSync(path).isFile()) throw Error("invalid receipt");
    const receipt = JSON.parse(readFileSync(path, "utf8"));
    const id = digest(profile),
      file = id + ".json";
    if (
      receipt.hash !== hash ||
      receipt.profile !== id ||
      receipt.digest !== digest([hash, id, receipt.regression, receipt.methods]) ||
      !Number.isSafeInteger(receipt.regression) ||
      receipt.regression < 1 ||
      !/^[0-9a-f]{64}$/.test(receipt.methods) ||
      !lstatSync(join(this.directory!, file)).isFile() ||
      digest(JSON.parse(readFileSync(join(this.directory!, file), "utf8"))) !== id
    )
      throw Error("archive mismatch");
    return {
      file: "native-intake/" + file,
      profile: id,
      regression: receipt.regression as number,
      head: profile.head,
      tree: profile.tree,
    };
  }

  private current() {
    try {
      return !!this.repo && digest(this.ports.snapshot(this.repo)) === digest(this.baseline);
    } catch {
      return false;
    }
  }

  // One checkout comparison per listing even if many requirements have a receipt.
  listing() {
    let current: boolean | undefined;
    return (r: RequirementRecord) => this.view(r, () => (current ??= this.current()));
  }

  view(r: RequirementRecord, current = () => this.current()) {
    try {
      const { view, profile } = this.selected(r);
      let prepared: Prepared | undefined;
      try {
        if (profile) prepared = this.saved(view.hash, profile);
      } catch {
        return { ...view, enabled: false, problem: "归档配置或预检记录已损坏，请研发复核。" };
      }
      if (prepared && !current())
        return { ...view, enabled: false, problem: "工程基线已变化，旧预检记录失效。请重新登记工程。" };
      return { ...view, enabled: !!profile, prepared, running: this.running?.key === view.hash };
    } catch {
      return undefined;
    }
  }

  private choose(id: string, revision: number, hash: string) {
    const r = this.store.getRequirement(id);
    if (!r || revision !== r.revision) throw new DeliveryError("需求版本已变化，请刷新");
    const { view, profile } = this.selected(r);
    if (!profile || view.hash !== hash || !this.repo || this.controller.signal.aborted)
      throw new DeliveryError("验收范围或工程配置不可用，请刷新");
    if (!this.current()) throw new DeliveryError("工程基线有变化，请重新登记");
    return { r, profile };
  }

  async run(id: string, body: Record<string, unknown>) {
    if (
      !body ||
      !Number.isSafeInteger(body.revision) ||
      typeof body.hash !== "string" ||
      !/^[0-9a-f]{64}$/.test(body.hash) ||
      Object.keys(body).some((k) => !["revision", "hash"].includes(k))
    )
      throw new DeliveryError("请指定当前版本及计划摘要", 400);
    const revision = Number(body.revision),
      hash = body.hash;
    if (this.running) {
      if (this.running.key === hash && this.running.id === id && this.running.revision === revision)
        return this.running.task;
      throw new DeliveryError("已有原版验收正在执行，请稍后重试");
    }
    const task = this.check(id, revision, hash);
    this.running = { id, revision, key: hash, task };
    try {
      return await task;
    } finally {
      this.running = undefined;
    }
  }

  private async check(id: string, revision: number, hash: string) {
    try {
      const { profile } = this.choose(id, revision, hash);
      const old = this.saved(hash, profile);
      if (old) return old;
      const report = await this.ports.verify(
        { stage: "plan", profile, privatePaths: [...this.hidden, this.directory!] },
        this.controller.signal
      );
      const { r } = this.choose(id, revision, hash);
      if (
        report.error ||
        report.head !== profile.head ||
        report.tree !== profile.tree ||
        report.check?.status !== "pass" ||
        report.check.issues.length ||
        !report.check.regression ||
        !Number.isSafeInteger(report.check.regression) ||
        report.check.regression < 1 ||
        !report.check.independentMethods ||
        !/^[0-9a-f]{64}$/.test(report.check.independentMethods)
      )
        throw new DeliveryError("原版预检未通过，请核对回归基线、预期失败与保留行为。");
      const { regression, independentMethods: methods } = report.check;
      const key = digest(profile);
      this.archive(key + ".json", profile);
      this.archive(hash + ".result.json", {
        hash,
        profile: key,
        regression,
        methods,
        digest: digest([hash, key, regression, methods]),
      });
      const ready = this.saved(hash, profile)!;
      this.store.tasks.record(r, "native_intake_preflight", "原版预检通过，等待独立登记 · " + key);
      return ready;
    } catch (e) {
      if (e instanceof DeliveryError) throw e;
      throw new DeliveryError("预检环境或归档发生变化，请研发核对。");
    }
  }
}
