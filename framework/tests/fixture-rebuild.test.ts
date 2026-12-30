import { join } from "node:path";
import { it, expect } from "vitest";
import { recordMismatches, validFixtures } from "../packages/verifier-engine/native/fixture-contract.js";
import { RebuildSlots } from "../apps/control-plane/src/rebuild-slots.js";
import type { NativeFlow } from "@client-agent-os/core-types";

it("checks contextual nested record inputs without treating permitted scalar unions, partials or old tests as violations", () => {
  const sample = {
    file: join(process.cwd(), "virtual-plan.ts"),
    suite: "t",
    original: `
 type Entry={text:string; id:string};
 declare function page(a:{turns:{entry?:Entry; alt:Entry|string}[]}):void;
 page({turns:[{entry:"old",alt:"x"}]});
 `,
    parts: [
      { scope: "registered", tests: 'page({turns:[{entry:"new",alt:"text"}]});' },
      { scope: "holdout", tests: 'const key=7; page({turns:[{entry:key,alt:"x"}]});' },
      { scope: "valid", tests: 'page({turns:[{entry:{text:"y"},alt:"x"},{alt:"y"}]});' },
    ],
  };
  const result = recordMismatches([sample]);
  expect(result.map((f) => [f.scope, f.field])).toEqual([
    ["registered", "entry"],
    ["holdout", "entry"],
  ]);
  expect(JSON.stringify(result)).not.toContain("new");
  expect(() => recordMismatches([sample, sample])).toThrow();
  expect(() => recordMismatches([{ ...sample, parts: [{ scope: "bad", tests: "const a = (" }] }])).toThrow();
});
it("requires a current proof for v7 and retains earlier formats", () => {
  expect(validFixtures({ observations: "jest-read-v7" } as NativeFlow)).toBe(false);
  expect(validFixtures({ observations: "jest-read-v6" } as NativeFlow)).toBe(true);
});
it("shares a strict FIFO bound across workspaces and rechecks authority on admission", async () => {
  const slots = new RebuildSlots(2);
  let stale = false,
    live = 0,
    max = 0;
  const order: number[] = [];
  const job = (id: number) =>
    slots.run(
      () => {
        if (stale && id === 3) throw Error("expired");
      },
      async () => {
        live++;
        max = Math.max(max, live);
        order.push(id);
        await new Promise<void>((resolve) => setImmediate(resolve));
        live--;
        if (id === 1) throw Error("failure");
      }
    );
  const all = Promise.allSettled([1, 2, 3, 4, 5].map(job));
  stale = true;
  expect((await all).map((r) => r.status)).toEqual(["rejected", "fulfilled", "rejected", "fulfilled", "fulfilled"]);
  expect(max).toBe(2);
  expect(order).toEqual([1, 2, 4, 5]);
  expect(live).toBe(0);
  expect(() => new RebuildSlots(0)).toThrow();
  expect(() => new RebuildSlots(4)).toThrow();
});
