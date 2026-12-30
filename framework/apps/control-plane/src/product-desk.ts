import { existsSync, mkdirSync, readFileSync, realpathSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  deliveryVerdict,
  DeliveryGoalSchema,
  ProductRequestSchema,
  type ProductStatus,
  type DeliveryGoal,
} from "@client-agent-os/core-types";
import { digest } from "@client-agent-os/verifier-engine";
import { DeliveryError } from "@client-agent-os/durable-engine";
import { runProduct, type ProductHost } from "./product-pipeline.js";
import { featurePin } from "./product-feature.js";
import { productId } from "./product-contract.js";

const now = () => new Date().toISOString();
const write = (path: string, record: unknown) =>
  writeFileSync(path, JSON.stringify(record, null, 2) + "\n", { flag: "wx", mode: 0o600 });
type Catalog = { pins: string[]; goal: DeliveryGoal };
export function scoreProductBatch(catalog: Catalog, rows: ProductStatus[]) {
  const { pins, goal } = catalog;
  if (
    !pins.length ||
    new Set(pins).size !== pins.length ||
    new Set(rows.map((r) => r.id)).size !== rows.length ||
    rows.some((r) => !pins.some((pin) => r.id === "prd-" + pin.slice(0, 24)))
  )
    throw Error("交付批次不匹配");
  const complete = rows.length === pins.length && rows.every((r) => r.status !== "running" && r.finish);
  const delivered = rows.filter(
    (r) => r.status === "delivered" && r.recovered && r.codingCalls === 1 && r.receipt && r.contract,
  );
  const first = delivered.filter((r) => r.turns === 2 && r.calibrated === false);
  const tokens = complete && rows.every((r) => r.tokens !== null) ? rows.reduce((s, r) => s + r.tokens!, 0) : null;
  const ms = complete
    ? Math.max(...rows.map((r) => Date.parse(r.finish!))) - Math.min(...rows.map((r) => Date.parse(r.start)))
    : null;
  const verdict = ms === null ? null : deliveryVerdict(goal, pins.length, first.length, ms, tokens);
  return { planned: pins.length, delivered: delivered.length, first: first.length, tokens, ms, verdict };
}

// Deliberately local and opt-in. A ticket can launch once and can only consume
// a product hash in the operator's frozen set. No raw profile import route.
export class ProductDesk {
  private rows = new Map<string, ProductStatus>();
  private tasks = new Set<Promise<void>>();
  private catalog: Catalog;
  private pin: string;
  private closing = false;
  constructor(
    private host: ProductHost,
    catalog: Catalog,
  ) {
    this.catalog = { pins: [...catalog.pins], goal: DeliveryGoalSchema.parse(catalog.goal) };
    if (
      (host.feature &&
        (host.challenge ||
          catalog.pins.length !== 1 ||
          catalog.pins[0] !== host.feature.request ||
          featurePin(host, host.feature) !== host.feature.pin)) ||
      (host.challenge && (!host.inspection || !/^[0-9a-f]{64}$/.test(host.challenge.pin))) ||
      !catalog.pins.length ||
      catalog.pins.length > 100 ||
      !catalog.pins.every((p) => /^[0-9a-f]{64}$/.test(p)) ||
      new Set(catalog.pins.map((p) => p.slice(0, 24))).size !== catalog.pins.length ||
      realpathSync(host.root) !== host.root ||
      realpathSync(host.repo) !== host.repo ||
      host.root.startsWith(host.repo + "/") ||
      host.root === host.repo
    )
      throw Error("冻结目录或输入无效");
    this.pin = digest([
      this.catalog,
      host.snapshot,
      host.runtime,
      ...(host.inspection ? [host.inspection] : []),
      ...(host.challenge ? [host.challenge.pin] : []),
      ...(host.feature ? [host.feature.pin] : []),
    ]);
    for (const hash of catalog.pins) {
      const id = "prd-" + hash.slice(0, 24),
        dir = join(host.root, id);
      if (!existsSync(dir)) continue;
      const read = (key: string) => JSON.parse(readFileSync(join(dir, key + ".json"), "utf8"));
      if (realpathSync(dir) !== dir || digest(read("request")) !== hash) throw Error("需求登记已变化");
      const { state, pin, stamp } = read("state");
      if (state.id !== id || pin !== this.pin || digest([pin, state]) !== stamp) throw Error("交付状态不一致");
      if (state.status === "running")
        Object.assign(state, {
          status: "interrupted",
          reason: "运行曾中断，保留原始证据，未自动重派。",
          tokens: null,
          finish: now(),
        });
      this.rows.set(id, state);
    }
  }
  view() {
    const rows = [...this.rows.values()].map((x) => structuredClone(x));
    return { pin: this.pin, goal: this.catalog.goal, rows, ...scoreProductBatch(this.catalog, rows) };
  }
  submit(value: unknown) {
    const parsed = ProductRequestSchema.safeParse(value);
    if (!parsed.success) throw new DeliveryError("仅接收标题和产品描述，请检查长度和内容。", 400);
    const request = parsed.data,
      id = productId(request),
      dir = join(this.host.root, id);
    if (!this.catalog.pins.includes(digest(request))) throw new DeliveryError("该需求尚未获得本地试点授权。", 403);
    if (this.closing) throw new DeliveryError("工作台正在停止。", 409);
    if (this.rows.has(id)) return this.view();
    if (existsSync(dir)) throw new DeliveryError("此任务已有运行记录。", 409);
    mkdirSync(dir, { mode: 0o700 });
    const save = (name: string, value: unknown) => write(join(dir, name + ".json"), value);
    save("request", request);
    const state: ProductStatus = {
      id,
      title: request.title,
      stage: "received",
      status: "running",
      turns: 0,
      codingCalls: 0,
      start: now(),
      tokens: 0,
    };
    this.rows.set(id, state);
    const update = (values: Partial<ProductStatus>) => {
      Object.assign(state, values);
      if (state.status !== "running" && !state.finish) state.finish = now();
      const tmp = join(dir, "state.new");
      write(tmp, { state, pin: this.pin, stamp: digest([this.pin, state]) });
      renameSync(tmp, join(dir, "state.json"));
    };
    update({});
    const task = runProduct(this.host, { dir, save, state, request, update }).catch((e) => {
      const detail = e instanceof Error ? e.message : "unknown";
      if (state.finish) return;
      save("stop", {
        stage: state.stage,
        code: e?.name ?? "unknown",
        message: detail.replace(/eyJ[\w.-]+/g, "[redacted]").slice(0, 480),
      });
      update({
        status: "blocked",
        reason:
          detail === "manual-admission"
            ? "该需求需要人工审核，已停止自动派发。"
            : detail === "qualification-blocked"
              ? "未证明原行为、目标行为或回归对照，已阻断编码。"
              : "本阶段证据不完整，未继续执行。",
      });
    });
    this.tasks.add(task);
    void task.then(
      () => this.tasks.delete(task),
      () => {
        this.tasks.delete(task);
        state.status = "interrupted";
        state.finish = now();
        state.tokens = null;
      },
    );
    return this.view();
  }
  async drain() {
    this.closing = true;
    await Promise.allSettled(this.tasks);
  }
}
