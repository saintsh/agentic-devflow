import type { ServerResponse } from "node:http";
import { DeliveryError, maxActiveTasks, prepare, type Preparation, type RequirementLifecycleStore, type Task } from "@client-agent-os/durable-engine";

/** Single-service worker. SQLite owns leases, deduplication, recovery, and the replay cursor. */
export class Scheduler {
  private running = new Set<Promise<void>>();
  private timer?: NodeJS.Timeout;
  private closed = false;
  private stopping = new AbortController();
  private clients = new Map<ServerResponse, number>();
  /** Last scheduler tick, exposed to the workbench as the worker heartbeat. */
  lastTick = Date.now();

  constructor(private store: RequirementLifecycleStore, private work: (task: Task, signal: AbortSignal) => Promise<unknown>) {}

  start() {
    this.timer = setInterval(() => this.pump(), 500).unref();
    this.pump();
  }

  async stop() {
    this.closed = true;
    this.stopping.abort();
    clearInterval(this.timer);
    for (const client of this.clients.keys()) client.end();
    this.clients.clear();
    await Promise.allSettled(this.running);
  }

  connect(client: ServerResponse, since: number | undefined) {
    this.clients.set(client, since ?? this.store.tasks.cursor);
    client.on("close", () => this.clients.delete(client));
    this.flush();
  }

  broadcast(name: string, payload: unknown) {
    for (const client of this.clients.keys())
      if (!client.destroyed) client.write("event: " + name + "\ndata: " + JSON.stringify(payload) + "\n\n");
  }

  private flush() {
    for (const [client, since] of this.clients) {
      if (client.destroyed || client.writableNeedDrain) continue;
      const events = this.store.tasks.events(since);
      if (!events.length) continue;
      for (const e of events) {
        client.write("id: " + e.seq + "\nevent: lifecycle_event\ndata: " + JSON.stringify(e) + "\n\n");
        this.clients.set(client, e.seq);
      }
      client.write("event: workspace_changed\ndata: {}\n\n");
    }
  }

  pump() {
    if (this.closed) return;
    this.lastTick = Date.now();
    try {
      const jobs = this.store.tasks;
      jobs.recover();
      while (this.running.size < maxActiveTasks) {
        const task = jobs.claim();
        if (!task) break;
        const execution = jobs.execute(task, () => this.run(task));
        this.running.add(execution);
        void execution.catch(err => console.error("Task completion failed", err)).finally(() => this.running.delete(execution));
      }
      this.flush();
    } catch (error) {
      // Leave outstanding leases intact on database contention. Never rerun a writer on an ambiguous error.
      console.error("Scheduler tick failed", error);
    }
  }

  private async run(task: Task) {
    const jobs = this.store.tasks;
    const pulse = setInterval(() => {
      try { if (!jobs.heartbeat(task.jobId, task.lease!)) clearInterval(pulse); }
      catch (error) { console.error("Lease update failed", error); }
    }, 10_000).unref();
    try {
      const r = this.store.getRequirement(task.reqId);
      if (!r) throw new DeliveryError("需求不存在", 404);
      jobs.fence(r);
      const result = task.kind === "preparation" ? await Promise.resolve(prepare(r, task.node as Preparation)) :
        await this.work(task, this.stopping.signal);
      jobs.settle(task, result);
    } catch (error) {
      jobs.settle(task, undefined, error);
    } finally {
      clearInterval(pulse);
      setImmediate(() => this.pump());
    }
  }
}
