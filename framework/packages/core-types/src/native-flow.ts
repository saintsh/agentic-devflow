import { RoutingSchema } from "./model-routing.js";
import { z } from "zod";

const sha = z.string().regex(/^[0-9a-f]{64}$/);
const label = z.string().trim().min(1).max(200);
const file = z
  .string()
  .max(256)
  .regex(/^(?:[\w-]+\/)+[\w.-]+\.[jt]sx?$/)
  .refine((p) => !p.includes(".."));
const source = file.refine((p) => !p.includes("/__") && !/\.(test|spec)\./.test(p));
const test = file.refine((p) => /\/__tests__\/[\w.-]+\.test\.[jt]sx?$/.test(p));
const distinct = (keys: string[]) => new Set(keys.map((k) => k.toLowerCase())).size === keys.length;
const probe = z
  .object({
    suite: test,
    tests: z.string().min(1).max(32000),
    loads: z.array(source).max(12),
    cases: z
      .array(z.object({ method: label, baseline: z.enum(["pass", "assertion"]) }).strict())
      .min(2)
      .max(40),
  })
  .strict()
  .refine(
    (p) =>
      distinct(p.loads) &&
      distinct(p.cases.map((c) => c.method)) &&
      p.cases.some((c) => c.baseline === "assertion") &&
      p.cases.some((c) => c.baseline === "pass")
  );

// Host-controlled fault overlays run only against a read-only baseline.
const observation = z
  .object({
    unit: z.number().int().min(0).max(3),
    method: label,
    before: z.string().min(1).max(800),
    after: z.string().min(1).max(1200),
  })
  .strict()
  .refine((x) => x.before !== x.after);

const hostCase = z
  .object({
    method: label,
    tests: z.string().min(1).max(8000),
    baseline: z.enum(["pass", "assertion"]),
  })
  .strict();
const hostContract = z.discriminatedUnion("version", [
  z
    .object({
      version: z.literal("host-v1"),
      probes: z.array(hostCase).min(2).max(4),
      boundary: observation,
    })
    .strict(),
  z
    .object({
      version: z.literal("host-v2"),
      probes: z
        .array(hostCase.extend({ unit: z.number().int().min(0).max(3) }).strict())
        .min(2)
        .max(8),
      boundaries: z.array(observation).min(2).max(8),
    })
    .strict(),
]);
function enrolled(c: z.infer<typeof hostContract>, units: number) {
  if (c.version === "host-v1") {
    const target = c.probes[c.boundary.unit];
    return c.probes.length === units && target?.method === c.boundary.method && target.baseline === "assertion";
  }
  // One probe per edit. A green probe checks compatibility, a red probe
  // demonstrates the intended behavior change. Every unit participates.
  return (
    distinct(c.probes.map((p) => p.method)) &&
    distinct(c.boundaries.map((b) => b.method)) &&
    c.probes.length === c.boundaries.length &&
    c.probes.some((p) => p.baseline === "assertion") &&
    new Set(c.probes.map((p) => p.unit)).size === units &&
    c.boundaries.every((b) => b.unit < units && c.probes.some((p) => p.unit === b.unit && p.method === b.method))
  );
}

const names = z.array(z.string().regex(/^[a-zA-Z_$][\w$]{0,119}$/)).max(64);
// The browser only selects an enrolled module. Paths, cases and budgets are host-owned.
const application = z.object({
  version: z.literal("media-v1"),
  policy: z.enum(["preserve", "public-cdn"]),
  strategy: z.enum(["direct", "guard"]),
  baseline: z.tuple([z.enum(["raw", "resolved"]), z.enum(["raw", "resolved"])]),
}).strict();
export type MediaApplication = z.infer<typeof application>;

