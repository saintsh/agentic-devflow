import type { DatabaseSync } from "node:sqlite";
import { randomUUID } from "node:crypto";
import {
  PublicationManifestSchema,
  type PublicationArtifact,
  type PublicationCommand,
  type PublicationManifest,
  type PublicationReceipt,
  type PublicationTask,
  type PublicationView,
} from "@client-agent-os/core-types";
import { digest, sha256 } from "@client-agent-os/verifier-engine";
import type { TaskQueue } from "./task-queue.js";
import { DeliveryError } from "./delivery.js";

// A channel cannot accept the same app/build twice, even after reactivation or a new approval.
function slot(m: PublicationManifest, p: PublicationArtifact) {
  return digest([m.destination, p.platform, p.appId, m.buildId]);
}
function acceptance(task: PublicationTask, p: PublicationArtifact, at: string): PublicationReceipt {
  return {
    schemaVersion: "m5.local-receipt.v1",
    taskId: task.id,
    manifestHash: task.manifestHash,
    approvalHash: digest([task.id, task.manifestHash, task.decision]),
    slot: slot(task.manifest, p),
    destination: task.manifest.destination,
    platform: p.platform,
    artifactSha256: p.artifactSha256,
    size: p.size,
    at,
    outcome: "verified-locally",
  };
}
function complete(task: PublicationTask, at: string): PublicationTask {
  const finished = { ...task, status: "completed" as const, completedAt: at };
  return { ...finished, receiptHash: digest(finished) };
}
type Action =
  | { kind: "prepare"; manifest: PublicationManifest }
  | { kind: "approve" | "reject"; reason: string }
  | { kind: "start" }
  | { kind: "android" | "ios"; receipt: PublicationReceipt }
  | { kind: "complete" };
type Event = Action & { id: string; actor: string; at: string; previous: string | null };

function project(t: PublicationTask | undefined, e: Event): PublicationTask {
  if (!t && e.kind === "prepare") {
    const manifest = PublicationManifestSchema.parse(e.manifest);
    return {
      id: e.id,
      manifest,
      manifestHash: digest(manifest),
      status: "pending",
      requested: { actor: e.actor, at: e.at },
      receipts: [],
    };
  }
  if (t && t.status === "pending" && (e.kind === "approve" || e.kind === "reject")) {
    const approved = e.kind === "approve";
    return {
      ...t,
      status: approved ? "approved" : "rejected",
      decision: { actor: e.actor, at: e.at, approved, reason: e.reason },
    };
  }
  if (t && t.status === "approved" && e.kind === "start") return { ...t, status: "running", startedAt: e.at };
  if (t && t.status === "running") {
    const p = t.manifest.packages[t.receipts.length];
    if (
      p &&
      (e.kind === "android" || e.kind === "ios") &&
      e.kind === p.platform &&
      digest(e.receipt) === digest(acceptance(t, p, e.at))
    )
      return { ...t, receipts: [...t.receipts, e.receipt] };
    if (!p && e.kind === "complete") return complete(t, e.at);
  }
  throw new DeliveryError("发布审批顺序或渠道回执不匹配");
}

