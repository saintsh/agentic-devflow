import { DatabaseSync } from "node:sqlite";
import { closeSync, lstatSync, openSync, realpathSync } from "node:fs";
import { resolve } from "node:path";
import {
  KnowledgeActionSchema,
  KnowledgeItemSchema,
  KnowledgePlanSchema,
  type KnowledgeAction,
  type KnowledgeView,
  type KnowledgeQuery,
} from "@client-agent-os/core-types";
import { knowledgeHash, knowledgeState, searchKnowledge, engineeringContext } from "@client-agent-os/context-memory";
import { collectKnowledge, knowledgeFile, type KnowledgeArchive } from "./knowledge-sources.js";

function ensure(value: unknown): asserts value {
  if (!value) throw Error("知识库校验失败或治理操作不适用");
}
type Event = KnowledgeAction & { at: string; revision: number; fingerprint: string; parent: string };
type Control = "paused" | "retired";
function apply(states: Map<string, Control>, event: KnowledgeAction) {
  const before = states.get(event.id);
  if (event.action === "pause") {
    ensure(!before && ["outdated", "regression"].includes(event.reason));
    states.set(event.id, "paused");
  } else if (event.action === "restore") {
    ensure(before === "paused" && event.reason === "rechecked");
    states.delete(event.id);
  } else {
    ensure(before !== "retired" && event.reason === "superseded");
    states.set(event.id, "retired");
  }
}
function open(file: string, write = false) {
  ensure(realpathSync(file) === resolve(file) && lstatSync(file).isFile());
  return new DatabaseSync(file, { readOnly: !write });
}

// A new archive is always explicit. Building a second time cannot silently erase a withdrawal.
export function buildKnowledge(plan: unknown, file: string) {
  const archive = collectKnowledge(plan),
    digest = knowledgeHash(archive);
  closeSync(openSync(file, "wx", 0o600));
  const db = open(file, true);
  try {
    db.exec(
      "BEGIN IMMEDIATE; CREATE TABLE library (digest TEXT PRIMARY KEY, archive TEXT NOT NULL, revision INTEGER NOT NULL, tip TEXT NOT NULL); CREATE TABLE controls (revision INTEGER PRIMARY KEY, event TEXT NOT NULL);"
    );
    db.prepare("INSERT INTO library VALUES (?, ?, 0, ?)").run(digest, JSON.stringify(archive), digest);
    db.exec("COMMIT");
    return { digest, records: archive.items.length, sources: Object.keys(archive.pins).length };
  } finally {
    db.close();
  }
}

function load(db: DatabaseSync, instant: Date) {
  const meta = db.prepare("SELECT * FROM library").all();
  ensure(meta.length === 1);
  const { digest, archive, revision, tip } = meta[0]!;
  ensure(
    typeof digest === "string" &&
      typeof archive === "string" &&
      typeof revision === "number" &&
      revision >= 0 &&
      revision <= 10000
  );
  const data = JSON.parse(archive) as KnowledgeArchive;
  ensure(knowledgeHash(data) === digest);
  const plan = KnowledgePlanSchema.parse(data.plan);
  const fingerprints = new Map<string, string>();
  const items = data.items.map((raw) => {
    const k = KnowledgeItemSchema.parse(raw);
    ensure(!fingerprints.has(k.id) && data.dependencies[k.id]?.length);
    fingerprints.set(k.id, knowledgeHash(k));
    return k;
  });
  ensure(items.length && items.length <= 1000);
  // Re-read the registered evidence on every lookup, including immediately before each model turn.
  const broken = new Set<string>();
  for (const [file, hash] of Object.entries(data.pins)) {
    try {
      if (knowledgeFile(file).hash !== hash) broken.add(file);
    } catch {
      broken.add(file);
    }
  }
  const states = new Map<string, Control>();
  const changes: KnowledgeView["changes"] = [];
  let parent = digest,
    previous = -Infinity;
  for (const row of db.prepare("SELECT * FROM controls ORDER BY revision").all()) {
    ensure(typeof row.event === "string");
    const e = JSON.parse(row.event) as Event;
    const { at, revision: seq, fingerprint, parent: prev, ...raw } = e;
    const action = KnowledgeActionSchema.parse(raw);
    ensure(
      prev === parent &&
        seq === row.revision &&
        seq === changes.length + 1 &&
        fingerprints.get(e.id) === fingerprint &&
        Date.parse(at) >= previous
    );
    apply(states, action);
    changes.push({ ...action, at, revision: seq });
    parent = knowledgeHash(e);
    previous = Date.parse(at);
  }
  ensure(changes.length === revision && tip === parent);
  const view: KnowledgeView = {
    product: plan.product,
    digest,
    asOf: instant.toISOString(),
    revision,
    changes,
    items: items.map((k) => {
      const invalid = data.dependencies[k.id]!.some((file) => !data.pins[file] || broken.has(file));
      return {
        ...k,
        state: knowledgeState(k, instant.getTime(), invalid, states.get(k.id)),
        fingerprint: fingerprints.get(k.id)!,
      };
    }),
  };
  return { view, parent, previous };
}

export function changeKnowledge(file: string, input: unknown, expectedRevision: number) {
  const action = KnowledgeActionSchema.parse(input),
    db = open(file, true);
  try {
    db.exec("BEGIN IMMEDIATE");
    const now = new Date();
    const { view, parent, previous } = load(db, now);
    const item = view.items.find((i) => i.id === action.id);
    ensure(item && view.revision === expectedRevision && view.revision < 10000 && previous <= now.getTime());
    if (action.action === "restore")
      ensure(
        item.state === "paused" &&
          Date.parse(item.observedAt) <= now.getTime() &&
          Date.parse(item.expiresAt) > now.getTime()
      );
    const states = new Map<string, Control>();
    for (const e of view.changes) apply(states, e);
    apply(states, action);
    const event: Event = {
      ...action,
      at: now.toISOString(),
      revision: view.revision + 1,
      fingerprint: item.fingerprint,
      parent,
    };
    db.prepare("INSERT INTO controls VALUES (?,?)").run(event.revision, JSON.stringify(event));
    db.prepare("UPDATE library SET revision=?,tip=?").run(event.revision, knowledgeHash(event));
    db.exec("COMMIT");
    return event;
  } finally {
    db.close();
  }
}

export class EngineeringLibrary {
  private digest?: string;
  private trail: string[] = [];
  constructor(readonly file: string) {
    this.view();
  }
  view(instant = new Date()) {
    const db = open(this.file);
    try {
      db.exec("BEGIN");
      const { view } = load(db, instant);
      db.exec("COMMIT");
      const trail = view.changes.map((e) => knowledgeHash(e));
      ensure((!this.digest || this.digest === view.digest) && this.trail.every((hash, i) => trail[i] === hash));
      this.digest = view.digest;
      this.trail = trail;
      return view;
    } finally {
      db.close();
    }
  }
  lookup(query: KnowledgeQuery) {
    const view = this.view();
    return { digest: view.digest, revision: view.revision, hits: searchKnowledge(view, query) };
  }
  context(query: KnowledgeQuery) {
    return engineeringContext(this.view(), query);
  }
}
