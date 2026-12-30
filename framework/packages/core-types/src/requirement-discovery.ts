import { z } from "zod";
import { replayFields } from "./project-replay.js";

const { label, hash, relative } = replayFields;
const text = label.refine(s => !/[\\/]|\b\w+\.(?:tsx?|jsx?|md)\b|\b(?:use[A-Z]\w+|[a-z]\w*\(\))/.test(s),
  "请使用业务描述，不指定代码入口或路径");
export const DeliveryRequestSchema = z.object({
  project: z.literal("Reference"), reqId: z.string().regex(/^[A-Za-z0-9_-]{1,64}$/),
  title: text, scenario: text, platforms: z.tuple([z.literal("ios"), z.literal("android")]),
  scope: z.literal("local-review-no-device"),
}).strict();
export type DeliveryRequest = z.infer<typeof DeliveryRequestSchema>;

export const LookupSchema = z.object({
  terms: z.array(z.string().regex(/^[a-z]{3,24}$/)).min(2).max(10).refine(a => new Set(a).size === a.length),
}).strict();
export const SelectionSchema = z.object({
  route: z.number().int().nonnegative(), document: z.number().int().nonnegative(), reason: label,
}).strict();
const name = z.string().regex(/^[a-zA-Z_]\w{0,79}$/).refine(s => !["__proto__", "constructor", "prototype"].includes(s));
export const ChildCountBindingSchema = z.object({
  collection: name, id: name, total: name, children: name, payload: name, parentId: name, rootId: name,
  row: name, owner: name, list: name, submit: name, open: name, refresh: name,
}).strict();
export type ChildCountBinding = z.infer<typeof ChildCountBindingSchema>;
export const DiscoverySchema = z.object({
  request: DeliveryRequestSchema, requestSha256: hash, lookup: LookupSchema, selection: SelectionSchema,
  catalogSha256: hash, routeCount: z.number().int().positive(), documentCount: z.number().int().positive(),
  reference: relative, referenceSha256: hash, hook: name, handler: name, callSites: z.number().int().positive(),
  links: z.array(z.object({ source: relative, symbol: name, sha256: hash, line: z.number().int().positive() }).strict()).min(1).max(3),
  affected: z.array(relative).min(1).max(12),
}).strict();
export type Discovery = z.infer<typeof DiscoverySchema>;
