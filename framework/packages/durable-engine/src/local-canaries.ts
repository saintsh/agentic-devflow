import type { DatabaseSync } from "node:sqlite";
import {
  LocalCanaryCommandSchema,
  type LocalCanaryCommand,
  type LocalCanaryState,
  type LocalCanaryView,
  type LocalCanaryPlan,
  type LocalCanaryPolicy,
  type CanaryRecord,
  type CanaryDecision,
  type PublicationManifest,
} from "@client-agent-os/core-types";
import { digest } from "@client-agent-os/verifier-engine";
import type { TaskQueue } from "./task-queue.js";
import type { Publications } from "./publications.js";
import { DeliveryError } from "./delivery.js";

type Decide = (
  plan: LocalCanaryPlan,
  before: LocalCanaryState | undefined,
  command: LocalCanaryCommand
) => CanaryDecision;
type Entry = { record: CanaryRecord; hash: string };

// Build the subject only from the current, revalidated, immutable M5.1 history.
export class LocalCanaries {
  constructor(private db: DatabaseSync, private tasks: TaskQueue, private publications: Publications) {
    db.exec(`CREATE TABLE IF NOT EXISTS local_canary_events(
      seq INTEGER PRIMARY KEY, release TEXT NOT NULL, task TEXT NOT NULL, request TEXT NOT NULL,
      previous TEXT NOT NULL, alert TEXT UNIQUE, payload TEXT NOT NULL, hash TEXT NOT NULL,
      UNIQUE(task,request), UNIQUE(task,previous));
    CREATE INDEX IF NOT EXISTS canary_release ON local_canary_events(release,seq);
    CREATE TRIGGER IF NOT EXISTS local_canary_no_update BEFORE UPDATE ON local_canary_events
      BEGIN SELECT RAISE(ABORT,'immutable local canary'); END;
    CREATE TRIGGER IF NOT EXISTS local_canary_no_delete BEFORE DELETE ON local_canary_events
      BEGIN SELECT RAISE(ABORT,'immutable local canary'); END;`);
  }
  private plan(m: PublicationManifest, policy: LocalCanaryPolicy): LocalCanaryPlan {
    const { task, conflicts, manifestHash } = this.publications.view(m);
    if (
      !task ||
      task.status !== "completed" ||
      !task.receiptHash ||
      !task.decision?.approved ||
      conflicts.length ||
      task.receipts.length !== 2 ||
      m.destination !== "reference-local-rehearsal" ||
      task.receipts.some(
        (r, i) =>
          r.outcome !== "verified-locally" ||
          r.platform !== m.packages[i]?.platform ||
          r.artifactSha256 !== m.packages[i]?.artifactSha256 ||
          r.manifestHash !== manifestHash
      )
    )
      throw new DeliveryError("灰度演练需要当前版本已完成的双端本地回执");
    const { receiptHash, ...finished } = task;
    if (digest(finished) !== receiptHash) throw new DeliveryError("发布回执摘要不一致");
    return {
      schemaVersion: "m5.local-canary.v1",
      audience: "synthetic",
      bucketsPerPlatform: 10000,
      releaseId: m.releaseId,
      version: m.version,
      appVersion: m.appVersion,
      buildId: m.buildId,
      taskId: task.id,
      manifestHash,
      receiptHash,
      policy,
      packages: m.packages.map(({ platform, channel, artifactSha256 }) => ({ platform, channel, artifactSha256 })),
      readyForRelease: false,
      released: false,
    };
  }
  history(release: string): Entry[] {
    const previous = new Map<string, string>();
    return this.db
      .prepare("SELECT * FROM local_canary_events WHERE release=? ORDER BY seq")
      .all(release)
      .map((row) => {
        try {
          const record = JSON.parse(String(row.payload)) as CanaryRecord;
          const { command, decision, plan } = record;
          const hash = digest(record);
          if (
            hash !== row.hash ||
            command.taskId !== row.task ||
            command.requestId !== row.request ||
            (previous.get(command.taskId) ?? null) !== command.expectedHead ||
            row.previous !== (command.expectedHead ?? "") ||
            row.alert !== (decision.effect === "pause" ? decision.state.incidentId : null) ||
            (command.action === "start" ? plan?.releaseId !== release || digest(plan) !== command.planHash : !!plan) ||
            digest(LocalCanaryCommandSchema.parse(command)) !== digest(command)
          )
            throw Error();
          previous.set(command.taskId, hash);
          return { record, hash };
        } catch {
          throw new DeliveryError("灰度历史或回执链已损坏");
        }
      });
  }

