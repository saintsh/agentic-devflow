import { afterEach, describe, expect, it } from "vitest";
import {
  RequirementLifecycleStore, applyVerification, computeReleaseReadiness, newCandidate, withinScope,
} from "@client-agent-os/durable-engine";
import { applyContract, changeScope, clarify, draftContract, parsePlannerOutput, specFor } from "../packages/durable-engine/src/acceptance.js";
import type { Execution } from "@client-agent-os/verifier-engine";
import { testCard } from "./acceptance-fixture.js";

const empty = {
  title: "双端购物车空列表提交保护与单测校验",
  prdMarkdown: "在 CheckoutReducerTest.kt 中补充一条独立回归测试：当购物车 items 为空时触发 SubmitOrder，isSubmitting 必须保持 false 且 totalCents 保持 0。只允许修改 CheckoutReducerTest.kt（或在 CheckoutContract.kt 补充文档注释），严禁修改 CheckoutScreen.kt 或删减现有测试。",
  platforms: ["android", "ios"] as ("android" | "ios")[],
};
const coupon = {
  ...empty, title: "优惠券金额上限保护与回归用例",
  prdMarkdown: "在 CheckoutReducerTest.kt 新增一条独立单测验证大额优惠券抵扣超过商品小计时总价归零且清除旧报错；在 CheckoutContract.kt 补充对应注释与边界守卫。严格遵守 DesignTokens，不要修改 CheckoutScreen.kt，不要删减任何已有测试。",
};
const method = "com.showcase.checkout.CheckoutReducerTest#submitEmpty";
const hints = { mviStateFields: ["items"], mviIntents: ["SubmitOrder"], methodHints: [1, 2].map(scenario => ({ scenario, method })) };
const stores: RequirementLifecycleStore[] = [];
function setup(input = empty) {
  const store = new RequirementLifecycleStore(":memory:");
  stores.push(store);
  const r = store.createRequirement(input);
  return { store, id: r.reqId, record: store.confirmClarifications(r.reqId) };
}
afterEach(() => { for (const store of stores.splice(0)) store.close(); });

