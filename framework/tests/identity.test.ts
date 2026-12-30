import { expect, it } from "vitest";
import { randomUUID, generateKeyPairSync, createHash, sign } from "node:crypto";
import { writeFileSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { EnterpriseClient, type Checkpoint } from "../apps/control-plane/src/enterprise-client.js";
import { EnterpriseDirectory, provisionDirectory } from "../apps/control-plane/src/enterprise-directory.js";
import { EnterpriseTrustSchema, DirectoryActionSchema } from "@client-agent-os/core-types";

function issuer(dir: string) {
  const { publicKey, privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
  const t = EnterpriseTrustSchema.parse({
    version: "reference.identity.v1",
    project: "reference",
    issuer: "https://id.example.invalid",
    tenant: "team",
    audience: "workbench",
    clientId: "local",
    keys: [{ ...publicKey.export({ format: "jwk" }), kid: "a", use: "sig", alg: "RS256" }],
    directory: join(dir, "access.sqlite"),
    directoryId: randomUUID(),
    members: ["requester", "rd", "owner", "auditor", "admin"].map((role) => ({
      id: role,
      role,
      subject: randomUUID(),
      modules: ["reference/demo"],
    })),
  });

  const token = (role: string, override: Record<string, unknown> = {}) => {
    const encode = (value: unknown) => Buffer.from(JSON.stringify(value)).toString("base64url");
    const now = Math.floor(Date.now() / 1000);
    const payload =
      encode({ alg: "RS256", kid: "a", typ: "at+jwt" }) +
      "." +
      encode({
        iss: t.issuer,
        aud: t.audience,
        client_id: t.clientId,
        tid: t.tenant,
        sub: t.members.find((m) => m.id === role)!.subject,
        scope: "reference.delivery",
        iat: now - 5,
        exp: now + 120,
        jti: randomUUID(),
        ...override,
      });
    return "Bearer " + payload + "." + sign("sha256", Buffer.from(payload), privateKey).toString("base64url");
  };
  return { t, token };
}

it("uses directory roles, rejects stale commands and invalidates credentials and approvals on other instances", async () => {
  const dir = mkdtempSync(join(realpathSync(tmpdir()), "directory-")),
    file = join(dir, "trust.json"),
    module = "reference/demo";
  const { t, token } = issuer(dir);
  const sessions: EnterpriseDirectory[] = [];
  try {
    provisionDirectory(t);
    writeFileSync(file, JSON.stringify(t));
    const open = () => {
      const d = new EnterpriseDirectory(file, join(dir, "repo"));
      sessions.push(d);
      return d;
    };
    const a = open(),
      b = open(),
      user = token("rd", { role: "admin" }),
      admin = token("admin");
    expect((await b.authenticate(module, user)).role).toBe("rd");
    await expect(b.authenticate("reference/elsewhere", user)).rejects.toThrow();
    await expect(b.authenticate(module, token("rd", { tid: "other" }))).rejects.toThrow();
    const change = (jwt: string, action: string, sequence: number) =>
      a.request(module, jwt, async () => a.control(module, { action, sequence, reason: "成员变更", target: "rd" }));
    await expect(change(user, "revoke", 0)).rejects.toThrow();
    await change(admin, "revoke", 0);
    expect(b.active(module, "rd", "rd", 0)).toBe(false);
    await expect(b.authenticate(module, user)).rejects.toThrow();
    await expect(change(admin, "reinstate", 0)).rejects.toThrow();
    await change(admin, "reinstate", 1);
    await expect(open().authenticate(module, user)).rejects.toThrow();
    expect(b.active(module, "rd", "rd", 0)).toBe(false);
    expect(b.active(module, "rd", "rd", 2)).toBe(true);
    writeFileSync(file, JSON.stringify({ ...t, clientId: "other" }));
    expect(b.active(module, "rd", "rd", 2)).toBe(false);
    expect(() => b.state(module)).toThrow();
  } finally {
    for (const s of sessions) s.close();
    rmSync(dir, { force: true, recursive: true });
  }
});

it("prevents role aliasing, ambiguous key lookup, secret logging and replacing a revocation ledger", () => {
  const dir = mkdtempSync(join(realpathSync(tmpdir()), "identity-"));
  try {
    const { t } = issuer(dir);
    const alias = t.members.map((m, i) => (i === 0 ? { ...m, subject: t.members[1]!.subject } : m));
    expect(() => EnterpriseTrustSchema.parse({ ...t, members: alias })).toThrow();
    expect(() => EnterpriseTrustSchema.parse({ ...t, keys: [...t.keys, ...t.keys] })).toThrow();
    expect(() =>
      DirectoryActionSchema.parse({ action: "revoke", sequence: 0, target: "rd", reason: "Bearer invalid" })
    ).toThrow();
    expect(provisionDirectory(t)).toMatch(/^[a-f0-9]{64}$/);
    expect(() => provisionDirectory(t)).toThrow();
  } finally {
    rmSync(dir, { force: true, recursive: true });
  }
});

const origin = "http://127.0.0.1:4200";
const before = {
  version: "enterprise.receipt.v1",
  reqId: "r1",
  revision: 1,
  job: null,
  decision: { reqId: "r1", revision: 1, status: "ready", binding: "frozen", readyForQa: false, release: "human" },
} as Checkpoint;
const sample = {
  ...before,
  job: { id: "job-1", request: "a", calls: 1, recoveries: 0, status: "completed" },
  verified: true,
  receipt: "b".repeat(64),
  policy: "a".repeat(64),
  bound: true,
  tests: 3,
  outcome: "review",
};
it("reconciles lost acknowledgements with the original dispatch only and bounds retries", async () => {
  const calls: string[] = [];
  const api = new EnterpriseClient(origin, "test", async (_, o) => {
    calls.push(o!.method!);
    if (o!.method === "POST") throw Error("lost");
    if (calls.length < 4) return new Response("", { status: 503 });
    return Response.json(sample);
  });
  await expect(api.dispatch(before, "a")).resolves.toEqual(sample);
  expect(calls).toEqual(["POST", "GET", "GET", "GET"]);
  await expect(api.dispatch(before, "b")).rejects.toThrow();
  const wrong = new EnterpriseClient(origin, "test", async () => Response.json({ ...sample, revision: 2 }));
  await expect(wrong.checkpoint(before)).rejects.toThrow();
  const denied = new EnterpriseClient(origin, "test", async () => new Response("", { status: 403 }));
  await expect(denied.dispatch(before, "a")).rejects.toMatchObject({ status: 403 });
  expect(() => new EnterpriseClient("https://outside.invalid", "test")).toThrow();
});
it("never displays a different patch from the verified one", async () => {
  const diff = "a verified patch";
  const api = new EnterpriseClient(origin, "test", async () =>
    Response.json({ jobId: sample.job.id, revision: 1, stale: false, turns: [{ diff }] })
  );
  await expect(api.patch({ ...sample, patch: "a".repeat(64) })).rejects.toThrow();
  await expect(api.patch({ ...sample, patch: createHash("sha256").update(diff).digest("hex") })).resolves.toEqual(diff);
});
