import { afterEach, expect, it, vi } from "vitest";
import { createHash, generateKeyPairSync, randomUUID, sign } from "node:crypto";
import { mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { EnterpriseDirectory, provisionDirectory } from "../apps/control-plane/src/enterprise-directory.js";
import { EnterpriseLogin } from "../apps/control-plane/src/enterprise-login.js";
import { EnterpriseTrustSchema } from "@client-agent-os/core-types";

const moduleName = "reference/federation",
  origin = "http://127.0.0.1:41601";
function makeKey() {
  const { privateKey, publicKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
  const jwk = { ...publicKey.export({ format: "jwk" }), use: "sig", kid: randomUUID(), alg: "RS256" };
  function jwt(type: string, body: object) {
    const str = [{ kid: jwk.kid, alg: "RS256", typ: type }, body]
      .map((x) => Buffer.from(JSON.stringify(x)).toString("base64url"))
      .join(".");
    return str + "." + sign("sha256", Buffer.from(str), privateKey).toString("base64url");
  }
  return { jwk, jwt };
}
const root = makeKey(),
  a = makeKey(),
  b = makeKey();
const cleanups: Array<() => void> = [];
afterEach(() => {
  vi.useRealTimers();
  for (const fn of cleanups.splice(0)) fn();
});
function setup() {
  vi.useFakeTimers({ toFake: ["Date"] });
  const temp = mkdtempSync(join(realpathSync(tmpdir()), "directory-")),
    file = join(temp, "trust.json");
  const t = EnterpriseTrustSchema.parse({
    version: "reference.identity.v2",
    project: "reference",
    directory: join(temp, "change.db"),
    directoryId: randomUUID(),
    issuer: "https://id.example.invalid",
    tenant: "company",
    clientId: "wb",
    audience: "delivery",
    keys: [root.jwk],
    members: ["requester", "owner", "rd", "admin", "auditor"].map((role) => ({
      role,
      subject: randomUUID(),
      id: "user-" + role,
      modules: [moduleName],
    })),
    login: {
      authorizeUrl: "https://id.example.invalid/authorize",
      tokenUrl: "https://id.example.invalid/token",
      redirectUri: origin + "/enterprise/callback",
    },
  });
  writeFileSync(file, JSON.stringify(t), { mode: 0o600 });
  provisionDirectory(t);
  const x = new EnterpriseDirectory(file, "/business"),
    y = new EnterpriseDirectory(file, "/business");
  cleanups.push(() => {
    x.close();
    y.close();
    rmSync(temp, { recursive: true, force: true });
  });
  function common() {
    const iat = Math.floor(Date.now() / 1000);
    return { iat, exp: iat + 600, tid: t.tenant, client_id: t.clientId, iss: t.issuer, aud: t.audience };
  }
  const members = t.members.map((m) => ({ sub: m.subject, active: true }));
  const feed = (revision: number, patch: object = {}, signer = root) =>
    signer.jwt("reference-directory+jwt", {
      ...common(),
      directoryId: t.directoryId,
      revision,
      members,
      keys: [a.jwk],
      ...patch,
    });
  const token = (role = "rd", signer = a) =>
    signer.jwt("at+jwt", {
      ...common(),
      jti: randomUUID(),
      scope: "reference.delivery",
      sub: t.members.find((m) => m.role === role)!.subject,
    });
  const auth = (key = a) => y.authenticate(moduleName, "Bearer " + token("rd", key));
  return { t, x, y, auth, feed, members, token };
}
it("requires a fresh complete directory signed by the dedicated key, bound to this tenant and ledger", async () => {
  const { x, y, t, feed, members, auth } = setup();
  expect(() => x.state(moduleName)).toThrow();
  await expect(auth()).rejects.toThrow();
  await expect(x.sync(feed(1, {}, a))).rejects.toThrow();
  for (const patch of [
    { keys: [root.jwk] },
    { directoryId: randomUUID() },
    { tid: "other" },
    { client_id: "other" },
    { aud: ["delivery"] },
    { members: members.slice(1) },
    { members: [members[1], ...members.slice(1)] },
    { members: members.map((m) => ({ ...m, role: "admin" })) },
  ]) {
    await expect(x.sync(feed(1, patch))).rejects.toThrow();
  }
  expect(
    EnterpriseTrustSchema.safeParse({ ...t, login: { ...t.login, tokenUrl: "https://other.invalid/token" } }).success
  ).toBe(false);
  const result = await Promise.allSettled([x.sync(feed(1)), y.sync(feed(1))]);
  expect(result.filter((x) => x.status === "fulfilled")).toHaveLength(1);
  await expect(auth()).resolves.toMatchObject({ role: "rd", epoch: 0 });
  vi.advanceTimersByTime(600001);
  expect(y.active(moduleName, "user-rd", "rd", 0)).toBe(false);
  await expect(auth()).rejects.toThrow();
  await x.sync(feed(2));
  await expect(auth()).resolves.toMatchObject({ role: "rd" });
});
it("enforces offboarding across replicas and rejects old tokens and grants after reactivation", async () => {
  const { t, x, y, auth, feed, members, token } = setup();
  await x.sync(feed(1));
  const old = token();
  const inactive = members.map((v, i) => ({ ...v, active: t.members[i]?.role !== "rd" }));
  await x.sync(feed(2, { members: inactive }));
  await expect(auth()).rejects.toThrow();
  expect(!y.active(moduleName, "user-rd", "rd", 0)).toBe(true);
  const act = (action: string, sequence: number) =>
    y.request(moduleName, "Bearer " + token("admin"), async () =>
      y.control(moduleName, { action, target: "user-rd", reason: "演练", sequence })
    );
  await act("revoke", 2);
  await expect(act("reinstate", 3)).rejects.toThrow();
  await x.sync(feed(3));
  vi.advanceTimersByTime(2000);
  await expect(auth()).rejects.toThrow();
  await act("reinstate", 4);
  vi.advanceTimersByTime(2000);
  await expect(y.authenticate(moduleName, "Bearer " + old)).rejects.toThrow();
  expect((await auth()).epoch).toBe(5);
  expect(y.active(moduleName, "user-rd", "rd", 0)).toBe(false);
  const db = readFileSync(t.directory).toString();
  for (const m of members) expect(db).not.toContain(m.sub);
  expect(db).not.toContain(old);
});
it("retiring one signer ends its in-flight authority and preserves employee epochs for the new signer", async () => {
  const { x, y, auth, feed, token } = setup();
  await x.sync(feed(1));
  await expect(auth(b)).rejects.toThrow();
  await x.sync(feed(2, { keys: [a.jwk, b.jwk] }));
  await auth();
  await auth(b);
  await y.request(moduleName, "Bearer " + token(), async () => {
    await x.sync(feed(3, { keys: [b.jwk] }));
    expect(() => y.require(moduleName, "rd")).toThrow();
  });
  await expect(auth()).rejects.toThrow();
  await expect(auth(root)).rejects.toThrow();
  await expect(auth(b)).resolves.toMatchObject({ epoch: 0 });
});
it("binds a short-lived PKCE exchange to one tab, origin, code and employee", async () => {
  const { x, feed, t, token } = setup();
  await x.sync(feed(1));
  let challenge = "",
    calls = 0;
  const login = new EnterpriseLogin(x, async (url, opt) => {
    calls++;
    expect(url).toBe(t.login!.tokenUrl);
    expect(opt!.redirect).toBe("error");
    const params = opt!.body as URLSearchParams;
    expect(params.get("code")).toBe("one");
    expect(createHash("sha256").update(params.get("code_verifier")!).digest("base64url")).toBe(challenge);
    return Response.json({ access_token: token(), token_type: "Bearer" });
  });
  const send = (op: string, body: Record<string, unknown> = {}) => login.handle(moduleName, origin, op, body);
  await expect(login.handle(moduleName, "http://localhost:9876", "start", {})).rejects.toThrow();
  const start = await send("start"),
    query = new URL(start.url!).searchParams;
  challenge = query.get("code_challenge")!;
  expect(query.get("code_challenge_method")).toBe("S256");
  const finish = { code: "one", binding: start.binding, state: query.get("state") };
  await expect(send("finish", { ...finish, binding: "other" })).rejects.toThrow();
  await expect(send("finish", { ...finish, state: "wrong" })).rejects.toThrow();
  expect((await send("finish", finish)).access).toBeTruthy();
  await expect(send("finish", finish)).rejects.toThrow();
  const next = await send("start");
  vi.advanceTimersByTime(300001);
  await expect(
    send("finish", { ...finish, binding: next.binding, state: new URL(next.url!).searchParams.get("state") })
  ).rejects.toThrow();
  expect(calls).toBe(1);
});
