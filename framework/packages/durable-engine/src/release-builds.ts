import type { DatabaseSync } from "node:sqlite";
import { randomUUID } from "node:crypto";
import { ReleaseBuildRoundSchema, type ReleaseBuildRound, type ReleaseTicket } from "@client-agent-os/core-types";
import { checkSignature, digest, nativeKeyId, type ReleaseBuildReview } from "@client-agent-os/verifier-engine";
import type { TaskQueue } from "./task-queue.js";
import { DeliveryError } from "./delivery.js";

export type BuildEvent = {
  round: ReleaseBuildRound;
  status: "queued" | "running" | "failed" | "verified";
  at: string;
  review?: ReleaseBuildReview;
};
export const buildAuthorization = (round: ReleaseBuildRound, action: "claim" | "fail") => ({
  action,
  releaseBuild: digest(round),
});
export class ReleaseBuilds {
  constructor(private db: DatabaseSync, private tasks: TaskQueue) {
    db.exec(`CREATE TABLE IF NOT EXISTS release_build_events(
    seq INTEGER PRIMARY KEY, release TEXT NOT NULL, attempt TEXT NOT NULL, status TEXT NOT NULL,
    payload TEXT NOT NULL, hash TEXT NOT NULL, UNIQUE(attempt,status));
   CREATE INDEX IF NOT EXISTS build_by_release ON release_build_events(release,seq);
   CREATE TRIGGER IF NOT EXISTS release_build_no_update BEFORE UPDATE ON release_build_events
   BEGIN SELECT RAISE(ABORT,'immutable release build history'); END;
   CREATE TRIGGER IF NOT EXISTS release_build_no_delete BEFORE DELETE ON release_build_events
   BEGIN SELECT RAISE(ABORT,'immutable release build history'); END;`);
  }
  history(id: string): BuildEvent[] {
    return this.db
      .prepare("SELECT * FROM release_build_events WHERE release=? ORDER BY seq DESC")
      .all(id)
      .map((row) => {
        const event = JSON.parse(String(row.payload)) as BuildEvent;
        if (
          row.hash !== digest(event) ||
          event.round.releaseId !== id ||
          event.round.attemptId !== row.attempt ||
          event.status !== row.status
        )
          throw new DeliveryError("版本构建记录损坏");
        return event;
      });
  }
  private append(t: ReleaseTicket, event: BuildEvent) {
    const { round, status } = event;
    if (
      round.releaseId !== t.id ||
      round.ticketHash !== digest(t) ||
      digest(t.included) !== digest(round.members.map((m) => m.reqId))
    )
      throw new DeliveryError("构建范围与版本不一致");
    this.db
      .prepare("INSERT INTO release_build_events(release,attempt,status,payload,hash) VALUES(?,?,?,?,?)")
      .run(t.id, round.attemptId, status, JSON.stringify(event), digest(event));
    for (const m of round.members)
      this.tasks.record(m, "version_build_" + status, t.version + " · " + round.attemptId, undefined, m.candidateId);
    return event;
  }
  open(t: ReleaseTicket, previousAttemptId: string | null, make: (id: string, at: string) => ReleaseBuildRound) {
    return this.tasks.transaction(() => {
      if ((this.history(t.id)[0]?.round.attemptId ?? null) !== previousAttemptId)
        throw new DeliveryError("版本构建轮次已变化");
      const id = "rb-" + randomUUID(),
        at = new Date().toISOString();
      const round = ReleaseBuildRoundSchema.parse(make(id, at));
      if (round.attemptId !== id || round.issuedAt !== at || round.previousAttemptId !== previousAttemptId)
        throw new DeliveryError("版本构建计划错误");
      return this.append(t, { status: "queued", at, round });
    });
  }
  change(
    t: ReleaseTicket,
    round: ReleaseBuildRound,
    key: string,
    op: "claim" | "fail" | "review",
    current: () => void,
    signature?: string,
    review?: ReleaseBuildReview
  ) {
    return this.tasks.transaction(() => {
      const prior = this.history(t.id)[0];
      if (!prior || digest(prior.round) !== digest(round) || nativeKeyId(key) !== round.keyId)
        throw new DeliveryError("版本构建轮次或签名者已变化");
      current();
      if (op === "review") {
        if (!review || review.receipt.roundHash !== digest(round)) throw new DeliveryError("回执与构建计划不一致");
        if (prior.status === "verified" && digest(prior.review) === digest(review)) return prior;
        if (
          prior.status !== "running" ||
          review.receipt.reports.some((r) => Date.parse(r.builtAt) < Date.parse(prior.at))
        )
          throw new DeliveryError("缺少当前构建执行记录");
        return this.append(t, { round, status: "verified", review, at: new Date().toISOString() });
      }
      if (prior.status !== (op === "claim" ? "queued" : "running")) throw new DeliveryError("版本构建已领取或已结束");
      try {
        checkSignature(key, buildAuthorization(round, op), signature!);
      } catch {
        throw new DeliveryError("执行器签名错误");
      }
      return this.append(t, { round, status: op === "claim" ? "running" : "failed", at: new Date().toISOString() });
    });
  }
}
