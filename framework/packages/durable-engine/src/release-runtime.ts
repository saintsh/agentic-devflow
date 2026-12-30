import { randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import {
  ReleaseDeviceRoundSchema,
  type ReleaseDeviceRound,
  type ReleaseRestore,
  type ReleaseTicket,
} from "@client-agent-os/core-types";
import { digest, type ReleaseDeviceReview, type preflightDevicePackages } from "@client-agent-os/verifier-engine";
import { DeliveryError } from "./delivery.js";
import type { TaskQueue } from "./task-queue.js";

type Activation = {
  kind: "freeze" | "restore" | "changed";
  version: string;
  target: string;
  previous: string | null;
  actor: string;
  at: string;
  nonce: string;
  reason: string;
};
export type RuntimeEvent = {
  round: ReleaseDeviceRound;
  preflight: ReturnType<typeof preflightDevicePackages>;
  review?: ReleaseDeviceReview;
  at: string;
};

// The selected release can move back in time. The activation and device history can only move forward.
export class ReleaseRuntime {
  constructor(private db: DatabaseSync, private tasks: TaskQueue) {
    db.exec(`CREATE TABLE IF NOT EXISTS release_activations (
    seq INTEGER PRIMARY KEY, version TEXT NOT NULL, target TEXT NOT NULL, kind TEXT NOT NULL, payload TEXT NOT NULL,hash TEXT NOT NULL UNIQUE);
   CREATE INDEX IF NOT EXISTS release_positions ON release_activations(version,seq);
   CREATE TABLE IF NOT EXISTS release_device_events (
    seq INTEGER PRIMARY KEY, release TEXT NOT NULL,attempt TEXT NOT NULL,stage TEXT NOT NULL,
    payload TEXT NOT NULL,hash TEXT NOT NULL,UNIQUE(attempt,stage));
   CREATE INDEX IF NOT EXISTS device_by_release ON release_device_events(release,seq);`);
    for (const table of ["release_activations", "release_device_events"])
      for (const action of ["UPDATE", "DELETE"])
        db.exec(
          "CREATE TRIGGER IF NOT EXISTS " +
            table +
            "_" +
            action +
            " BEFORE " +
            action +
            " ON " +
            table +
            " BEGIN SELECT RAISE(ABORT,'immutable release history'); END;"
        );
  }

  position(version: string) {
    const row = this.db
      .prepare("SELECT * FROM release_activations WHERE version=? ORDER BY seq DESC LIMIT 1")
      .get(version);
    if (!row) {
      const id = this.db
        .prepare("SELECT id FROM release_rounds WHERE version=? ORDER BY seq DESC LIMIT 1")
        .get(version)?.id;
      return { id: id ? String(id) : null, activation: digest([version, id ?? null]), invalid: false };
    }
    const event = JSON.parse(String(row.payload)) as Activation;
    if (
      event.version !== version ||
      event.kind !== row.kind ||
      event.target !== row.target ||
      digest(event) !== row.hash
    )
      throw new DeliveryError("版本选择记录损坏");
    return { id: event.target, activation: digest(event), invalid: event.kind === "changed", event };
  }
  private record(version: string, target: string, kind: Activation["kind"], previous: string | null, reason: string) {
    const event: Activation = {
      version,
      target,
      kind,
      previous,
      actor: this.tasks.actor,
      reason,
      at: new Date().toISOString(),
      nonce: randomUUID(),
    };
    this.db
      .prepare("INSERT INTO release_activations(version,target,kind,payload,hash) VALUES(?,?,?,?,?)")
      .run(version, target, kind, JSON.stringify(event), digest(event));
  }
  freeze(ticket: ReleaseTicket) {
    this.record(ticket.version, ticket.id, "freeze", ticket.previous, ticket.reason);
  }
  planChanged(version: string, reqId: string) {
    const p = this.position(version);
    if (p.id && !p.invalid) this.record(version, p.id, "changed", p.id, reqId + " 的版本计划已变化");
  }
  current(t: ReleaseTicket) {
    const p = this.position(t.version);
    if (p.id !== t.id) throw new DeliveryError("旧版本轮次已失效");
    if (p.invalid) throw new DeliveryError("版本范围或验收已变化，需重新封版");
    return p.activation;
  }
  canRestore(version: string, target: string) {
    const since = Number(
      this.db.prepare("SELECT max(seq) n FROM release_activations WHERE version=? AND kind='changed'").get(version)
        ?.n ?? 0
    );
    if (!since) return true;
    return !!this.db
      .prepare("SELECT 1 FROM release_activations WHERE version=? AND target=? AND kind='freeze' AND seq>?")
      .get(version, target, since);
  }
  restore(target: ReleaseTicket, request: ReleaseRestore, verify: () => void) {
    return this.tasks.transaction(() => {
      const p = this.position(target.version);
      if (
        p.invalid ||
        p.id !== request.previous ||
        p.activation !== request.activation ||
        p.id === target.id ||
        !this.canRestore(target.version, target.id)
      )
        throw new DeliveryError("当前版本或目标成员已变化，不能恢复");
      this.record(target.version, target.id, "restore", p.id, request.reason);
      // Only this transaction can see the proposed selection. A failed recheck rolls it back.
      verify();
      for (const m of target.planned)
        this.tasks.record(
          m,
          "version_restored",
          target.version + " · " + target.id + " · " + request.reason,
          undefined,
          m.candidateId
        );
      return this.position(target.version);
    });
  }
  history(release: string): RuntimeEvent[] {
    return this.db
      .prepare("SELECT * FROM release_device_events WHERE release=? ORDER BY seq DESC")
      .all(release)
      .map((row) => {
        const e = JSON.parse(String(row.payload)) as RuntimeEvent;
        if (
          row.hash !== digest(e) ||
          e.round.releaseId !== release ||
          e.round.deviceAttemptId !== row.attempt ||
          row.stage !== (e.review ? "review" : "preflight") ||
          !ReleaseDeviceRoundSchema.safeParse(e.round).success
        )
          throw new DeliveryError("版本验收记录损坏");
        return e;
      });
  }
  private append(t: ReleaseTicket, event: RuntimeEvent) {
    const { round: r, preflight: p, review } = event;
    if (
      r.releaseId !== t.id ||
      r.activation !== this.current(t) ||
      p.deviceAttemptId !== r.deviceAttemptId ||
      p.roundHash !== digest(r) ||
      p.buildReceiptHash !== r.buildReceiptHash ||
      p.runEvidence !== "missing" ||
      p.mode !== "preflight" ||
      p.deviceActions !== 0 ||
      p.readyForQa !== false ||
      p.packages.length !== 2 ||
      r.tasks.some((task, i) => {
        const { size, version, packageVerified, ...actual } = p.packages[i]!;
        return !size || !version || !packageVerified || digest(actual) !== digest(task);
      })
    )
      throw new DeliveryError("预检与本轮任务不一致");
    const stage = review ? "review" : "preflight";
    this.db
      .prepare("INSERT INTO release_device_events(release,attempt,stage,payload,hash) VALUES(?,?,?,?,?)")
      .run(t.id, r.deviceAttemptId, stage, JSON.stringify(event), digest(event));
    for (const m of t.planned.filter((m) => t.included.includes(m.reqId)))
      this.tasks.record(m, "version_device_" + stage, t.version + " · " + r.deviceAttemptId, undefined, m.candidateId);
    return event;
  }
  open(t: ReleaseTicket, round: ReleaseDeviceRound, preflight: RuntimeEvent["preflight"], verify: () => void) {
    return this.tasks.transaction(() => {
      const prior = this.history(t.id)[0];
      if ((prior?.round.deviceAttemptId ?? null) !== round.previousDeviceAttemptId)
        throw new DeliveryError("验收轮次已变化");
      verify();
      return this.append(t, { round, preflight, at: new Date().toISOString() });
    });
  }
  review(t: ReleaseTicket, round: ReleaseDeviceRound, review: ReleaseDeviceReview, verify: () => void) {
    return this.tasks.transaction(() => {
      const prior = this.history(t.id)[0];
      if (
        !prior ||
        round.execution.mode !== "physical" ||
        digest(round) !== digest(prior.round) ||
        digest(round) !== review.receipt.roundHash ||
        this.current(t) !== round.activation
      )
        throw new DeliveryError("版本运行回执已过期或非真机轮次");
      verify();
      if (prior.review) {
        if (digest(prior.review) !== digest(review)) throw new DeliveryError("已签收其他运行结果");
        return prior;
      }
      return this.append(t, { round, preflight: prior.preflight, review, at: new Date().toISOString() });
    });
  }
}
