import { DeliveryError } from "@client-agent-os/durable-engine";
import { digest } from "@client-agent-os/verifier-engine";
import type { CheckFamily } from "./business-contract.js";

// Operator-owned, closed vocabulary. Evidence identifies a reviewed defect,
// never an expression, test body, model hint or permission supplied by a ticket.
export type Pattern = "ipv6-host" | "serialized-id";
export type Evidence = {
  pattern: Pattern;
  module: string;
  receipt: string;
  patch: string;
  evidence: string;
  disposition: "confirmed" | "revoked";
};
export type DefectHistory = {
  version: "reference.prevention.v1";
  runtime: string;
  expiresAt: string;
  items: Evidence[];
};
export type Prevention = {
  field: "remote-image" | "opaque-id" | "other";
  // Pinned independently by the host. Re-read the registry on every use.
  pin: string;
  read: () => DefectHistory;
};
const patterns = {
  "ipv6-host": {
    label: "图片地址中的 IPv6 主机",
    criterion:
      "方括号中的主机必须是合法 IPv6 地址。跳过畸形地址，保留合法 IPv6 图片和签名参数，兼容目标 RN 的 URL 能力。",
    reject: ["https://[:]/clip.mp4", "https://[:::]/logo.png"],
    keep: ["https://[2001:db8::1]/clip.mp4", "https://[::1]/a.png?sig=a%2Fb"],
  },
  "serialized-id": {
    label: "被序列化为字符串的无效标识",
    criterion:
      '裁边后的标识若等于字面字符串 "null"、"undefined" 或 "[object Object]"，必须跳过该项。保留其他合法标识，包括非全零的前导零和原始大小写。',
    reject: ["null", "undefined", "[object Object]"],
    keep: ["0073", "nullKey"],
  },
} as const;
const hash = (s: string) => typeof s === "string" && /^[a-f0-9]{64}$/.test(s);
function requireValid(ok: unknown): asserts ok {
  if (!ok) throw new DeliveryError("历史缺陷凭据、有效期或适用范围已变化，请重新预检", 409);
}

export function preventionPlan(policy: Prevention, rules: CheckFamily[], now = Date.now()) {
  const h = policy.read();
  requireValid(
    h &&
      h.version === "reference.prevention.v1" &&
      hash(h.runtime) &&
      hash(policy.pin) &&
      policy.pin === digest(h) &&
      Date.parse(h.expiresAt) > now &&
      Array.isArray(h.items) &&
      h.items.length > 0 &&
      h.items.length <= 256
  );
  const receipts = new Set<string>();
  for (const item of h.items) {
    requireValid(
      item &&
        Object.hasOwn(patterns, item.pattern) &&
        typeof item.module === "string" &&
        /^reference\/[a-z][a-z0-9-]{1,60}$/.test(item.module) &&
        ["confirmed", "revoked"].includes(item.disposition) &&
        [item.receipt, item.patch, item.evidence].every(hash) &&
        !receipts.has(item.receipt)
    );
    receipts.add(item.receipt);
  }
  requireValid(["remote-image", "opaque-id", "other"].includes(policy.field));
  if (policy.field === "other") return;
  const image = policy.field === "remote-image";
  const key: Pattern = image ? "ipv6-host" : "serialized-id";
  requireValid(rules.some((r) => (image ? r.kind === "https" || r.kind === "thumbnail" : r.kind === "nonzero")));
  const matches = h.items.filter((r) => r.pattern === key && r.disposition === "confirmed");
  if (!matches.length) return;
  const pattern = patterns[key];
  const explicit = rules.flatMap((r) => (r.kind === "exclude" ? r.values : []));
  requireValid(!pattern.keep.some((v) => explicit.includes(v)));
  // A later revision can promote a historical guard to a primary requirement.
  // Preserve all other cases, including positive controls, exactly once.
  const cases = [
    ...pattern.reject.filter((v) => !explicit.includes(v)).map((input) => ({ input, expected: false })),
    ...pattern.keep.map((input) => ({ input, expected: true })),
  ];
  const stamp = digest([policy.pin, policy.field, key, pattern]);
  return {
    runtime: h.runtime,
    stamp,
    criterion: pattern.criterion,
    cases,
    lineage: { runtime: h.runtime, pin: policy.pin, stamp, pattern: key, evidence: matches },
    summary: { label: pattern.label, sources: new Set(matches.map((x) => x.module)).size, checks: cases.length * 2 },
  };
}