export const NativeFlowSchema = z
  .object({
    version: z.literal("reference.flow.v1"),
    mode: z.literal("review"),
    module: z.string().regex(/^reference\/[\w-]+(?:\/[\w-]+)*$/),
    repo: z.string().min(1),
    head: z.string().regex(/^[a-f0-9]{40}$/),
    tree: sha,
    requirement: sha,
    pages: z.array(label).min(2).max(6),
    requests: z.array(label).min(1).max(8),
    units: z
      .array(z.object({ name: label, source, test,
          shared: z.object({ version: z.enum(["reference.image.v1", "reference.opaque.v1", "reference.display.v1", "reference.original.v1", "reference.avatar.v1", "reference.campaign.v1", "reference.numeric-role.v1", "reference.cover.v1", "reference.command.v1", "reference.author.v1"]), digest: sha, index: sha.optional(), caller: z.literal("caller-v1").optional(), application: application.optional() }).strict().optional(),
          callCounters: names.optional(),
          firstArguments: names.optional(),
          semantics: z.object({ syncThrows: names, callbacks: names, jobs: names,
            clockCleanups: names.optional(), setupAliases: z.array(z.object({
              subject: z.string().regex(/^[a-zA-Z_$][\w$]{0,119}$/),
              alias: z.string().regex(/^[a-zA-Z_$][\w$]{0,119}$/),
            }).strict()).max(64).optional()
          }).strict().optional()
        }).strict())
      .min(2)
      .max(4),
    // Opt-in trial. One model draft, then at most one host-owned fixture adjustment.
    routing: RoutingSchema.optional(),
    governance: sha.optional(),
    observations: z.enum(["jest-read-v3", "jest-read-v4", "jest-read-v5", "jest-read-v6", "jest-read-v7"]).optional(),
    contract: hostContract.optional(),
    trust: z
      .object({
        version: z.literal("async-v1"),
        published: observation,
        independent: observation,
      })
      .strict()
      .optional(),
    preflight: z.literal("jest-v1").optional(),
    calibration: z.literal("fixture-v1").optional(),
    regression: z.array(test).min(1).max(20),
    published: probe,
    independent: probe,
  })
  .strict()
  .refine(
    (p) =>
      (!p.governance || !!p.observations) &&
      (!p.observations || !!p.routing) &&
      p.units.every((u) =>
        (p.observations === "jest-read-v5" || p.observations === "jest-read-v6" || p.observations === "jest-read-v7") === !!u.callCounters &&
        (p.observations === "jest-read-v6" || p.observations === "jest-read-v7") === !!u.firstArguments &&
        (p.observations === "jest-read-v7") === !!u.semantics &&
        (!u.firstArguments || (u.firstArguments.every(n => u.callCounters?.includes(n)) &&
          new Set(u.firstArguments).size === u.firstArguments.length &&
          new Set(u.callCounters).size === u.callCounters?.length))
      ) &&
      (!p.routing || p.contract?.version === "host-v2") &&
      (!p.trust ||
        (p.preflight === "jest-v1" &&
          (["published", "independent"] as const).every(
            (name) =>
              p.trust![name].unit < p.units.length &&
              p[name].cases.some((c) => c.method === p.trust![name].method && c.baseline === "pass")
          ))) &&
      (!p.contract || (p.trust && p.calibration === "fixture-v1" && enrolled(p.contract, p.units.length))) &&
      distinct(p.pages) &&
      distinct(p.requests) &&
      distinct(p.units.map((u) => u.name)) &&
      distinct(p.units.flatMap((u) => [u.source, u.test])) &&
      distinct(p.regression) &&
      p.published.suite !== p.independent.suite &&
      p.independent.loads.length > 0 &&
      [p.independent, p.published].every((probe) => distinct([...probe.loads, ...p.units.map((u) => u.source)]))
  );
export type NativeFlow = z.infer<typeof NativeFlowSchema>;

// Host-owned contract shared by the native CLI prompt and the fixture validator.
export const flowTestCapabilities = {
  version: "reference.flow.tests.v2",
  callCount: "toHaveBeenCalledTimes",
  rejected: ["toThrow", "toBe"],
  mockResponses: [
    "mockResolvedValue",
    "mockResolvedValueOnce",
    "mockRejectedValue",
    "mockRejectedValueOnce",
    "mockReturnValue",
    "mockReturnValueOnce",
  ],
  timer: { advance: "advanceTimersByTime", pending: "getTimerCount", maxMs: 60000, assertion: "toBe" },
} as const;

