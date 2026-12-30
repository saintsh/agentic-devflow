import { z } from "zod";

const text = z
  .string()
  .trim()
  .min(1)
  .max(180)
  .regex(/^[^\x00-\x1f]+$/);
export const ProductRequestSchema = z
  .object({
    title: text,
    prdMarkdown: z
      .string()
      .trim()
      .min(20)
      .max(5000)
      .regex(/^[^\x00-\x08\x0b-\x1f]+$/),
  })
  .strict();
export type ProductRequest = z.infer<typeof ProductRequestSchema>;
const name = z
  .string()
  .regex(/^[a-zA-Z_$][\w$]{0,99}$/)
  .refine((x) => !["constructor", "prototype", "__proto__"].includes(x));
const service = z.string().regex(/^[A-Za-z]\w{0,79}\/[A-Za-z]\w{0,99}$/);
const entry = z
  .object({
    service,
    symbol: name,
    label: text,
    page: text,
    caller: z
      .string()
      .max(230)
      .regex(/^(?:[\w-]+\/)+[\w-]+\.tsx?$/)
      .refine((s) => !s.includes("__")),
    impact: text,
  })
  .strict();
export const AnalysisSchema = z
  .object({
    operation: text,
    field: text,
    entries: z.tuple([entry, entry]),
    regression: service,
    // Exact excerpts allow the host to check coverage without interpreting model instructions.
    rules: z
      .array(
        z
          .object({
            quote: text,
            units: z
              .array(z.union([z.literal(0), z.literal(1)]))
              .min(1)
              .max(2),
          })
          .strict(),
      )
      .min(1)
      .max(24),
  })
  .strict();
export type ProductAnalysis = z.infer<typeof AnalysisSchema>;
export const ClarificationSchema = z.object({ question: text }).strict();

const scalar = z.union([z.string().max(512), z.number().finite(), z.boolean(), z.null()]);
function plain(value: unknown, depth = 0): boolean {
  if (depth > 9) return false;
  if (Array.isArray(value)) return value.length <= 40 && value.every((x) => plain(x, depth + 1));
  if (value && typeof value === "object")
    return (
      Object.getPrototypeOf(value) === Object.prototype &&
      Object.entries(value).every(([k, v]) => name.safeParse(k).success && plain(v, depth + 1))
    );
  return scalar.safeParse(value).success;
}
const scenario = z
  .object({
    args: z
      .array(z.unknown())
      .min(1)
      .max(8)
      .refine((a) => plain(a) && JSON.stringify(a).length <= 3000),
    path: z.array(z.union([name, z.number().int().min(0).max(100)])).max(8),
    expected: z.union([scalar, z.array(scalar).max(40)]),
    rule: z.number().int().min(0).max(23),
  })
  .strict();
const examples = z
  .object({ changes: z.array(scenario).min(3).max(8), preserves: z.array(scenario).min(2).max(6) })
  .strict();
export const AcceptanceSchema = z.object({ cases: z.tuple([examples, examples]) }).strict();
export type ProductAcceptance = z.infer<typeof AcceptanceSchema>;

export type ProductStage =
  | "received"
  | "analysis"
  | "acceptance"
  | "qualification"
  | "registration"
  | "queue"
  | "generation"
  | "public"
  | "target"
  | "independent"
  | "rebuild"
  | "receipt";
export type ProductStatus = {
  id: string;
  title: string;
  stage: ProductStage;
  start: string;
  finish?: string;
  status: "running" | "clarify" | "blocked" | "delivered" | "interrupted";
  reason?: string;
  question?: string;
  rules?: string[];
  pages?: string[];
  entries?: string[];
  contract?: string;
  registration?: string;
  request?: string;
  job?: string;
  receipt?: string;
  turns: number;
  codingCalls: number;
  recovered?: boolean;
  challenge?: { checks: number; status: "pass" | "blocked" };
  boundary?: "pass" | "blocked" | "not-applicable";
  calibrated?: boolean;
  tokens: number | null;
  tests?: number;
};

// Enable the extra postcondition only for a stated preservation rule. A
// mutation requirement must not silently turn into a pure-function contract.
export function requiresStableInput(text: string) {
  return /(?:不|别|禁止|避免)(?:应|得|要|能|可|允许)?(?:原地|直接)?(?:修改|改动|变更|改变|重排|覆盖|污染)(?:原始?|传入|输入|入参|参数|实参)|(?:输入|原始|传入|入参)[^。！？；\n]{0,12}(?:保持不变|保持原样|不得改动|不能被修改)|(?:do not|must not|never) (?:mutate|modify|change) (?:the )?(?:input|argument|original array)/i.test(
    text,
  );
}
