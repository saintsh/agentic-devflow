import { it, expect } from "vitest";
import type { MediaApplication, NativeFlow } from "@client-agent-os/core-types";
import { sha256 } from "@client-agent-os/verifier-engine";
import { compileOrder, type BusinessModule } from "../apps/control-plane/src/business-contract.js";
import { mediaComposition } from "../apps/control-plane/src/media-composition.js";
import {
  admittedApplication,
  applicationPin,
  applicationMatches,
  matchesMediaContract,
  mediaCases,
  mediaChecks,
  mediaResult,
  passedMedia,
  providerChecks,
} from "../packages/verifier-engine/native/media-application.js";
import { forRequirement, type EvidenceRow, type ReuseProof } from "../packages/verifier-engine/native/runtime.js";
import { flowPrompt } from "../packages/cli-drivers/src/native-codex.js";

const pin = "c".repeat(64);
function order(id = "view", kind: "avatar" | "original" | "cover" = "original", media?: MediaApplication) {
  const service = (i: number): BusinessModule["services"][number] => ({
    service: id + "/show" + i,
    label: "图片" + i,
    seed: "https://cdn.example/" + id + i,
    read: (v: string | number) => ({ setup: "", expression: "show(" + JSON.stringify(v) + ")" }),
    change: () => ["return src;", "return '';"],
  });
  const plan: BusinessModule = {
    brief: {
      id,
      goal: "卡片加载",
      pages: ["预览", "相册"],
      operation: "异步加载",
      field: "图片",
      preserve: "保留原顺序",
      rule: { kind },
    },
    services: [service(0), service(1)],
    regression: "feature/old",
    index: pin,
    shared: "discover",
    media,
  };
  return compileOrder(plan, "/test", { head: "a".repeat(40), tree: pin });
}
const app: MediaApplication = { version: "media-v1", policy: "preserve", strategy: "guard", baseline: ["raw", "raw"] };
it("uses seven host-owned checks per unit and leaves the private table and export out of the agent brief", () => {
  const { card, request, base } = order();
  expect(card.application).toEqual({ checks: 14, conflicts: 4, strategy: "guard", policy: "preserve" });
  const prompt = flowPrompt("root", {
    title: request.title,
    prd: request.prdMarkdown,
    decisions: [],
    pages: base.pages,
    requests: base.requests,
    units: base.units,
  });
  expect(prompt).not.toContain("fullResolutionMediaUrl");
  for (const c of mediaCases("original", app)) expect(prompt).not.toContain(c.input);
  expect(request.prdMarkdown).toContain("签名地址须原样传递");
  const rule = forRequirement(["original"]);
  expect(matchesMediaContract(base, rule)).toBe(true);
  base.independent.cases = base.independent.cases.filter((c) => !c.method.startsWith("media "));
  expect(matchesMediaContract(base, rule)).toBe(false);
});
it("distinguishes the previous DTO behavior from the business requirement and a specific public rule", () => {
  const raw = mediaChecks("avatar", app, 0);
  const old = mediaChecks("avatar", { ...app, baseline: ["resolved", "raw"] }, 0);
  expect(old[0]?.baseline).toBe("assertion");
  expect(raw[0]?.baseline).toBe("pass");
  expect(raw[0]?.expected).toBe(old[0]?.expected);
  const explicit = mediaCases("avatar", { ...app, policy: "public-cdn" });
  expect(explicit[0]?.expected).toBe("https://assets.example.invalid/sea.jpg?imageMogr2/thumbnail/128x");
  expect(explicit[3]?.expected).toBe(explicit[3]?.input);
  expect(explicit.at(-1)?.expected).toContain("v=a%2Bb&v=2&imageMogr2/thumbnail/128x");
  expect(mediaCases("cover", app).at(-1)?.expected).toContain("600x");
});
it("refuses direct conflicts, partial data, provider drift and wrong kinds of errors", () => {
  const rule = forRequirement(["original"]);
  const plan = {
    rule,
    symbol: rule.symbol,
    test: rule.suite,
    source: "",
    suite: "",
    path: rule.path,
    mutant: "",
    digest: rule.digest,
    install: false,
    cases: rule.cases,
  };
  for (const strategy of ["guard", "direct"] as const) {
    const a = { ...app, strategy };
    const p = order("album", "original", a).base;
    const spec = { app: a, kind: "original" as const };
    const checks = providerChecks(spec, rule.symbol);
    const rows = checks.map(
      ({ conflict, method }): EvidenceRow => ({
        suite: plan.test,
        method,
        ...(conflict ? { kind: "assertion", via: "structured", matcher: "toEqual" } : { kind: "pass" }),
      })
    );
    const proof = {
      rows,
      fixture: sha256(checks.map((c) => c.body).join("\n")),
      contract: applicationPin(p, spec),
      conflicts: 4,
    };
    expect(applicationMatches(p, plan, proof)).toBe(true);
    expect(admittedApplication(p, plan, proof)).toBe(strategy === "guard");
    expect(applicationMatches(p, plan, { ...proof, rows: rows.slice(1) })).toBe(false);
    for (const kind of ["runtime", "missing", "skipped", "pass"] as const) {
      const other = structuredClone(proof);
      other.rows[1] = { ...other.rows[1]!, kind };
      expect(applicationMatches(p, plan, other)).toBe(false);
    }
    const swapped = structuredClone(proof);
    swapped.rows[0] = { ...rows[0]!, kind: "assertion", matcher: "toEqual", via: "structured" };
    expect(applicationMatches(p, plan, swapped)).toBe(false);
  }
});
function member(p: NativeFlow) {
  const rule = forRequirement(["original"]);
  const rows = [p.published, p.independent].flatMap((s) =>
    s.cases
      .filter((c) => c.method.startsWith("media "))
      .map((c) => ({ method: c.method, suite: s.suite, kind: "pass" as const }))
  );
  const reuse: ReuseProof = {
    digest: pin,
    mutant: pin,
    source: pin,
    rows: [],
    application: mediaResult(p, rule, rows),
  };
  return { p, rule, reuse, rows };
}
it("requires every receipt and joint witness, and rejects mixed policies regardless of order", () => {
  const a = member(order().base),
    b = member(order("feed").base),
    c = member(order("list", "original", { ...app, policy: "public-cdn" }).base);
  const all = [...a.rows, ...b.rows];
  const actual = mediaComposition([a, b], all);
  expect(actual).toMatchObject({ checks: 28, commonInputs: 7 });
  expect(mediaComposition([b, a], all.reverse())).toEqual(actual);
  expect(() => mediaComposition([a, b], all.slice(1))).toThrow(/unobserved/);
  for (const m of [
    [a, c],
    [c, a],
  ])
    expect(() => mediaComposition(m, [...a.rows, ...c.rows])).toThrow(/conflict/);
  b.p.independent.tests += " ";
  expect(passedMedia(b.p, b.rule, b.reuse.application)).toBe(false);
  expect(() => mediaComposition([a, b], all)).toThrow(/receipt/);
});