  // Re-evaluate the frozen inputs before trusting state or deduplicating a retry.
  private replay(m: PublicationManifest, policy: LocalCanaryPolicy, decide: Decide) {
    const plan = this.plan(m, policy);
    const planHash = digest(plan);
    const view: LocalCanaryView = { plan, planHash, head: null, timeline: [] };
    const entries = this.history(m.releaseId).filter((e) => e.record.command.taskId === plan.taskId);
    for (const { record, hash } of entries) {
      const { command, actor, at, decision } = record;
      if (
        command.planHash !== planHash ||
        command.receiptHash !== plan.receiptHash ||
        digest(decide(plan, view.state, command)) !== digest(decision)
      )
        throw new DeliveryError("策略、发布回执或灰度决策已变化");
      const { stage, windows, incidentId } = decision.state;
      view.timeline.push({
        requestId: command.requestId,
        hash,
        actor,
        at,
        effect: decision.effect,
        stage,
        windows,
        incidentId: command.action === "resume" ? command.incidentId : incidentId,
        reason:
          "reason" in command
            ? command.reason
            : command.action === "observe"
            ? decision.state.last?.readings
                .flatMap((r) => [...r.breaches, ...r.missing].map((c) => r.platform + " " + c))
                .join(" · ") || undefined
            : undefined,
      });
      view.head = hash;
      view.state = decision.state;
    }
    return { view, entries };
  }
  view(m: PublicationManifest, policy: LocalCanaryPolicy, decide: Decide) {
    return this.replay(m, policy, decide).view;
  }
  apply(command: LocalCanaryCommand, current: () => PublicationManifest, policy: LocalCanaryPolicy, decide: Decide) {
    return this.tasks.transaction(() => {
      const m = current();
      const { view, entries } = this.replay(m, policy, decide);
      const { taskId, receiptHash, requestId, expectedHead } = command;
      if (view.plan.taskId !== taskId || view.plan.receiptHash !== receiptHash || view.planHash !== command.planHash)
        throw new DeliveryError("灰度目标或发布回执已失效");
      const duplicate = entries.find((e) => e.record.command.requestId === requestId);
      if (duplicate) {
        if (digest(duplicate.record.command) !== digest(command) || duplicate.record.actor !== this.tasks.actor)
          throw new DeliveryError("同一请求编号不能更改内容或操作者");
        return view;
      }
      if (expectedHead !== view.head) throw new DeliveryError("灰度进度已变化，请刷新后核对");
      let decision: CanaryDecision;
      try {
        decision = decide(view.plan, view.state, command);
      } catch (e) {
        throw new DeliveryError(e instanceof Error ? e.message : "不允许的灰度决策");
      }
      const record: CanaryRecord = {
        command,
        decision,
        actor: this.tasks.actor,
        at: new Date().toISOString(),
        ...(command.action === "start" ? { plan: view.plan } : {}),
      };
      const alert = decision.effect === "pause" ? decision.state.incidentId! : null;
      this.db
        .prepare(
          "INSERT INTO local_canary_events(release,task,request,previous,alert,payload,hash) VALUES(?,?,?,?,?,?,?)"
        )
        .run(m.releaseId, taskId, requestId, expectedHead ?? "", alert, JSON.stringify(record), digest(record));
      // Only transition events go to each member's activity feed. Raw observations remain in the journal.
      if (!["hold", "still-paused", "healthy"].includes(decision.effect)) {
        for (const member of m.members)
          this.tasks.record(
            member,
            "local_canary_" + decision.effect,
            m.version + " · 灰度演练 " + decision.state.stage + "% · " + (alert ?? taskId),
            undefined,
            member.candidateId
          );
      }
      return this.view(m, policy, decide);
    });
  }
}
