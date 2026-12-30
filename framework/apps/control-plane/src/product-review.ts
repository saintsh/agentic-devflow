import { DatabaseSync } from "node:sqlite";
import { chmodSync, lstatSync, realpathSync, existsSync } from "node:fs";
import { dirname } from "node:path";
import {
  ProductDecisionSchema,
  productRoles,
  type ProductDecision,
  type ProductReviewItem,
  type ProductReviewView,
  type ProductStatus,
  type ProductRole,
  type EnterprisePrincipal,
} from "@client-agent-os/core-types";
import { digest } from "@client-agent-os/verifier-engine";
import { DeliveryError } from "@client-agent-os/durable-engine";
import type { EnterpriseDirectory } from "./enterprise-directory.js";
import { productBinding } from "./product-version.js";
import type { ProductDesk } from "./product-desk.js";
function permit(ok: unknown, reason: string, code = 409): asserts ok {
  if (!ok) throw new DeliveryError(reason, code);
}
type Anchor = { receipt: string; contract: string; evidence: string; revision: number; previous?: string };
type Event = {
  seq: number;
  ticket: string;
  revision: number;
  parent: string;
  subject: string;
  role: ProductRole;
  epoch: number;
  actor: string;
  at: string;
  input: ProductDecision;
  prior: string;
  hash: string;
};
type Identity = Pick<
  EnterpriseDirectory,
  "pin" | "request" | "active" | "require" | "supportsProductReview" | "isolated"
>;
type Source = (row: ProductStatus) => Anchor | undefined;
type Mode = ProductReviewView["mode"];
const valid = (v: string) => /^[a-f0-9]{64}$/.test(v);

