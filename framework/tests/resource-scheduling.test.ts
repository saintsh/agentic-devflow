import { it, expect, vi } from "vitest";
import { RebuildSlots, generationSlots } from "../apps/control-plane/src/rebuild-slots.js";
import { BundleQueue } from "../packages/verifier-engine/src/bundle-scheduler.js";
import { routedMetrics, budgetPrompt } from "@client-agent-os/cli-drivers";

function gatePromise() {
  let resolve!: () => void;
  const promise = new Promise<void>((release) => {
    resolve = release;
  });
  return { promise, resolve };
}

const normal = { cores: 8, load: 3, freeMiB: 7000, bundleBacklog: 0 };
const check = () => {};
it("shrinks on pressure, preserves FIFO through cancellation, wakes without another release", async () => {
  vi.useFakeTimers();
  try {
    let sample = normal;
    const pool = new RebuildSlots(3, "adaptive", () => sample);
    const order: number[] = [];
    const gates = Array.from({ length: 6 }, () => gatePromise());
    let cancelled = false;
    const job = (i: number) =>
      pool.run(
        () => {
          if (i === 3 && cancelled) throw Error("expired");
        },
        async (_, a) => {
          order.push(i);
          await gates[i]!.promise;
          return a;
        }
      );
    const first = [job(0), job(1), job(2)];
    sample = { ...normal, freeMiB: 800 };
    const later = Promise.allSettled([job(3), job(4), job(5)]);
    cancelled = true;
    gates[0]!.resolve();
    gates[1]!.resolve();
    await Promise.all(first.slice(0, 2));
    expect(order).toEqual([0, 1, 2]);
    sample = { ...normal, bundleBacklog: 1 };
    await vi.advanceTimersByTimeAsync(2001);
    expect(order).toEqual([0, 1, 2, 4]);
    sample = normal;
    await vi.advanceTimersByTimeAsync(2001);
    expect(order).toEqual([0, 1, 2, 4, 5]);
    gates.forEach((g) => g.resolve());
    expect(await later).toMatchObject([
      { status: "rejected" },
      { value: { ceiling: 2, active: 2, reason: "bundles" } },
      { value: { ceiling: 3, active: 3 } },
    ]);
    await Promise.all(first);
    expect(vi.getTimerCount()).toBe(0);
  } finally {
    vi.useRealTimers();
  }
});
it("bounds admissions when load or memory readings fluctuate or disappear", async () => {
  for (const [delta, ceiling] of [
    [{ load: 13 }, 1],
    [{ load: 8 }, 2],
    [{ freeMiB: 2000 }, 1],
    [{ freeMiB: 2048 }, 2],
    [{ bundleBacklog: 2 }, 1],
    [{ cores: 0 }, 1],
    [{}, 3],
  ] as const) {
    for (const limit of [1, 2, 3]) {
      const q = new RebuildSlots(limit, "adaptive", () => ({ ...normal, ...delta }));
      expect(await q.run(check, async (_, d) => d.ceiling)).toBe(Math.min(ceiling, limit));
    }
  }
  expect(
    await new RebuildSlots(3, "adaptive", () => {
      throw Error();
    }).run(check, async (_, d) => d)
  ).toMatchObject({ reason: "unknown", ceiling: 1 });
});
it("releases generation while downstream is blocked; counts only waiting bundle pairs on failure", async () => {
  const q = new BundleQueue(),
    gate = gatePromise();
  const first = q.run(check, async () => gate.promise);
  await Promise.resolve();
  const second = q.run(
    () => {
      throw Error("cancelled");
    },
    async () => {}
  );
  expect(q.waiting).toBe(1);
  let active = 0,
    peak = 0;
  await Promise.all(
    Array.from({ length: 5 }, () =>
      generationSlots.run(check, async () => {
        peak = Math.max(peak, ++active);
        await Promise.resolve();
        active--;
      })
    )
  );
  expect(peak).toBe(3);
  gate.resolve();
  await first;
  await expect(second).rejects.toThrow("cancelled");
  expect(q.waiting).toBe(0);
});
it("measures exact completed command repeats and cross-output long lines without persisting content", () => {
  const secret = "私".repeat(32);
  const parse = (items: unknown[]) =>
    routedMetrics(
      [
        ...items.map((item) =>
          JSON.stringify({ type: "item.completed", item: { type: "command_execution", ...(item as object) } })
        ),
        JSON.stringify({ type: "turn.completed", usage: {} }),
      ].join("\n"),
      {
        version: "routing-v1",
        mode: "experiment",
        arm: "sol-low",
        risk: { crossRequestIdentity: false, asynchronousLifecycle: false },
      }
    );
  const data = parse([
    { command: secret, aggregated_output: secret + "\n" + secret },
    { command: secret, aggregated_output: secret },
  ]);
  expect(data.context).toMatchObject({
    measuredOutputs: 2,
    toolBytes: 289,
    repeatedLineBytes: 96,
    repeatedCommands: 1,
  });
  expect(JSON.stringify(data)).not.toContain(secret);
  expect(parse([{}]).context).toMatchObject({ toolBytes: null, repeatedCommands: null, repeatedLineBytes: null });
});
it("compacts only plain v7 drafts, retaining clarification, capability and host restrictions", () => {
  const request = {
    title: "new",
    prd: "my prd",
    decisions: ["my prd", "preserve me", "preserve me"],
    contract: "host-v2" as const,
    pages: [],
    requests: [],
    units: [
      {
        name: "one",
        source: "x",
        test: "y",
        callCounters: [],
        firstArguments: [],
        semantics: { callbacks: [], syncThrows: [], jobs: [] },
      },
    ],
  };
  const p = budgetPrompt("/rn", request, "jest-read-v7");
  expect(JSON.parse(p.split("\n")[1]!)).toEqual({ ...request, decisions: ["preserve me"] });
  expect(p).toContain("No Git, devices");
  expect(p).toContain("3-4 shell");
  expect(budgetPrompt("/rn", request, "jest-read-v6")).not.toContain("3-4 shell");
});
