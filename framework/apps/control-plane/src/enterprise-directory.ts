import { AsyncLocalStorage } from "node:async_hooks";
import { DatabaseSync } from "node:sqlite";
import { closeSync, openSync, realpathSync, statSync } from "node:fs";
import { dirname } from "node:path";
import { createLocalJWKSet, jwtVerify } from "jose";
import {
  DirectoryActionSchema,
  EnterpriseTrustSchema,
  type DirectoryAction,
  type EmployeeRole,
  type EnterpriseAuthority,
  type EnterprisePrincipal,
  type EnterpriseTrust,
} from "@client-agent-os/core-types";
import { DeliveryError } from "@client-agent-os/durable-engine";
import { digest } from "@client-agent-os/verifier-engine";
import { verifyFeed, type Feed } from "./federation.js";
import { readReplayFile } from "./quality-replay.js";

function check(ok: unknown, reason = "企业身份或授权已失效", status = 403): asserts ok {
  if (!ok) throw new DeliveryError(reason, status);
}
type Entry = DirectoryAction & { actor: string; at: number; previous: string; hash: string };
type Member = EnterpriseTrust["members"][number];
type State = {
  sequence: number;
  last: string;
  latest: Map<string, Entry>;
  feed?: Feed;
  transitions: Map<string, { at: number; sequence: number }>;
};

// An administrator provisions a new registry explicitly. Servers never create
// a replacement if the shared registry disappears.
export function provisionDirectory(input: unknown) {
  const trust = EnterpriseTrustSchema.parse(input);
  check(realpathSync(dirname(trust.directory)) === dirname(trust.directory));
  closeSync(openSync(trust.directory, "wx", 0o600));
  const db = new DatabaseSync(trust.directory);
  try {
    db.exec(`BEGIN IMMEDIATE;
    CREATE TABLE authority(pin TEXT PRIMARY KEY);
    CREATE TABLE changes(seq INTEGER PRIMARY KEY, data TEXT NOT NULL);
    CREATE TRIGGER no_edit BEFORE UPDATE ON changes BEGIN SELECT RAISE(ABORT,'immutable'); END;
    CREATE TRIGGER no_remove BEFORE DELETE ON changes BEGIN SELECT RAISE(ABORT,'immutable'); END;`);
    db.prepare("INSERT INTO authority VALUES(?)").run(digest(trust));
    db.exec("COMMIT");
  } finally {
    db.close();
  }
  return digest(trust);
}

