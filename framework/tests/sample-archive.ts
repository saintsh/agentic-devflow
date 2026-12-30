// Synthetic data for the UI tests only. Never load local review records during a build.
import type { ProductArchive } from "../apps/web-workbench/src/lib/product";
import { createHash } from "node:crypto";

const stamp = (id: string) => createHash("sha256").update("fixture/" + id).digest("hex");
export function readLocalArchive(): ProductArchive {
  const first = [1, 2, 3, 4].map(index => ({
    id: "example-" + index, status: "delivered" as const, stage: "generation" as const,
    receipt: stamp("receipt-" + index), tokens: 1000,
  }));
  return {
    pin: stamp("demo"), planned: 5, delivered: 4, first: 4, ms: 30000, tokens: 5001,
    goal: { firstPassBps: 8000, maxWallMs: 60000, maxTokensPerFirst: 2000 },
    rows: [...first, { id: "example-5", status: "clarify", stage: "analysis", tokens: 1001 }],
    members: [
      ...first.map(({id, receipt}) => ({ ticket: id, revision: 1, receipt })),
      { ticket: "example-6", revision: 2, receipt: stamp("replacement"), extraTitle: "示例订单详情" }
    ],
    replay: { ticket: "example-5", checks: 3, tests: 4, receipt: stamp("replay"), ms: 1500, tokens: 320 },
    phaseTokens: { analysis: 1200, acceptance: 1600, code: 2201 },
    gate: {
      releaseId: "example-release", integrationHash: stamp("integration"), kind: "isolated",
      count: 5, tests: 10, checks: 12, reviewed: 5, nativeBuild: false, runtime: false,
      blockers: ["identity", "build", "devices"], readyForApproval: false, canRelease: false,
    }
  };
}