describe("M1.1 · 业务断言与 JVM 复核", () => {
  it("keeps instructions and unrelated clarifications out of both historical pilots", () => {
    const { store, record, id } = setup();
    expect(record.techDesign?.changeScope).toBe("tests");
    expect(record.clarifications).toHaveLength(1);
    expect(JSON.stringify(record.clarifications)).not.toMatch(/优惠券|网络|大字体|埋点|\.kt/);
    expect(record.testCases.map(c => c.title)).toEqual([
      "当购物车 items 为空时触发 SubmitOrder，isSubmitting 必须保持 false",
      "当购物车 items 为空时触发 SubmitOrder，totalCents 保持 0",
    ]);
    expect(clarify("Checkout 订单明细")[0]?.question).not.toContain("抵扣");
    expect(() => store.updateClarification(id, "CL-01", "只允许修改 FooTest.kt")).toThrow(/业务结果/);
    expect(store.getRequirement(id)?.revision).toBe(1);
    const logic = setup(coupon).record;
    expect(logic.techDesign?.changeScope).toBe("shared");
    expect(logic.testCases.map(t => t.title)).toEqual(["大额优惠券抵扣超过商品小计时，总价归零", "大额优惠券抵扣超过商品小计时，清除旧报错"]);
    const main = "shared/src/commonMain/kotlin/CheckoutContract.kt";
    expect(withinScope(main, record)).toBe(false);
    expect(withinScope(main, logic)).toBe(true);
    expect(withinScope(main.replace("Contract", "Screen"), logic)).toBe(false);
    expect(withinScope("shared/src/iosMain/kotlin/Platform.kt", logic)).toBe(false);
    expect(changeScope("修改按钮样式，新增布局与单测")).toBe("standard");
    expect(changeScope("仅新增回归测试", "shared", true)).toBe("standard");
    expect(changeScope("只补单测，不修改业务逻辑，不修改界面")).toBe("tests");
    expect(changeScope("新增页面布局，仅补单测")).toBe("standard");
  });

  it("preserves the reviewed list when planning, rejects missing or out-of-range bindings", () => {
    const { record } = setup();
    const spec = specFor(record);
    const parse = (data: object) => parsePlannerOutput(JSON.stringify(data), spec);
    expect(parse({ ...hints, methodHints: [hints.methodHints[0]] })).toBeUndefined();
    expect(parse({ ...hints, methodHints: [...hints.methodHints, { scenario: 3, method }] })).toBeUndefined();
    expect(parse({ ...hints, reproTestScenarios: ["运行测试"] })).toBeUndefined();
    const plan = parse(hints)!;
    applyContract(record, plan);
    expect(record.testCases.map(t => t.suggestedMethods)).toEqual([[method], [method]]);
    expect(record.testCases[1]?.title).toContain("totalCents");
    expect(record.techDesign!.goldenMatrix).toHaveLength(2);
  });

  it("expands only shared slots and rejects mixed-up, duplicate and missing platform slots", () => {
    const { record } = setup({ ...empty, title: "购物车", prdMarkdown: "显示空态" });
    const spec = specFor(record);
    const draft = draftContract(spec);
    const slot = draft.goldenScreenshots[0]!;
    const parse = (...goldenScreenshots: unknown[]) => parsePlannerOutput(JSON.stringify({ ...draft, goldenScreenshots }), spec);
    const android = { ...slot, slotId: "android-empty" };
    const ios = { ...slot, slotId: "empty", platform: "ios" };
    applyContract(record, parse(android, ios, slot)!);
    expect(record.techDesign!.goldenMatrix.map(s => s.platform + "/" + s.slotId)).toEqual([
      "android/android-empty", "ios/empty", "android/default", "ios/default",
    ]);
    expect(parse(android)).toBeUndefined();
    expect(parse(ios, ios, slot)).toBeUndefined();
    expect(parse({ ...android, platform: "ios" }, slot)).toBeUndefined();
    expect(parse({ ...slot, platform: "harmonyos" }, slot)).toBeUndefined();
  });

  it("links only unique, passing, fully qualified JVM methods and never promotes an unsigned attempt", () => {
    const { record } = setup();
    applyContract(record, parsePlannerOutput(JSON.stringify(hints), specFor(record))!);
    const rc = record.candidate = newCandidate(record, testCard());
    const passed: Execution = { status: "passed", method: method + "[jvm]", reportSha256: "a".repeat(64) };
    const verify = (shared: Execution[], ok = true) => {
      applyVerification(record, { origin: "diagnostic", attemptId: "local", shared, platforms: [],
        diagnostic: { executed: true, passed: ok, errors: [] } });
      return rc.regression;
    };
    expect(verify([passed])?.cases.filter(c => c.matched)).toHaveLength(2);
    expect(computeReleaseReadiness(record)).toMatchObject({ readyForQa: false, readyForIntegration: false });
    for (const status of ["failed", "skipped", "error"] as const)
      expect(verify([{ ...passed, status }])?.complete).toBe(false);
    expect(verify([passed, { ...passed, method }])?.complete).toBe(false);
    expect(verify([{ ...passed, method: "other.Class#submitEmpty" }])?.complete).toBe(false);
    expect(verify([{ ...passed, reportSha256: "" }])?.complete).toBe(false);
    expect(verify([passed], false)?.complete).toBe(false);
    expect(verify([])?.complete).toBe(false);
    record.testCases[1]!.suggestedMethods!.push("Other#required");
    expect(verify([passed])?.cases.map(c => c.matched)).toEqual([true, false]);
    applyVerification(record, { origin: "untrusted", attemptId: "new", shared: [passed], platforms: [] });
    expect(rc.regression).toBeUndefined();
  });
});
