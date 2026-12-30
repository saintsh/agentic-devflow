import { LocalCanaries } from "./local-canaries.js";
import { Publications } from "./publications.js";
import { ReleaseRuntime } from "./release-runtime.js";
import { ReleaseBuilds } from "./release-builds.js";
import { randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import {
  ReleaseReceiptSchema,
  type ReleaseItem,
  type ReleaseTicket,
  type ReleaseReceipt,
  type ReleaseRequest,
  type NativeManifest,
} from "@client-agent-os/core-types";
import { checkSignature, digest, nativeKeyId, sha256 } from "@client-agent-os/verifier-engine";
import { DeliveryError } from "./delivery.js";
import type { TaskQueue } from "./task-queue.js";

export function planScope(planned: ReleaseItem[], include: string[]) {
  const byId = new Map(planned.map((m) => [m.reqId, m]));
  const selected = new Set(include);
  if (
    byId.size !== planned.length ||
    !include.length ||
    selected.size !== include.length ||
    include.some((k) => !byId.has(k))
  )
    throw new DeliveryError("版本成员无效或重复");
  const conflicts: string[] = [],
    paths = new Map<string, string>(),
    ordered: ReleaseItem[] = [];
  const remaining = planned.filter((m) => selected.has(m.reqId));
  const done = new Set<string>();
  for (const member of remaining) {
    for (const dep of member.dependsOn) if (!selected.has(dep)) conflicts.push(member.reqId + " 缺少依赖 " + dep);
    for (const file of member.files) {
      const key = file.toLowerCase(),
        prior = paths.get(key);
      if (prior) conflicts.push(prior + " 与 " + member.reqId + " 同时修改 " + file);
      paths.set(key, member.reqId);
    }
  }
  // Stable dependency order. Only independent frontiers may enter the worker pool together.
  const waves: string[][] = [];
  while (remaining.length) {
    const ready = remaining
      .filter((m) => m.dependsOn.every((dep) => done.has(dep)))
      .sort((a, b) => a.priority.localeCompare(b.priority) || a.reqId.localeCompare(b.reqId));
    if (!ready.length) {
      if (!conflicts.length) conflicts.push("需求依赖成环");
      break;
    }
    waves.push(ready.map((r) => r.reqId));
    for (const r of ready) {
      remaining.splice(remaining.indexOf(r), 1);
      done.add(r.reqId);
      ordered.push(r);
    }
  }
  return { ordered, conflicts, waves, deferred: planned.filter((r) => !selected.has(r.reqId)).map((r) => r.reqId) };
}

export function mergedPatch(manifests: NativeManifest[]) {
  return manifests.map((m) => (m.patch.endsWith("\n") ? m.patch : m.patch + "\n")).join("");
}

export function assertMembers(ticket: ReleaseTicket, manifests: NativeManifest[]) {
  const scope = planScope(ticket.planned, ticket.included);
  if (
    scope.conflicts.length ||
    ticket.conflicts.length ||
    manifests.length !== ticket.included.length ||
    digest(scope.deferred) !== digest(ticket.deferred) ||
    sha256(mergedPatch(manifests)) !== ticket.patch
  )
    throw new DeliveryError("版本清单与合并范围不符");
  for (const [i, m] of manifests.entries()) {
    const item = scope.ordered[i]!,
      p = m.receipt.proof,
      s = p.ticket.subject;
    if (
      item.reqId !== ticket.included[i] ||
      item.reqId !== m.reqId ||
      item.module !== s.module ||
      item.revision !== m.revision ||
      item.manifestHash !== m.manifestHash ||
      item.candidateId !== m.candidateId ||
      item.profile !== s.profile ||
      item.blocked ||
      item.policy !== s.policy ||
      s.head !== ticket.head ||
      s.tree !== ticket.tree ||
      p.baseline !== ticket.baseline ||
      s.patch !== sha256(m.patch) ||
      !!s.flowRebuild || digest(item.files) !== digest([p.files.source, p.files.test])
    )
      throw new DeliveryError("候选、需求、文件或共同基线已变化");
  }
}

export type ReleaseAttempt = { ticket: ReleaseTicket; claimedAt?: string; receipt?: ReleaseReceipt };
type Freeze = Extract<ReleaseRequest, { action: "freeze" }>;
export class NativeReleases {
  readonly builds: ReleaseBuilds;
  readonly publications: Publications;
  readonly canaries: LocalCanaries;
  readonly runtime: ReleaseRuntime;
  constructor(private db: DatabaseSync, private tasks: TaskQueue) {
    this.builds = new ReleaseBuilds(db, tasks);
    this.publications = new Publications(db, tasks);
    this.canaries = new LocalCanaries(db, tasks, this.publications);
    this.runtime = new ReleaseRuntime(db, tasks);
    db.exec(`CREATE TABLE IF NOT EXISTS release_rounds (
   seq INTEGER PRIMARY KEY, version TEXT NOT NULL, id TEXT NOT NULL UNIQUE, request TEXT NOT NULL UNIQUE,
   fingerprint TEXT NOT NULL, ticket TEXT NOT NULL, hash TEXT NOT NULL);
 CREATE INDEX IF NOT EXISTS releases_by_version ON release_rounds(version,seq);
 CREATE TABLE IF NOT EXISTS release_claims(id TEXT PRIMARY KEY, claimedAt TEXT NOT NULL, signature TEXT NOT NULL);
 CREATE TABLE IF NOT EXISTS release_receipts(id TEXT PRIMARY KEY, receipt TEXT NOT NULL);`);
    for (const table of ["release_rounds", "release_receipts", "release_claims"])
      for (const action of ["UPDATE", "DELETE"])
        db.exec(
          `CREATE TRIGGER IF NOT EXISTS ` +
            table +
            "_" +
            action +
            " BEFORE " +
            action +
            " ON " +
            table +
            " BEGIN SELECT RAISE(ABORT,'immutable version history'); END;"
        );
  }
  private read(row?: Record<string, unknown>): ReleaseAttempt | undefined {
    if (!row) return;
    const ticket = JSON.parse(String(row.ticket)) as ReleaseTicket;
    if (digest(ticket) !== row.hash || ticket.id !== row.id || ticket.version !== row.version)
      throw new DeliveryError("封版历史损坏");
    return {
      ticket,
      claimedAt: row.claimedAt ? String(row.claimedAt) : undefined,
      receipt: row.receipt ? ReleaseReceiptSchema.parse(JSON.parse(String(row.receipt))) : undefined,
    };
  }
  versions() {
    return this.db
      .prepare("SELECT DISTINCT version FROM release_rounds")
      .all()
      .map((row) => String(row.version));
  }
  history(version: string) {
    return this.db
      .prepare(
        "SELECT r.*,c.claimedAt,e.receipt FROM release_rounds r LEFT JOIN release_claims c ON c.id=r.id LEFT JOIN release_receipts e ON e.id=r.id WHERE version=? ORDER BY seq DESC"
      )
      .all(version)
      .map((row) => this.read(row)!);
  }
  find(id: string) {
    const round = this.read(
      this.db
        .prepare(
          "SELECT r.*,c.claimedAt,e.receipt FROM release_rounds r LEFT JOIN release_claims c ON c.id=r.id LEFT JOIN release_receipts e ON e.id=r.id WHERE r.id=?"
        )
        .get(id)
    );
    if (!round) throw new DeliveryError("未找到版本轮次", 404);
    return round;
  }
  freeze(
    input: Freeze,
    make: () => Pick<
      ReleaseTicket,
      "planned" | "included" | "config" | "head" | "tree" | "baseline" | "keyId" | "patch" | "probes" | "deferred"
    >
  ) {
    return this.tasks.transaction(() => {
      const fingerprint = digest([input, this.tasks.actor]);
      const old = this.db.prepare("SELECT * FROM release_rounds WHERE request=?").get(input.requestId);
      if (old) {
        if (old.fingerprint !== fingerprint) throw new DeliveryError("封版请求号已使用");
        return this.find(String(old.id)).ticket;
      }
      const previous = this.runtime.position(input.version).id;
      if (input.previous !== previous) throw new DeliveryError("封版轮次已变化");
      const ticket: ReleaseTicket = {
        schemaVersion: "m3.integration.v1",
        id: "rc-" + randomUUID(),
        actor: this.tasks.actor,
        version: input.version,
        previous,
        channel: "internal",
        requestId: input.requestId,
        snapshot: input.snapshot,
        at: new Date().toISOString(),
        reason: input.reason,
        rollback: input.rollback,
        conflicts: [],
        ...make(),
      };
      const scope = planScope(ticket.planned, input.include);
      if (
        scope.conflicts.length ||
        digest(scope.ordered.map((r) => r.reqId)) !== digest(ticket.included) ||
        digest(scope.deferred) !== digest(ticket.deferred)
      )
        throw new DeliveryError("封版成员或顺延范围错误");
      this.db
        .prepare("INSERT INTO release_rounds(version,id,request,fingerprint,ticket,hash) VALUES(?,?,?,?,?,?)")
        .run(ticket.version, ticket.id, ticket.requestId, fingerprint, JSON.stringify(ticket), digest(ticket));
      this.runtime.freeze(ticket);
      for (const item of ticket.planned)
        this.tasks.record(
          item,
          "version_frozen",
          ticket.version + " · " + (ticket.included.includes(item.reqId) ? "纳入" : "顺延"),
          undefined,
          item.candidateId
        );
      return ticket;
    });
  }
  claim(id: string, signature: string, key: string, current: (t: ReleaseTicket) => void) {
    return this.tasks.transaction(() => {
      const record = this.find(id),
        ticket = record.ticket;
      this.runtime.current(ticket);
      if (record.receipt || record.claimedAt || nativeKeyId(key) !== ticket.keyId)
        throw new DeliveryError("集成轮次已领取、失效或签名者不匹配");
      try {
        checkSignature(key, { action: "claim", ticket: digest(ticket) }, signature);
      } catch {
        throw new DeliveryError("集成领取签名无效");
      }
      current(ticket);
      const claimedAt = new Date().toISOString();
      this.db.prepare("INSERT INTO release_claims VALUES(?,?,?)").run(id, claimedAt, signature);
      return { id, claimedAt };
    });
  }
  receive(id: string, raw: unknown, check: (t: ReleaseTicket, receipt: ReleaseReceipt) => void) {
    const receipt = ReleaseReceiptSchema.parse(raw);
    return this.tasks.transaction(() => {
      const prior = this.find(id),
        t = prior.ticket;
      this.runtime.current(t);
      if (!prior.claimedAt || Date.parse(receipt.proof.finishedAt) < Date.parse(prior.claimedAt))
        throw new DeliveryError("缺少本轮执行签收或回执时间错误");
      if (prior.receipt && digest(prior.receipt) !== digest(receipt)) throw new DeliveryError("该轮已签收其他结果");
      check(t, receipt);
      if (!prior.receipt) {
        this.db.prepare("INSERT INTO release_receipts VALUES(?,?)").run(id, JSON.stringify(receipt));
        for (const m of t.planned.filter((m) => t.included.includes(m.reqId)))
          this.tasks.record(
            m,
            "version_regression",
            t.version + " · " + receipt.proof.status,
            undefined,
            m.candidateId
          );
      }
      return { id, hash: digest(receipt), status: receipt.proof.status };
    });
  }
}
export function checkReleaseSignature(t: ReleaseTicket, r: ReleaseReceipt, key: string) {
  const { proof: p } = r;
  if (
    digest(t) !== p.ticket ||
    nativeKeyId(key) !== t.keyId ||
    Date.parse(p.finishedAt) < Date.parse(t.at) ||
    Date.parse(p.finishedAt) > Date.now()
  )
    throw new DeliveryError("版本回执已过期或错绑");
  try {
    checkSignature(key, p, r.signature);
  } catch {
    throw new DeliveryError("无效的集成签名");
  }
  if (
    p.status === "verified" &&
    (p.ios.fingerprint !== p.fingerprint ||
      p.android.fingerprint !== p.fingerprint ||
      p.ios.sha256 === p.android.sha256 ||
      p.treeHash === t.baseline ||
      digest(p.probes.map((v) => v.id)) !== digest(t.probes) ||
      digest(p.members.map((v) => v.manifestHash)) !==
        digest(t.included.map((id) => t.planned.find((m) => m.reqId === id)?.manifestHash)))
  )
    throw new DeliveryError("版本回执缺少成员、组合用例或双端产物");
}