export const observationContract = {
  version: "jest-read-v3",
  count: "const n = jest.mocked(read).mock.calls.length; expect(read).toHaveBeenCalledTimes(n + 1);",
  projection: "expect(jest.mocked(read).mock.calls.map(([value]) => value)).toEqual(['entry']);",
  guidance:
    "Only observe existing named imports registered with a direct jest.fn() in a literal module factory. A block factory may declare error classes then return the literal. Keep the const and count assertion in the same top-level test. Only map the first argument directly into a standalone toEqual array assertion. Do not save, pass on or modify call arrays or use other callbacks. Adapt the example to the actual behavior.",
} as const;

// Separate capability from v3 so historical hosts cannot inherit broader evidence.
export const rejectionContract = {
  version: "jest-read-v4",
  guidance: "Limit reads to the target files, relevant callers and necessary types. Avoid repeated output. " +
    "For rejected promises use a direct awaited assertion on the imported service or its local const result. " +
    "Pass a local const Error through the loader or pending Promise. Use an exact literal message with rejects.toThrow for a required error. " +
    "Keep an unchanged success or failure control. Do not catch and discard exceptions.",
} as const;

export const counterContract = {
  version: "jest-read-v5",
  guidance: "Each unit's callCounters is the full list of named imports eligible for scalar call counts in that test. " +
    "Only for a listed name use const n = jest.mocked(read).mock.calls.length and expect(read).toHaveBeenCalledTimes(n + 1). " +
    "For all others test the returned business state. Avoid mock internals, teardown, new helpers and test-only changes to production.",
} as const;
export const semanticContract = {
  version: "jest-read-v7",
  rejection: "For async errors prefer const [r] = await Promise.allSettled([request]); expect(r?.status === 'rejected' && r.reason instanceof Error && r.reason.message === 'required message').toEqual(true). For races attach handlers before advancing the other request, preserve concurrency, check the exact slot and validate every outcome. Never accept a fulfilled Error or unrelated rejection. Use the required message/code, never just truthiness or rejects.toBe(error).",
  rules: [
    "Trace fixture builders all the way through their defaults and earlier expectations. Emptying one list does not clear sibling data. Compare precedence with and without the preferred source before asserting a fallback. Never copy the candidate result as an expectation.",
    "Where URLs are involved check both Node and React Native behavior. Do not assume URL.pathname normalizes dot segments or URL.search ignores question marks in fragments. Test empty queries, fragment-only URLs, dot paths and real query values against the original product constraints.",
    "Check original and proposed behavior separately before emitting each test. The per-unit semantics lists are syntax hints, not exhaustive.",
    "syncThrows lists functions with explicit synchronous throws. If old code can throw instead of returning, a direct call can crash before expect. Prefer a returned state regression. For a known synchronous error compare an exact tagged outcome, rethrow any unexpected exception. Never swallow a failure.",
    "Read the existing test harness first. callbacks are arrays of functions (queue[0]()), jobs are arrays of records (queue[0].run()). Check each new local array's actual element type and all fixture properties before use. Keep doubles type-correct.",
    "For a permitted Date.now spy restore the clock first. Only an existing no-argument helper explicitly listed in clockCleanups may follow mockRestore in finally. No other statements, catches or aliases.",
    "Prefer existing setupAliases for response setup only. Count on the listed imported subject, never on its alias. Appended tests run outside nested hooks. Isolate state and pending responses in each test.",
    "Use separate top-level tests for a stable positive control and regressions. On the original code each test must either pass or reach an actual assertion mismatch. No runtime errors, undefined access, missing methods or leaked rejections.",
  ],
} as const;

export const testGenerationContract = {
  version: "jest-read-v6",
  comparison: { maxDepth: 3, maxNodes: 64 },
  review: [
    "Before writing tests, identify one existing successful behavior and one old failing behavior in the supplied fixtures.",
    "Submit at least THREE separate top-level it blocks across the two files. Include a standalone unchanged positive control that passes on BOTH versions. Keep regression assertions in different tests.",
    "For async errors use await expect(service(...)).rejects.toThrow('exact message') with a literal message. Never use rejects.toBe(error). No swallowed errors.",
    "Prefer return values. Per file, callCounters authorizes counts ONLY. firstArguments separately authorizes mapping the first argument. All other reads of mock internals are forbidden. Do not store or pass call arrays.",
    "Final self-check: trace the old and new outcomes, including existing mocks, for every new it. One entire it must stay green, at least one must fail by assertion on old and all must pass on new."
  ],
} as const;
