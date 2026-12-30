import { existsSync, mkdtempSync, realpathSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { GrantSchema, NativeFlowSchema, type GrantRule, type RoutingReport } from "@client-agent-os/core-types";
import { DeliveryError, type RequirementLifecycleStore } from "@client-agent-os/durable-engine";
import { digest } from "@client-agent-os/verifier-engine";
import {
  nativeSnapshot,
  sharedPlan,
  targetRuntime,
  withCallCounters,
  type FlowReport,
} from "@client-agent-os/verifier-engine/native";
import { dispatchableFlowPlan } from "./native-flow.js";
import { chooseRoute, governedProfile, scopeOf } from "./governance.js";
import { runVerificationWorker } from "./native-drafts.js";
import { compileOrder, type BusinessModule, type ChangeSource, type CompiledOrder } from "./business-contract.js";
import { readReplayFile } from "./quality-replay.js";
import type { EnterpriseDirectory } from "./enterprise-directory.js";
import type { RegistrationCard } from "./enterprise-client.js";

export type WorkOrder = {
  module: BusinessModule;
  source?: ChangeSource;
  repo: string;
  snapshot: { head: string; tree: string };
};
export function buildOrder(input: WorkOrder) {
  const order = compileOrder(input.module, input.repo, input.snapshot, input.source);
  if (order.history) requireMatch(order.history.runtime === targetRuntime(input.repo).fingerprint);
  if (order.card.shared) {
    try {
      sharedPlan({ ...order.base, observations: "jest-read-v7" });
    } catch {
      throw new DeliveryError("工程公共能力版本、接口或测试已变化，请重新预检", 409);
    }
  }
  return order;
}

function requireMatch(ok: unknown): asserts ok {
  if (!ok) throw new DeliveryError("需求或验收凭据已变化，请重新核对业务范围");
}
function route(order: CompiledOrder, rule: GrantRule, report: RoutingReport) {
  requireMatch(
    rule.module === order.base.module &&
      rule.scope === scopeOf(order.base) &&
      typeof rule.pilotCandidate === "object" &&
      rule.pilotCandidate.role === "scheduled" &&
      rule.pilotCandidate.verification === "jest-read-v7"
  );
  return NativeFlowSchema.parse({
    ...order.base,
    units: withCallCounters(order.base, true, true),
    routing: chooseRoute(report, rule),
    observations: "jest-read-v7",
  });
}

// The operator preauthorizes a scope, never user-entered shell commands.
// Qualification proves the old behaviour and control mutations without a CLI call.
export async function qualifyOrder(
  input: WorkOrder,
  rule: GrantRule,
  report: RoutingReport,
  hidden: string[],
  signal: AbortSignal
) {
  const order = buildOrder(input),
    profile = route(order, rule, report);
  requireMatch(digest(nativeSnapshot(input.repo)) === digest(input.snapshot));
  const proof = await runVerificationWorker<FlowReport>(
    { flow: { profile, stage: "plan", privatePaths: hidden } },
    signal
  );
  if (!dispatchableFlowPlan(profile, proof))
    throw new DeliveryError("业务基线或验收反例未通过 " + proof.check.issues.join(","));
  return proof;
}

// The browser receives only business criteria and a digest. Profiles, workers
// and verification code always stay on the trusted side of the boundary.
export function materializeOrder(
  directory: string,
  input: WorkOrder,
  proof: FlowReport,
  authorized: unknown,
  report: RoutingReport
) {
  const order = buildOrder(input),
    grant = GrantSchema.parse(authorized);
  const rule = grant.rules.find((r) => r.module === order.base.module);
  requireMatch(rule && rule.proof === digest(proof) && grant.identity && grant.archive === report.digest);
  requireMatch(dispatchableFlowPlan(route(order, rule, report), proof));
  const profile = governedProfile(order.base, grant, report);
  const files: Record<string, unknown> = {
    "profile.json": profile,
    "governance.json": { grant, proof },
    "registration.json": {
      version: "workbench.registration.v1",
      card: order.card,
      brief: input.module.brief,
      history: order.history,
      scope: rule.scope,
      policy: digest(grant),
      proof: rule.proof,
      source: input.source,
    },
  };
  const dest = resolve(directory),
    root = realpathSync(dirname(dest));
  requireMatch(
    dirname(dest) === root &&
      dest !== input.repo &&
      !dest.startsWith(input.repo + "/") &&
      realpathSync(input.repo) === input.repo
  );
  if (!existsSync(dest)) {
    const tmp = mkdtempSync(join(root, ".register-"));
    try {
      for (const [name, value] of Object.entries(files))
        writeFileSync(join(tmp, name), JSON.stringify(value, null, 2) + "\n", { flag: "wx", mode: 0o600 });
      renameSync(tmp, dest);
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  }
  requireMatch(realpathSync(dest) === dest);
  for (const [name, value] of Object.entries(files))
    requireMatch(digest(readReplayFile(join(dest, name))) === digest(JSON.parse(JSON.stringify(value))));
  return {
    nativeFlowFile: join(dest, "profile.json"),
    governanceFile: join(dest, "governance.json"),
    businessOrder: input,
  };
}

export function workbenchRegistration(input: WorkOrder, path: string) {
  const profile = NativeFlowSchema.parse(readReplayFile(path));
  const file = join(dirname(path), "registration.json");
  const record = readReplayFile(file) as {
    version: string;
    card: RegistrationCard;
    policy: string;
    scope: string;
    proof: string;
    source?: ChangeSource;
    brief: unknown;
    history?: CompiledOrder["history"];
  };
  const stamp = digest(record);
  const order = buildOrder(input);
  requireMatch(
    record.version === "workbench.registration.v1" &&
      record.policy === profile.governance &&
      record.scope === scopeOf(profile) &&
      record.scope === scopeOf(order.base) &&
      digest(record.card) === digest(JSON.parse(JSON.stringify(order.card))) &&
      digest(record.history ?? null) === digest(order.history ?? null) &&
      digest(record.brief) === digest(input.module.brief) &&
      digest(record.source ?? null) === digest(input.source ?? null)
  );
  const id = "REQ-" + digest([profile.governance, order.card.key]).slice(0, 16).toUpperCase();
  const assertCurrent = (checkSnapshot = false) => {
    // An importer or filesystem error may contain local paths or private
    // evidence. Only expose a stable conflict to the HTTP client.
    try {
      requireMatch(
        digest(readReplayFile(file)) === stamp &&
          digest(readReplayFile(path)) === digest(profile) &&
          buildOrder(input).card.key === order.card.key &&
          (!checkSnapshot || digest(nativeSnapshot(input.repo)) === digest(input.snapshot))
      );
    } catch {
      throw new DeliveryError("无法确认当前验收凭据，请重新预检", 409);
    }
  };
  const register = (store: RequirementLifecycleStore, directory: EnterpriseDirectory, raw: unknown) => {
    directory.require(profile.module, "requester");
    if (directory.state(profile.module).suspended) throw new DeliveryError("模块已暂停", 403);
    requireMatch(
      raw &&
        typeof raw === "object" &&
        Object.keys(raw).length === 1 &&
        (raw as { key?: string }).key === order.card.key
    );
    assertCurrent(true);
    const current = store.getRequirement(id);
    if (current) {
      requireMatch(
        current.targetModule === profile.module &&
          current.title === order.request.title &&
          current.prdMarkdown === order.request.prdMarkdown
      );
      return current;
    }
    requireMatch(store.listRequirements(1).length === 0);
    return store.createRequirement(order.request, id);
  };
  return { id, card: record.card, register, assertHistory: order.history || order.card.shared ? assertCurrent : undefined };
}
