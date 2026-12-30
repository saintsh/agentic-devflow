import { createHash } from "node:crypto";
import {
  CandidateManifestSchema, ManifestInputSchema, type CandidateManifest, type ManifestInput,
} from "@client-agent-os/core-types";

export const policy = { version: "m0.1", maxDiffRatioPct: 1.5, target: "device", baseline: "figma-version" } as const;
export const sha256 = (data: string | Buffer) => createHash("sha256").update(data).digest("hex");

export function canonical(value: unknown): string {
  return JSON.stringify(value, (_, v) => v && typeof v === "object" && !Array.isArray(v)
    ? Object.fromEntries(Object.keys(v).sort().map(k => [k, v[k]])) : v);
}
export const digest = (value: unknown) => sha256(canonical(value));

export function unique(keys: string[], label: string) {
  if (keys.length !== new Set(keys).size) throw new Error(label + "重复");
}

export function freezeManifest(input: ManifestInput): CandidateManifest {
  const data = ManifestInputSchema.parse(input);
  const { baseRevision, patch, treeHash, platforms, contract, cases, visualMatrix, plan, revision } = data;
  if (!patch.trim()) throw new Error("缺少源码差异");
  unique(platforms, "目标平台");
  unique(cases.map(t => t.caseId), "验收项");
  unique(visualMatrix.map(s => canonical([s.platform, s.slotId])), "视觉状态编号");
  unique(plan.targets.map(t => t.platform), "构建目标");
  unique(plan.baselines.map(s => canonical([s.platform, s.slotId])), "视觉基线");
  unique(plan.mappings.map(canonical), "用例映射");
  if (cases.some(t => t.version !== revision) ||
      platforms.some(p => !visualMatrix.some(s => s.platform === p)) ||
      [...visualMatrix, ...plan.targets].some(s => !platforms.includes(s.platform)) ||
      plan.targets.some(t => t.smokeMethod === t.integrationMethod) ||
      plan.mappings.some(m => !cases.some(c => c.caseId === m.caseId) ||
        (m.scope !== "shared" && !platforms.includes(m.scope)))) throw new Error("用例版本、目标平台或测试方法与验收契约不一致");
  for (const b of plan.baselines) {
    const slot = visualMatrix.find(s => s.platform === b.platform && s.slotId === b.slotId);
    if (!slot || b.locale !== slot.locale || b.screen !== slot.screen || b.deviceProfile !== slot.deviceProfile ||
        /^(demo|figma-demo|local-token)/i.test(b.fileKey)) throw new Error("非正式设计基线或状态与契约不符 · " + b.slotId);
    if (contract.figmaUrl) {
      const url = new URL(contract.figmaUrl);
      if (!/(^|\.)figma\.com$/i.test(url.hostname) || url.pathname.split("/")[2] !== b.fileKey)
        throw new Error("基线与需求的设计文件不一致");
    }
  }
  const hashes = {
    sourceHash: digest({ baseRevision, patch, treeHash }),
    contractHash: digest({ revision, contract, platforms, cases }),
    designHash: digest({ visualMatrix, baselines: plan.baselines }),
    apiHash: digest(plan.apiVersion), testPlanHash: digest({ cases, mappings: plan.mappings, targets: plan.targets }),
    policyHash: digest(policy),
  };
  return { ...data, ...hashes, manifestHash: digest({ ...data, ...hashes }) };
}

export function verifyManifest(raw: unknown) {
  const manifest = CandidateManifestSchema.parse(raw);
  const input = ManifestInputSchema.strip().parse(manifest);
  const expected = freezeManifest(input);
  if (canonical(expected) !== canonical(manifest)) throw new Error("候选清单、输入摘要或验收策略不一致");
  return expected;
}
