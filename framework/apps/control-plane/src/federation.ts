import { createLocalJWKSet, jwtVerify } from "jose";
import { FederationClaimsSchema, type EnterpriseTrust } from "@client-agent-os/core-types";
import { DeliveryError } from "@client-agent-os/durable-engine";
import { digest } from "@client-agent-os/verifier-engine";

export type Feed = {
  action: "sync";
  at: number;
  previous: string;
  sequence: number;
  revision: number;
  issued: number;
  expires: number;
  keys: EnterpriseTrust["keys"];
  inactive: string[];
  source: string;
};

// A provisioning signer can attest to status and access keys only. Roles,
// modules and the complete set of employee subjects stay pinned by the host.
export async function verifyFeed(t: EnterpriseTrust, compact: string) {
  const invalid = new DeliveryError("企业目录签名或内容无效", 403);
  if (t.version !== "reference.identity.v2" || !compact || compact.length > 3_000_000) throw invalid;
  const { payload, protectedHeader: h } = await jwtVerify(compact, createLocalJWKSet({ keys: t.keys }), {
    issuer: t.issuer,
    audience: t.audience,
    typ: "reference-directory+jwt",
    algorithms: ["RS256"],
    maxTokenAge: 3600,
  }).catch(() => {
    throw invalid;
  });
  const parsed = FederationClaimsSchema.safeParse(payload);
  if (!parsed.success || !h.kid || h.jwk || h.jku || h.x5u) throw invalid;
  const p = parsed.data;
  if (
    p.directoryId !== t.directoryId ||
    p.tid !== t.tenant ||
    p.client_id !== t.clientId ||
    p.aud !== t.audience ||
    p.exp <= p.iat ||
    p.exp - p.iat > 3600 ||
    p.members.length !== t.members.length ||
    p.keys.some((k) => t.keys.some((a) => a.n === k.n || a.kid === k.kid))
  )
    throw invalid;
  const active = new Map(p.members.map((m) => [m.sub, m.active]));
  if (t.members.some((m) => !active.has(m.subject))) throw invalid;
  return {
    revision: p.revision,
    issued: p.iat * 1000,
    expires: p.exp * 1000,
    keys: p.keys,
    inactive: t.members
      .filter((m) => !active.get(m.subject))
      .map((m) => m.id)
      .sort(),
    source: digest(compact),
  };
}
