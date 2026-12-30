import { createHash, timingSafeEqual } from "node:crypto";
import { readFileSync } from "node:fs";
import type { IncomingMessage } from "node:http";
import type { AgenticConfig } from "@client-agent-os/core-types";
import { DeliveryError } from "@client-agent-os/durable-engine";

export interface TeamConfig {
  space: string;
  members: Array<{ id: string; role: "pm" | "designer" | "rd" | "qa" | "ci" | "viewer"; tokenSha256: string }>;
}
export type Identity = Pick<TeamConfig["members"][number], "id" | "role">;

export function teamConfig(input?: TeamConfig): TeamConfig | undefined {
  const team = input ?? (process.env.AOS_TEAM_FILE ?
    JSON.parse(readFileSync(process.env.AOS_TEAM_FILE, "utf8")) as TeamConfig : undefined);
  if (team === undefined) return;
  const validId = /^[a-zA-Z0-9_-]{1,64}$/;
  if (!team || typeof team.space !== "string" || !/^[a-z0-9_-]{1,64}$/.test(team.space) || !Array.isArray(team.members) || !team.members.length ||
      team.members.some(m => !m || typeof m.id !== "string" || !validId.test(m.id) || m.id === "local" || !/^[a-f0-9]{64}$/.test(m.tokenSha256) ||
        !["pm", "designer", "qa", "rd", "ci", "viewer"].includes(m.role)) ||
      new Set(team.members.map(m => m.id)).size !== team.members.length ||
      new Set(team.members.map(m => m.tokenSha256)).size !== team.members.length)
    throw new Error("团队空间或成员配置无效");
  return team;
}

export function identify(req: IncomingMessage, team: TeamConfig): Identity {
  const header = req.headers.authorization ?? "";
  const [id, secret] = header.startsWith("Basic ")
    ? Buffer.from(header.slice(6), "base64").toString().split(":") : [undefined, /^Bearer (\S+)$/.exec(header)?.[1]];
  const hash = createHash("sha256").update(secret ?? "").digest();
  const member = secret && team.members.find(m => (!id || id === m.id) && timingSafeEqual(hash, Buffer.from(m.tokenSha256, "hex")));
  if (!member) throw new DeliveryError("请使用团队身份登录", 401);
  if ((req.headers.origin && new URL(req.headers.origin).host !== req.headers.host) ||
      req.headers["sec-fetch-site"] === "cross-site" ||
      (req.method === "POST" && !/^application\/json\b/i.test(req.headers["content-type"] ?? "")))
    throw new DeliveryError("仅接受同源 JSON 请求", 403);
  return { id: member.id, role: member.role };
}

// Keep standalone commands, demo data, PR creation, device and release APIs outside the team surface.
export function authorize(user: Identity, method: string | undefined, path: string) {
  if (method === "GET" && /^\/api\/jobs\/[\w-]+\/proposals$/.test(path)) return;
  if (method === "GET" && (!path.startsWith("/api/") ||
      /^\/api\/(?:requirements(?:\/[\w/-]+(?:\.png)?)?|project-replays(?:\/[a-f0-9-]+(?:\/[a-f0-9]{64}\.png)?)?|workspace\/overview|events(?:\/stream)?|jobs(?:\/[\w-]+)?|roi|session)$/.test(path))) return;
  if (method === "POST") {
    const role = user.role;
    if (role === "ci" && /^\/api\/jobs\/[\w-]+\/(claim|heartbeat|receipt|stopped)$/.test(path)) return;
    if (role === "rd" && /^\/api\/jobs\/[\w-]+\/(retry|cancel)$/.test(path)) return;
    if (role === "pm" && path === "/api/requirements") return;
    const action = /^\/api\/requirements\/[\w-]+\/([\w/-]+)$/.exec(path)?.[1] ?? "";
    if (role === "pm" && /^(revision|plan|clarify|clarifications\/[\w-]+)$/.test(action)) return;
    if (role === "designer" && /^(clarifications\/[\w-]+|ui-issues(?:\/[\w-]+\/(accept|reject))?)$/.test(action)) return;
    if (role === "qa" && /^qa\/bugs(?:\/[\w-]+\/(close|reject))?$/.test(action)) return;
    if (role === "rd" && /^(dev|automation|verification-plan|approve|(?:ui-issues|qa\/bugs)\/[\w-]+\/rd-resolve)$/.test(action)) return;
  }
  throw new DeliveryError("当前身份不能执行该操作", 403);
}

export function requireTeamDriver(config: AgenticConfig, mode: string) {
  const e = config.execution;
  const drivers = [...(mode !== "triad" ? [mode] : e.preset === "single-cli" ?
    [e.single_cli_driver ?? ""] : Object.values(e.role_routing)), ...e.fallback_chain];
  if (drivers.some(id => id === "mock" || !Object.hasOwn(e.drivers, id) || !e.drivers[id] || e.drivers[id].auth_mode === "local-login"))
    throw new DeliveryError("团队空间需要已授权的服务账号和真实执行器，请检查主驱动与回退链", 403);
}