export function availableDecisions(
  item: Pick<ProductReviewItem, "phase" | "pending">,
  role: string,
): ProductDecision["action"][] {
  if (item.phase === "question") return role === "requester" ? ["answer"] : [];
  if (item.phase !== "pending") return [];
  if (item.pending[0] === "requester") return role === "requester" ? ["accept", "return"] : [];
  return item.pending.some((r) => r === role) ? ["accept", "return"] : [];
}
// Bind every decision to exactly one PRD, engineering receipt, contract and
// current company directory. A role is never supplied by the HTTP caller.
export class ProductReviewBoard {
  private db: DatabaseSync;
  private pin: string;
  constructor(
    private directory: Identity,
    private module: string,
    path: string,
    private mode: Mode,
    private source: Source,
    private version?: () => NonNullable<ProductReviewView["readiness"]>,
  ) {
    permit(
      directory.supportsProductReview(module) && (!directory.isolated || mode === "isolated"),
      "身份目录与试运行模式不匹配",
    );
    permit(
      realpathSync(dirname(path)) === dirname(path) &&
        (!existsSync(path) ||
          (lstatSync(path).isFile() && lstatSync(path).nlink === 1 && realpathSync(path) === path)),
      "协作目录无效",
    );
    this.pin = digest(["product-review.v1", module, mode, directory.pin]);
    this.db = new DatabaseSync(path);
    chmodSync(path, 0o600);
    try {
      this.db.exec(
        "PRAGMA busy_timeout=3000;CREATE TABLE IF NOT EXISTS board(id INTEGER PRIMARY KEY CHECK(id=1),pin TEXT NOT NULL,head TEXT NOT NULL,seq INTEGER NOT NULL);CREATE TABLE IF NOT EXISTS reviews(seq INTEGER PRIMARY KEY,payload TEXT NOT NULL)",
      );
      this.db.prepare("INSERT OR IGNORE INTO board VALUES(1,?,?,0)").run(this.pin, this.pin);
      this.history();
    } catch (e) {
      this.db.close();
      throw e;
    }
  }
  close() {
    this.db.close();
  }
  private history(): Event[] {
    const meta = this.db.prepare("SELECT * FROM board WHERE id=1").get();
    permit(meta?.pin === this.pin, "协作身份不匹配");
    let last = this.pin,
      seq = 0;
    const rows = this.db
      .prepare("SELECT seq,payload FROM reviews ORDER BY seq")
      .all()
      .map((r) => {
        const raw = JSON.parse(String(r.payload)) as Event,
          { hash, ...body } = raw;
        permit(
          r.seq === ++seq &&
            body.seq === seq &&
            body.prior === last &&
            digest(body) === hash &&
            body.input.ticket === body.ticket &&
            body.input.subject === body.subject,
          "协作记录损坏",
        );
        last = hash;
        return raw;
      });
    permit(last === meta.head && seq === meta.seq, "协作记录不完整");
    return rows;
  }
  private item(row: ProductStatus, entries: Event[], role: string): ProductReviewItem {
    const history = entries.filter((x) => x.ticket === row.id);
    const latest = history.at(-1);
    const proof = this.source(row);
    if (proof) {
      permit(
        Number.isSafeInteger(proof.revision) &&
          proof.revision >= 1 &&
          [proof.contract, proof.receipt, proof.evidence].every(valid),
        "候选证据未核实",
      );
      permit(
        proof.revision === 1
          ? row.recovered &&
              row.receipt === proof.receipt &&
              row.contract === proof.contract &&
              row.status === "delivered"
          : !!proof.previous &&
              valid(proof.previous) &&
              proof.receipt !== proof.previous &&
              (latest?.revision === proof.revision ||
                (proof.revision === (latest?.revision ?? 1) + 1 &&
                  proof.previous === (latest?.parent ?? row.receipt ?? digest(row)) &&
                  !!row.finish)),
        "当前版本未通过工程验收",
      );
    }
    const revision = proof?.revision ?? 1;
    const subject = digest([this.pin, row.id, row.title, proof ?? [row.status, row.question ?? row.reason ?? ""]]);
    const current = history.filter((e) => e.subject === subject);
    permit(!latest || latest.revision < revision || latest.subject === subject, "审批材料已变化，需登记新修订版");
    const cursor = current.at(-1)?.hash ?? subject;
    const decisions = current.map((e) => ({
      actor: e.actor,
      at: e.at,
      role: e.role,
      action: e.input.action,
      note: e.input.note,
      active: this.directory.active(this.module, e.actor, e.role, e.epoch),
    }));
    // A change request remains even if the reporting employee has left.
    const returned = current.find((e) => e.input.action !== "accept");
    const next = returned
      ? {
          id: digest([subject, returned.hash]),
          revision: revision + 1,
          reason: returned.input.note,
          source: returned.role,
        }
      : null;
    const signoff = decisions.findLastIndex((d) => d.active && d.role === "requester" && d.action === "accept");
    let pending = productRoles.filter(
      (r) => !decisions.some((d, i) => i >= signoff && d.active && d.role === r && d.action === "accept"),
    );
    if (pending.includes("requester")) pending = [...productRoles];
    const phase = next
      ? "changes"
      : !proof
        ? row.status === "clarify"
          ? "question"
          : "waiting"
        : pending.length
          ? "pending"
          : "reviewed";
    return {
      ticket: row.id,
      revision,
      subject,
      cursor,
      phase,
      pending,
      decisions,
      next,
      allowed: availableDecisions({ phase, pending }, role),
      ...(proof ? { receipt: proof.receipt, binding: productBinding(row.id, proof) } : {}),
    };
  }
  private summary(rows: ProductStatus[], user: EnterprisePrincipal): ProductReviewView {
    const events = this.history();
    return {
      mode: this.mode,
      module: this.module,
      role: user.role,
      actor: user.id,
      canRelease: false,
      items: rows.map((row) => this.item(row, events, user.role)),
    };
  }
  private submit(rows: ProductStatus[], raw: unknown) {
    const parsed = ProductDecisionSchema.safeParse(raw);
    permit(parsed.success, "仅接受当前回执与明确的走查意见", 400);
    const input = parsed.data,
      actor = this.directory.require(this.module, ...productRoles);
    const row = rows.find((r) => r.id === input.ticket);
    permit(row, "找不到对应需求", 404);
    this.db.exec("BEGIN IMMEDIATE");
    try {
      const events = this.history(),
        state = this.item(row, events, actor.role);
      permit(
        input.subject === state.subject && input.cursor === state.cursor,
        "当前候选或处理进度已变化，请刷新后重新核对",
      );
      permit(state.allowed.includes(input.action), "当前身份或阶段不能执行该操作", 403);
      permit(
        !state.decisions.some((d) => d.active && d.actor === actor.id && d.role !== actor.role),
        "该身份已经处理过该版本",
        403,
      );
      const entry = {
        seq: events.length + 1,
        ticket: row.id,
        revision: state.revision,
        parent: state.receipt ?? row.receipt ?? digest(row),
        subject: state.subject,
        role: actor.role,
        actor: actor.id,
        epoch: actor.epoch,
        at: new Date().toISOString(),
        input,
        prior: events.at(-1)?.hash ?? this.pin,
      };
      const hash = digest(entry);
      this.directory.require(this.module, actor.role);
      this.db.prepare("INSERT INTO reviews VALUES(?,?)").run(entry.seq, JSON.stringify({ ...entry, hash }));
      this.db.prepare("UPDATE board SET seq=?,head=? WHERE id=1").run(entry.seq, hash);
      this.db.exec("COMMIT");
    } catch (e) {
      this.db.exec("ROLLBACK");
      throw e;
    }
  }
  async respond(
    desk: ProductDesk,
    token: string | undefined,
    action: "view" | "register" | "review",
    body?: unknown,
  ) {
    return this.directory.request(this.module, token, async (actor) => {
      this.directory.require(this.module, actor.role);
      if (action === "register") this.directory.require(this.module, "requester");
      const status = action === "register" ? desk.submit(body) : desk.view();
      if (action === "review") this.submit(status.rows, body);
      const team = this.summary(status.rows, actor);
      if (this.version) {
        // A missing archive must invalidate the displayed gate even when a
        // review event has already been committed successfully.
        try {
          const gate = this.version();
          permit(this.mode === gate.kind && !gate.canRelease, "版本环境不匹配");
          team.readiness = gate;
        } catch {
          team.readiness = null;
        }
      }
      this.directory.require(this.module, actor.role);
      return { ...status, team };
    });
  }
  // A laboratory board can demonstrate ordering and revocation but cannot
  // mint any of the release approvals consumed by the runtime gate.
  status(rows: ProductStatus[]) {
    const events = this.history();
    const items = rows.map((r) => this.item(r, events, ""));
    return { mode: this.mode, items, head: events.at(-1)?.hash ?? this.pin };
  }
}