export class EnterpriseDirectory implements EnterpriseAuthority {
  private readonly context = new AsyncLocalStorage<EnterprisePrincipal>();
  private readonly db: DatabaseSync;
  private readonly keys: ReturnType<typeof createLocalJWKSet>;
  private readonly trust: EnterpriseTrust;
  private readonly inode: string;
  readonly pin: string;
  private readonly people = new Map<string, Member>();
  private readonly subjects = new Map<string, Member>();
  constructor(private file: string, repo: string) {
    const trust = (this.trust = EnterpriseTrustSchema.parse(readReplayFile(file)));
    for (const p of [file, trust.directory])
      check(realpathSync(p) === p && !p.startsWith(repo + "/"), "身份配置与撤权目录须在业务工程外");
    this.pin = digest(trust);
    this.inode = this.fileIdentity();
    this.db = new DatabaseSync(trust.directory, { enableForeignKeyConstraints: true });
    this.db.exec("PRAGMA busy_timeout=3000");
    this.keys = createLocalJWKSet({ keys: trust.keys });
    for (const p of trust.members) {
      this.people.set(p.id, p);
      this.subjects.set(p.subject, p);
    }
    try {
      this.snapshot(true);
    } catch (error) {
      this.db.close();
      throw error;
    }
  }
  private fileIdentity() {
    const path = this.trust.directory,
      st = statSync(path, { bigint: true });
    check(st.isFile() && realpathSync(path) === path && (st.mode & 0o077n) === 0n, "撤权目录不安全");
    return String(st.dev) + "/" + String(st.ino);
  }
  close() {
    this.db.close();
  }
  get isolated() {
    return this.trust.tenant.startsWith("isolated-") || new URL(this.trust.issuer).hostname.endsWith(".invalid");
  }
  get login() {
    return this.trust.login ? { ...this.trust.login, clientId: this.trust.clientId } : undefined;
  }
  // Multiple processes may share one ledger. Validate a new feed against
  // the latest revision inside the same write transaction.
  async sync(compact: string) {
    const input = await verifyFeed(this.trust, compact);
    this.db.exec("BEGIN IMMEDIATE");
    try {
      const s = this.snapshot(true);
      const at = Date.now();
      check(
        input.expires > at && (!s.feed || (input.revision > s.feed.revision && input.issued >= s.feed.issued)),
        "目录版本已过期或重复",
        409
      );
      const event: Feed = { action: "sync", ...input, at, sequence: s.sequence + 1, previous: s.last };
      const hash = digest(event);
      this.db.prepare("INSERT INTO changes VALUES(?,?)").run(event.sequence, JSON.stringify({ ...event, hash }));
      this.db.exec("COMMIT");
      return {
        hash,
        sequence: event.sequence,
        revision: input.revision,
        expires: input.expires,
        disabled: input.inactive.length,
        keys: input.keys.length,
      };
    } catch (e) {
      this.db.exec("ROLLBACK");
      throw e;
    }
  }
  private snapshot(allowExpired = false): State {
    try {
      check(
        this.fileIdentity() === this.inode &&
          digest(EnterpriseTrustSchema.parse(readReplayFile(this.file))) === this.pin
      );
      const rows = this.db.prepare("SELECT pin FROM authority").all();
      check(rows.length === 1 && rows[0]?.pin === this.pin);
      let last = this.pin,
        sequence = 0;
      const latest = new Map<string, Entry>();
      let feed: Feed | undefined;
      const transitions: State["transitions"] = new Map();
      let inactive = new Set<string>();
      for (const row of this.db.prepare("SELECT seq,data FROM changes ORDER BY seq").all()) {
        const e = JSON.parse(String(row.data)) as Entry | (Feed & { hash: string });
        const { hash, ...event } = e;
        check(row.seq === ++sequence && e.sequence === sequence && e.previous === last && digest(event) === hash);
        if (e.action === "sync") {
          check(this.trust.version === "reference.identity.v2" && (!feed || feed.revision < e.revision));
          const next = new Set(e.inactive);
          for (const id of new Set([...next, ...inactive])) {
            if (inactive.has(id) !== next.has(id)) transitions.set(id, { sequence: e.sequence, at: e.at });
          }
          inactive = next;
          feed = e;
        } else latest.set(e.target, e);
        last = hash;
      }
      if (this.trust.version === "reference.identity.v2" && !allowExpired) check(feed && feed.expires > Date.now());
      return { sequence, last, latest, transitions, ...(feed ? { feed } : {}) };
    } catch {
      throw new DeliveryError("企业目录不可用，已停止授权", 503);
    }
  }
  state(module: string) {
    const last = this.snapshot().latest.get(module);
    return { epoch: last?.sequence ?? 0, suspended: last?.action === "pause" };
  }
  private matches(s: State, module: string, id: string, role: EmployeeRole, epoch: number) {
    const member = this.people.get(id),
      last = s.latest.get(id);
    return (
      !!member &&
      member.role === role &&
      member.modules.includes(module) &&
      last?.action !== "revoke" &&
      !s.feed?.inactive.includes(id) &&
      epoch === Math.max(last?.sequence ?? 0, s.transitions.get(id)?.sequence ?? 0)
    );
  }
  active(module: string, id: string, role: EmployeeRole, epoch: number) {
    try {
      return this.matches(this.snapshot(), module, id, role, epoch);
    } catch {
      return false;
    }
  }
  principal() {
    const user = this.context.getStore();
    if (user && this.trust.version === "reference.identity.v2") {
      const s = this.snapshot();
      check(user.expires > Date.now() && s.feed?.keys.some((k) => digest(k) === user.signer));
    }
    return user;
  }
  async authenticate(module: string, auth?: string): Promise<EnterprisePrincipal> {
    const raw = auth?.match(/^Bearer ([A-Za-z0-9_.-]{32,8192})$/)?.[1];
    check(raw, "请提供短期企业访问令牌", 401);
    const t = this.trust;
    const feed = t.version === "reference.identity.v2" ? this.snapshot().feed : undefined;
    const keys = feed?.keys ?? t.keys;
    const verified = await jwtVerify(raw, feed ? createLocalJWKSet({ keys }) : this.keys, {
      issuer: t.issuer,
      audience: t.audience,
      algorithms: ["RS256"],
      typ: "at+jwt",
      requiredClaims: ["iss", "aud", "iat", "exp", "sub", "jti", "client_id", "tid", "scope"],
      maxTokenAge: 3600,
    }).catch(() => {
      throw new DeliveryError("访问令牌无效或已过期", 401);
    });
    const { payload: p, protectedHeader: h } = verified;
    check(
      !!h.kid &&
        keys.some((k) => k.kid === h.kid) &&
        !h.jwk &&
        !h.jku &&
        !h.x5u &&
        p.aud === t.audience &&
        p.client_id === t.clientId &&
        p.tid === t.tenant &&
        typeof p.scope === "string" &&
        p.scope.split(" ").includes("reference.delivery") &&
        typeof p.jti === "string" &&
        !!p.jti &&
        typeof p.sub === "string" &&
        typeof p.iat === "number" &&
        typeof p.exp === "number" &&
        p.exp > p.iat &&
        p.exp - p.iat <= 3600
    );
    const member = this.subjects.get(p.sub);
    check(member && member.modules.includes(module));
    const s = this.snapshot(),
      last = s.latest.get(member.id),
      transition = s.transitions.get(member.id);
    const signer = keys.find((k) => k.kid === h.kid)!;
    check(
      !s.feed ||
        (s.feed.keys.some((k) => k.kid === signer.kid && k.n === signer.n) && !s.feed.inactive.includes(member.id))
    );
    check(!transition || p.iat * 1000 > transition.at);
    check(!last || (last.action === "reinstate" && p.iat * 1000 > last.at));
    return {
      id: member.id,
      role: member.role,
      epoch: Math.max(last?.sequence ?? 0, transition?.sequence ?? 0),
      ...(s.feed ? { signer: digest(signer) } : {}),
      expires: p.exp * 1000,
      credential: digest([p.iss, p.jti]),
    };
  }
  async request<T>(module: string, auth: string | undefined, fn: (user: EnterprisePrincipal) => Promise<T>) {
    const user = await this.authenticate(module, auth);
    return this.context.run(user, () => fn(user));
  }
  require(module: string, ...roles: EmployeeRole[]) {
    const user = this.principal(),
      s = this.snapshot();
    check(
      user &&
        user.expires > Date.now() &&
        roles.includes(user.role) &&
        (!s.feed || s.feed.keys.some((k) => digest(k) === user.signer)) &&
        this.matches(s, module, user.id, user.role, user.epoch)
    );
    return user;
  }
  supportsProductReview(module: string) {
    return ["requester", "designer", "qa"].every(role =>
      this.trust.members.some(m => m.role === role && m.modules.includes(module)));
  }
  supportsHandoff(module: string) {
    return ["designer", "qa", "rd"].every(role =>
      this.trust.members.some(m => m.role === role && m.modules.includes(module)));
  }
  // Keep the principal token out of logs, and prevent cross-scope revocations.
  overview(module: string) {
    const u = this.require(module, "admin", "owner", "requester", "auditor", "rd", "designer", "qa"),
      s = this.snapshot();
    return {
      id: u.id,
      role: u.role,
      module,
      sequence: s.sequence,
      ...(s.feed ? { federation: { revision: s.feed.revision, expires: s.feed.expires } } : {}),
      suspended: s.latest.get(module)?.action === "pause",
      ...(u.role === "admin"
        ? {
            members: this.trust.members
              .filter((m) => m.modules.includes(module) && m.role !== "admin")
              .map((m) => ({
                id: m.id,
                role: m.role,
                revoked: s.latest.get(m.id)?.action === "revoke",
                ...(s.feed ? { disabled: s.feed.inactive.includes(m.id) } : {}),
              })),
          }
        : {}),
    };
  }
  control(module: string, input: unknown) {
    const a = DirectoryActionSchema.parse(input);
    this.db.exec("BEGIN IMMEDIATE");
    try {
      const personal = a.action === "revoke" || a.action === "reinstate";
      const u = this.require(module, ...(personal ? ["admin" as const] : ["owner" as const, "admin" as const]));
      const s = this.snapshot(),
        was = s.latest.get(a.target);
      check(s.sequence === a.sequence, "目录已有新决定，请刷新", 409);
      if (personal) {
        const target = this.people.get(a.target),
          administrator = this.people.get(u.id)!;
        check(
          target &&
            target.role !== "admin" &&
            target.modules.includes(module) &&
            target.modules.every((m) => administrator.modules.includes(m))
        );
        check(a.action !== "reinstate" || !s.feed?.inactive.includes(a.target), "请先核对企业人员状态", 409);
        check((a.action === "revoke") === (was?.action !== "revoke"), "成员状态已变化", 409);
      } else {
        check(module === a.target);
        check((a.action === "pause") === (was?.action !== "pause"), "模块状态已变化", 409);
      }
      const data = { ...a, actor: u.id, at: Date.now(), sequence: s.sequence + 1, previous: s.last };
      const event = { ...data, hash: digest(data) };
      this.db.prepare("INSERT INTO changes VALUES(?,?)").run(data.sequence, JSON.stringify(event));
      this.db.exec("COMMIT");
      return event;
    } catch (error) {
      this.db.exec("ROLLBACK");
      throw error;
    }
  }
}
