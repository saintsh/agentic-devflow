import { createHash, randomBytes } from "node:crypto";
import { DeliveryError } from "@client-agent-os/durable-engine";
import type { EnterpriseDirectory } from "./enterprise-directory.js";

const nonce = () => randomBytes(32).toString("base64url");
// Public loopback client. A different tab cannot complete an intercepted
// callback. The browser holds only the tab binding across the redirect.
export class EnterpriseLogin {
  private pending = new Map<string, { expires: number; binding: string; verifier: string }>();
  constructor(private directory: EnterpriseDirectory, private send: typeof fetch = fetch) {}
  async handle(module: string, origin: string | undefined, op: string, body: Record<string, unknown>) {
    const t = this.directory.login;
    const denied = new DeliveryError("企业登录无效或已过期，请重新登录", 401);
    if (!t || new URL(t.redirectUri).origin !== origin) throw denied;
    const now = Date.now();
    for (const [id, item] of this.pending) if (item.expires <= now) this.pending.delete(id);
    this.directory.state(module);
    if (op === "start") {
      if (this.pending.size >= 128) throw new DeliveryError("登录请求过多，请稍后再试", 429);
      const state = nonce(),
        binding = nonce(),
        verifier = nonce(),
        url = new URL(t.authorizeUrl);
      url.search = new URLSearchParams({
        client_id: t.clientId,
        response_type: "code",
        scope: "reference.delivery",
        redirect_uri: t.redirectUri,
        state,
        code_challenge_method: "S256",
        code_challenge: createHash("sha256").update(verifier).digest("base64url"),
      }).toString();
      this.pending.set(state, { binding, verifier, expires: now + 300000 });
      return { url: url.href, binding };
    }
    const { code, state, binding } = body;
    if (op !== "finish" || typeof code !== "string" || !code || code.length > 4096 || typeof state !== "string")
      throw denied;
    const item = this.pending.get(state);
    if (!item || item.binding !== binding) throw denied;
    this.pending.delete(state);
    try {
      const res = await this.send(t.tokenUrl, {
        method: "POST",
        redirect: "error",
        signal: AbortSignal.timeout(10000),
        headers: { accept: "application/json" },
        body: new URLSearchParams({
          client_id: t.clientId,
          code,
          grant_type: "authorization_code",
          redirect_uri: t.redirectUri,
          code_verifier: item.verifier,
        }),
      });
      if (!res.ok) throw denied;
      const data = (await res.json()) as { access_token?: unknown; token_type?: unknown };
      if (
        typeof data.access_token !== "string" ||
        typeof data.token_type !== "string" ||
        data.token_type.toLowerCase() !== "bearer"
      )
        throw denied;
      await this.directory.authenticate(module, "Bearer " + data.access_token);
      return { access: data.access_token };
    } catch {
      throw denied;
    }
  }
}