export class Publications {
  constructor(private db: DatabaseSync, private tasks: TaskQueue) {
    db.exec(`CREATE TABLE IF NOT EXISTS publication_events(
      seq INTEGER PRIMARY KEY, release TEXT NOT NULL, task TEXT NOT NULL, kind TEXT NOT NULL,
      payload TEXT NOT NULL, hash TEXT NOT NULL, slot TEXT UNIQUE, UNIQUE(task,kind));
      CREATE INDEX IF NOT EXISTS publication_release ON publication_events(release,seq);
      CREATE TRIGGER IF NOT EXISTS publication_no_update BEFORE UPDATE ON publication_events
        BEGIN SELECT RAISE(ABORT,'immutable publication history'); END;
      CREATE TRIGGER IF NOT EXISTS publication_no_delete BEFORE DELETE ON publication_events
        BEGIN SELECT RAISE(ABORT,'immutable publication history'); END;`);
  }
  history(release: string) {
    const tasks = new Map<string, PublicationTask>();
    const rows = this.db.prepare("SELECT * FROM publication_events WHERE release=? ORDER BY seq").all(release);
    for (const row of rows) {
      const event = JSON.parse(String(row.payload)) as Event;
      const prior = tasks.get(event.id);
      if (
        row.task !== event.id ||
        row.kind !== event.kind ||
        row.hash !== digest(event) ||
        event.previous !== (prior ? digest(prior) : null) ||
        row.slot !== ("receipt" in event ? event.receipt.slot : null)
      )
        throw new DeliveryError("发布历史损坏");
      const task = project(prior, event);
      if (task.manifest.releaseId !== release) throw new DeliveryError("发布版本不匹配");
      tasks.set(task.id, task);
    }
    return Array.from(tasks.values()).reverse();
  }
  view(manifest: PublicationManifest): PublicationView {
    const manifestHash = digest(manifest);
    const all = this.history(manifest.releaseId);
    const task = all.find((t) => t.manifestHash === manifestHash);
    const history = all.map(({ id, status, manifestHash, requested, receiptHash }) => ({
      id,
      status,
      manifestHash,
      requested,
      receiptHash,
    }));
    const conflicts = manifest.packages.flatMap((p) => {
      const owner = this.db.prepare("SELECT task FROM publication_events WHERE slot=?").get(slot(manifest, p));
      return owner && owner.task !== task?.id ? [p.platform] : [];
    });
    return { manifest, manifestHash, task, history, conflicts };
  }
  private append(action: Action, prior?: PublicationTask, at = new Date().toISOString()) {
    const event: Event = {
      ...action,
      at,
      actor: this.tasks.actor,
      id: prior?.id ?? "pub-" + randomUUID(),
      previous: prior ? digest(prior) : null,
    };
    const next = project(prior, event);
    this.db
      .prepare("INSERT INTO publication_events(release,task,kind,payload,hash,slot) VALUES(?,?,?,?,?,?)")
      .run(
        next.manifest.releaseId,
        next.id,
        action.kind,
        JSON.stringify(event),
        digest(event),
        "receipt" in event ? event.receipt.slot : null
      );
    for (const m of next.manifest.members)
      this.tasks.record(
        m,
        "publication_" + action.kind,
        next.manifest.version + " · 本地演练 · " + next.id,
        undefined,
        m.candidateId
      );
    return next;
  }

  // Each transaction commits one transition. A restart repeats validation and only reads missing packages.
  apply(
    command: PublicationCommand,
    current: () => PublicationManifest,
    read: (m: PublicationManifest, p: PublicationArtifact) => Buffer
  ) {
    const validate = () => {
      const view = this.view(current());
      const { manifest: m, task } = view;
      if (
        view.manifestHash !== command.manifestHash ||
        m.version !== command.version ||
        m.buildId !== command.buildId ||
        m.appVersion !== command.appVersion ||
        m.destination !== command.destination
      )
        throw new DeliveryError("目标版本、构建、渠道或验收证据已变化");
      if (view.conflicts.length) throw new DeliveryError("此构建已有其他渠道回执，禁止重复分发");
      if (command.action !== "prepare" && task?.id !== command.taskId) throw new DeliveryError("发布任务已失效");
      return view;
    };
    let currentTask = this.tasks.transaction(() => {
      const { manifest, task } = validate();
      if (command.action === "prepare") {
        if ((task?.id ?? null) !== command.previousTaskId || (task && task.status !== "rejected"))
          throw new DeliveryError("已创建任务，请刷新后核对");
        return this.append({ kind: "prepare", manifest });
      }
      if (!task) throw new DeliveryError("请先创建发布任务");
      if (command.action !== "execute") return this.append({ kind: command.action, reason: command.reason }, task);
      if (task.status === "approved") return this.append({ kind: "start" }, task);
      if (task.status === "completed" || task.status === "running") return task;
      throw new DeliveryError("本轮演练尚未获批");
    });
    while (currentTask.status === "running") {
      // The local executor has no side effects. Keep large file reads outside BEGIN IMMEDIATE.
      const offset = currentTask.receipts.length;
      const p = currentTask.manifest.packages[offset];
      if (p) {
        const bytes = read(currentTask.manifest, p);
        if (bytes.length !== p.size || sha256(bytes) !== p.artifactSha256)
          throw new DeliveryError("执行时原包校验失败");
      }
      currentTask = this.tasks.transaction((): PublicationTask => {
        const task = validate().task!;
        // Another process may already have recorded this platform or finished the task.
        if (task.status === "completed" || task.receipts.length > offset) return task;
        if (task.status !== "running" || task.receipts.length !== offset) throw new DeliveryError("演练状态已变化");
        if (!p) return this.append({ kind: "complete" }, task);
        const at = new Date().toISOString();
        return this.append({ kind: p.platform, receipt: acceptance(task, p, at) }, task, at);
      });
    }
    return this.view(currentTask.manifest);
  }
}
