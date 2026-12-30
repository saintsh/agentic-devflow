import { it, expect, vi } from "vitest";
import { BundleQueue } from "../packages/verifier-engine/src/bundle-scheduler.js";
import { checkFixture } from "../packages/verifier-engine/native/fixtures.js";
import { semanticHints } from "../packages/verifier-engine/native/semantics.js";
import { observationControls } from "../packages/verifier-engine/native/preflight.js";

const original =
  "import {clearCacheForTests,resetOtherForTests} from '../entry';" +
  "import {read} from '../api';jest.mock('../api',()=>({read:jest.fn()}));" +
  "describe('cache',()=>{beforeEach(()=>{clearCacheForTests();});it('prior',()=>{jest.spyOn(Date,'now').mockRestore()})});";
const sample =
  "it('rollback',async()=>{const clock=jest.spyOn(Date,'now');try{clock.mockReturnValue(1000);const n=jest.mocked(read).mock.calls.length;await fetchData();expect(read).toHaveBeenCalledTimes(n+1);}finally{clock.mockRestore();clearCacheForTests();}});";
const check = (tests: string, source = original, v7 = true) =>
  checkFixture(
    { suite: "x/__tests__/entry.test.ts", original: source, tests },
    false,
    true,
    undefined,
    v7 ? "jest-read-v7" : "jest-read-v6"
  );

it("binds a single unconditional cache cleanup after a restored clock to the original hook", () => {
  expect(observationControls(true)).toBe(true);
  expect(semanticHints("", original).clockCleanups).toEqual(["clearCacheForTests"]);
  expect(check(sample)).toEqual([]);
  expect(check(sample, original, false)).toContain("jest-setup");
  expect(check(sample, original.replace("beforeEach", "it"))).toContain("jest-setup");
  expect(check(sample, original.replace("{clearCacheForTests,", "{alias as clearCacheForTests,"))).toContain(
    "jest-setup"
  );
  for (const cleanup of [
    "clearCacheForTests();clock.mockRestore();",
    "clock.mockRestore();resetOtherForTests();",
    "clock.mockRestore();clearCacheForTests(3);",
    "clock.mockRestore();clearCacheForTests?.();",
    "clock.mockRestore();clearCacheForTests();clearCacheForTests();",
    "clearCacheForTests();",
    "clock.mockRestore();return;",
    "clock.mockRestore();cache.clearCacheForTests();",
  ]) {
    expect(check(sample.replace("clock.mockRestore();clearCacheForTests();", cleanup))).toContain("jest-setup");
  }
  expect(check(sample.replace("const clock=", "const clearCacheForTests=evil;const clock="))).toContain("jest-setup");
  expect(check(sample.replace("await fetchData()", "await fetchData(clock)"))).toContain("jest-setup");
});

const normal = { load: 2, cores: 15, freeMiB: 8800, diskMiB: 120000 };
function gate() {
  let resolve!: () => void;
  const hold = new Promise<void>((r) => (resolve = r));
  return { hold, resolve };
}
const tick = () => new Promise<void>((r) => setImmediate(r));
it("overlaps different checkouts, preserves FIFO and revalidates queued work", async () => {
  const q = new BundleQueue("adaptive", () => normal);
  const a = gate(),
    b = gate(),
    calls: string[] = [];
  const send = (root: string, hold: Promise<void>) =>
    q.run(
      () => calls.push(root),
      async () => hold,
      root
    );
  const first = send("a", a.hold),
    second = send("b", b.hold);
  const stale = q.run(
    () => {
      throw Error("stale");
    },
    async () => {
      calls.push("bad");
    },
    "a"
  );
  const result = Promise.allSettled([first, second, stale, send("c", Promise.resolve())]);
  await tick();
  expect(calls).toEqual(["a", "b"]);
  expect(q.waiting).toBe(2);
  b.resolve();
  await tick();
  expect(calls).toEqual(["a", "b"]);
  a.resolve();
  expect((await result).map((r) => r.status)).toEqual(["fulfilled", "fulfilled", "rejected", "fulfilled"]);
  expect(calls).toEqual(["a", "b", "c"]);
  expect((await second).bundleAdmission?.active).toBe(2);
});
it("falls back to exclusive execution on pressure or absent telemetry", async () => {
  for (const [pressure, reason] of [
    [{ load: 30 }, "load"],
    [{ cores: 6 }, "cores"],
    [{ diskMiB: 25000 }, "disk"],
    [{ freeMiB: 256 }, "memory"],
    [{ load: NaN }, "unknown"],
    [null, "unknown"],
  ] as const) {
    const q = new BundleQueue("adaptive", () => {
      if (!pressure) throw Error();
      return { ...normal, ...pressure };
    });
    const g = gate(),
      next = vi.fn();
    const first = q.run(
        () => {},
        async () => g.hold,
        "a"
      ),
      second = q.run(next, async () => {}, "b");
    await tick();
    expect(next).not.toHaveBeenCalled();
    g.resolve();
    await first;
    expect((await second).bundleAdmission).toMatchObject({ ceiling: 1, active: 1, reason });
  }
});
it("keeps the checkout exclusive until both platform children settle on failure", async () => {
  const q = new BundleQueue("adaptive", () => normal),
    g = gate(),
    next = vi.fn();
  const failed = q.run(
    () => {},
    async (platform) => {
      if (platform === "ios") throw Error("ios");
      await g.hold;
    },
    "same"
  );
  const legacy = q.run(next, async () => {}),
    same = q.run(next, async () => {}, "same");
  const done = Promise.allSettled([failed, legacy, same]);
  await tick();
  expect(next).not.toHaveBeenCalled();
  g.resolve();
  expect((await done).map((r) => r.status)).toEqual(["rejected", "fulfilled", "fulfilled"]);
  expect(next).toHaveBeenCalledTimes(2);
  expect(q.waiting).toBe(0);
});
it("wakes after pressure clears without releasing the original pair", async () => {
  vi.useFakeTimers();
  try {
    let current = { ...normal, freeMiB: 512 };
    const q = new BundleQueue("adaptive", () => current),
      g = gate(),
      next = vi.fn();
    const first = q.run(
        () => {},
        async () => g.hold,
        "first"
      ),
      second = q.run(next, async () => {}, "other");
    await vi.advanceTimersByTimeAsync(0);
    expect(next).not.toHaveBeenCalled();
    current = normal;
    await vi.advanceTimersByTimeAsync(2001);
    expect(next).toHaveBeenCalledTimes(1);
    g.resolve();
    await Promise.all([first, second]);
    expect(vi.getTimerCount()).toBe(0);
  } finally {
    vi.useRealTimers();
  }
});
