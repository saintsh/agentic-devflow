import { join } from "node:path";
import { runFeature, type FeatureEnrollment } from "./product-feature.js";
import { randomUUID } from "node:crypto";
import { setTimeout as wait } from "node:timers/promises";
import {
  AcceptanceSchema,
  ClarificationSchema,
  GrantSchema,
  NativeFlowSchema,
  type ProductAnalysis,
  type ProductRequest,
  type ProductStatus,
  type GrantRule,
} from "@client-agent-os/core-types";
import {
  inspectProduct,
  preflightBudget,
  reasonAboutProduct,
  inspectionPrompt,
  type BudgetReceipt,
} from "@client-agent-os/cli-drivers";
import { digest } from "@client-agent-os/verifier-engine";
import {
  nativeSnapshot,
  productScope,
  productInventory,
  groundedContext,
  proveProductCallers,
  productEdges,
  checkProductEdges,
  targetRuntime,
  withCallCounters,
  type FlowReport,
} from "@client-agent-os/verifier-engine/native";
import { sensitiveChange } from "@client-agent-os/durable-engine";
import { readBoundCandidate } from "./target-acceptance.js";
import { productId, productOrder, validateAnalysis } from "./product-contract.js";
import { loadRoutingReport } from "./model-routing.js";
import { scopeOf, chooseRoute } from "./governance.js";
import { runVerificationWorker } from "./native-drafts.js";
import { dispatchableFlowPlan, flowPolicy, readFlow } from "./native-flow.js";
import { automaticAdmission, EnterpriseClient, type Checkpoint } from "./enterprise-client.js";
import { buildOrder, materializeOrder } from "./workbench-registration.js";
import { readNativeJob } from "./native-collection.js";
import type { ControlPlaneOptions } from "./index.js";

export type ProductHost = {
  inspection?: "independent-v2";
  feature?: FeatureEnrollment;
  // Optional independent, pre-qualified checks. Coordinates and cases never enter a product prompt.
  challenge?: {
    pin: string;
    verify: (
      request: string,
      overlay: ReadonlyMap<string, string>,
    ) => Promise<{
      checks: number;
      status: "pass" | "blocked";
      evidence: unknown;
    }>;
  };
  repo: string;
  root: string;
  archive: string;
  hidden: string[];
  snapshot: ReturnType<typeof nativeSnapshot>;
  runtime: ReturnType<typeof targetRuntime>;
  // Provisioned out of band. Never accept identity, scope grants or model flags over HTTP.
  authorize: (
    dir: string,
    module: string,
    paths: readonly string[],
  ) => Promise<{ pin: string; file: string; requester: () => Promise<string> }>;
  open: (opts: ControlPlaneOptions) => Promise<{ url: string; close: () => Promise<void> }>;
  afterSeal?: (dir: string, url: string, receipt: Checkpoint) => Promise<void>;
};
export type ProductRun = {
  dir: string;
  request: ProductRequest;
  save: (name: string, value: unknown) => void;
  state: ProductStatus;
  update: (values: Partial<ProductStatus>) => void;
};
function demand(ok: unknown, reason: string): asserts ok {
  if (!ok) throw Error(reason);
}
const clean = (s: string) => s.slice(0, 200).replace(/[^a-zA-Z0-9:. _/-]/g, "");
const codeStage = (c: Checkpoint) => c.progress?.stage ?? "queue";
function mismatches(r: FlowReport) {
  return (["published", "independent"] as const).flatMap((key, i) =>
    (r.check[key] ?? []).flatMap((row) => {
      const change = /^fix /.test(row.method);
      if (!change && !/^keep (contract|scenario) /.test(row.method)) return [];
      if (row.kind === (change ? "assertion" : "pass")) return [];
      return [i + " " + clean(row.method) + " was " + row.kind];
    }),
  );
}

export async function runProduct(host: ProductHost, job: ProductRun) {
  const { repo, snapshot, runtime } = host,
    { dir, request, save, state, update } = job;
  const check = () =>
    demand(
      digest(nativeSnapshot(repo)) === digest(snapshot) && digest(targetRuntime(repo)) === digest(runtime),
      "snapshot-drift",
    );
  const rn = join(repo, "apps/reference/RN");
  check();
  demand(!sensitiveChange(request.title + "\n" + request.prdMarkdown), "sensitive-request");
  const archive = loadRoutingReport(host.archive);
  demand(archive, "routing-unavailable");
  const module = "reference/" + productId(request);
  const rule: GrantRule = {
    module,
    scope: "0".repeat(64),
    risk: "low",
    max: "L4",
    proof: null,
    capability: "complete",
    complexity: { crossRequestIdentity: true, asynchronousLifecycle: true },
    sampleRate: 0,
    pilotCandidate: { version: "paired-v1", role: "scheduled", verification: "jest-read-v7" },
  };
  const route = chooseRoute(archive, rule);
  update({ stage: "analysis" });
  const cli = await preflightBudget(rn, join(dir, "request.json"), AbortSignal.timeout(60000), route);
  save("runtime", { snapshot, runtime, cli, route, archive: archive.digest });
  if (host.feature) {
    demand(host.feature.request === digest(request), "feature-not-enrolled");
    return runFeature(host, host.feature, job, route);
  }
  const inventory = host.inspection ? productInventory(repo) : undefined;
  if (inventory) save("inventory", { index: inventory.index, files: inventory.files, digest: inventory.digest });
  let metered: number | null = 0;
  async function inspect(plan?: ProductAnalysis, feedback?: string) {
    check();
    const phase = plan ? "acceptance" : "analysis";
    const n = state.turns + 1;
    update({ stage: phase, turns: n, tokens: null });
    const meter = (receipt: BudgetReceipt) => {
      const { input, output } = receipt.usage;
      metered = input === null || output === null || metered === null ? null : metered + input + output;
      save("meter-" + n, { phase, receipt });
      update({ tokens: metered });
    };
    let raw: unknown;
    const signal = AbortSignal.timeout(450000);
    if (inventory) {
      const scope = plan ? { plan, context: groundedContext(repo, plan) } : undefined;
      if (scope) save("acceptance-source-" + n, { source: digest(scope.context), rules: digest(scope.plan.rules) });
      raw = await reasonAboutProduct(
        rn,
        inspectionPrompt(rn, request, scope, feedback),
        route,
        signal,
        meter,
        scope ? { noTools: true } : { index: inventory.data },
      );
    } else raw = await inspectProduct(rn, request, route, signal, meter, plan, feedback);
    save("turn-" + n, raw);
    const ask = ClarificationSchema.safeParse(raw);
    if (ask.success) {
      update({ question: ask.data.question, status: "clarify" });
      return;
    }
    check();
    return raw;
  }

  let plan: ProductAnalysis | undefined, feedback: string | undefined;
  for (let i = 0; i < 2; i++) {
    const raw = await inspect(undefined, feedback);
    if (state.status === "clarify") return;
    try {
      const analysis = validateAnalysis(request, raw);
      productScope(repo, analysis);
      if (inventory) proveProductCallers(repo, analysis);
      plan = analysis;
      break;
    } catch (error) {
      feedback = error instanceof Error && /^[a-z-]+$/.test(error.message) ? error.message : "plan-schema";
      save("analysis-error-" + i, { feedback });
      if (i) throw error;
    }
  }
  demand(plan, "no-analysis");
  save("analysis", plan);
  update({
    entries: plan.entries.map((e) => e.service),
    pages: plan.entries.map((e) => e.page),
    rules: plan.rules.map((r) => r.quote),
  });
  feedback = undefined;
  const privatePaths = [host.root, ...host.hidden];
  for (let i = 0; i < 2; i++) {
    const raw = await inspect(plan, feedback);
    if (state.status === "clarify") return;
    update({ stage: "qualification" });
    let input,
      edges: ReturnType<typeof productEdges> = [];
    try {
      input = productOrder(repo, snapshot, request, plan, raw);
      if (inventory) edges = productEdges(request, plan, AcceptanceSchema.parse(raw));
    } catch (error) {
      if (i) throw error;
      feedback =
        (error instanceof Error && error.message.includes("address")
          ? "Include one empty URL string in a real nested object on each affected route. "
          : "") +
        "acceptance-schema or scenario-coverage. Use compact distinct argument arrays, all mapped rule indices. At least 3 changed, 2 preserved per entry.";
      continue;
    }
    const { base, card } = buildOrder(input);
    const profile = NativeFlowSchema.parse({
      ...base,
      units: withCallCounters(base, true, true),
      routing: route,
      observations: "jest-read-v7",
    });
    const prove = async (targetPlan: boolean) => {
      const proof = await runVerificationWorker<FlowReport>(
        { flow: { profile, stage: "plan", privatePaths, targetPlan } },
        AbortSignal.timeout(330000),
      );
      save((targetPlan ? "rn-plan-" : "node-plan-") + i, proof);
      return proof;
    };
    const proof = await prove(false);
    const good = dispatchableFlowPlan(profile, proof);
    const rnProof = good ? await prove(true) : undefined;
    if (!good || !rnProof || !dispatchableFlowPlan(profile, rnProof)) {
      const problem = rnProof ?? proof;
      const details = mismatches(problem);
      feedback =
        clean(problem.check.issues.join(" ") + " " + details.join(" ")) +
        ". Recheck every case. fix <id> unit j refers to changes[j+1], contract first change, keep contract first preserve. Do not weaken the PRD.";
      save("qualification-error-" + i, { feedback });
      if (i === 0 && problem.check.issues.some((s) => /behavior|fixture-record-mismatch/.test(s))) continue;
      throw Error("qualification-blocked");
    }
    check();
    demand(digest(rnProof.target) === digest(runtime) && rnProof.urlDifferences, "target-unverified");
    const contract = {
      ...(inventory
        ? {
            inspection: host.inspection,
            index: inventory.digest,
            callers: proveProductCallers(repo, plan),
            edges: digest(edges),
            ...(host.challenge ? { challenge: host.challenge.pin } : {}),
          }
        : {}),
      request: digest(request),
      snapshot,
      plan: digest(plan),
      acceptance: digest(raw),
      node: digest(proof),
      rn: digest(rnProof),
      scope: scopeOf(base),
      card: card.key,
    };
    save("contract", contract);
    update({ stage: "registration", contract: digest(contract) });
    const identity = await host.authorize(
      dir,
      module,
      base.units.flatMap((u) => [u.source, u.test]),
    );
    const grant = GrantSchema.parse({
      version: "reference.governance.v2",
      project: "reference",
      identity: identity.pin,
      revision: 1,
      organizationMax: "L4",
      projectMax: "L4",
      expiresAt: new Date(Date.now() + 3600000).toISOString(),
      reviewMinutes: 45,
      archive: archive.digest,
      rules: [{ ...rule, scope: contract.scope, proof: contract.node }],
      reviewers: [],
    });
    const files = materializeOrder(join(dir, "work"), input, proof, grant, archive);
    const policy = flowPolicy(readFlow(files.nativeFlowFile));
    const options: ControlPlaneOptions = {
      ...files,
      host: "127.0.0.1",
      port: 0,
      seedDemo: false,
      knowledgeFile: "",
      nativeFlowAuthorityFile: "",
      modelRoutingFile: host.archive,
      enterpriseFile: identity.file,
      sqlitePath: join(dir, "work/workbench.sqlite"),
      artifactsDir: join(dir, "work/evidence"),
    };
    let cp: Awaited<ReturnType<ProductHost["open"]>> | undefined = await host.open(options);
    try {
      const token = await identity.requester();
      const client = new EnterpriseClient(cp.url, token);
      const cardView = (await client.identity()).registration;
      demand(
        cardView &&
          cardView.key === card.key &&
          cardView.prdMarkdown === request.prdMarkdown &&
          cardView.title === request.title,
        "brief-drift",
      );
      const created = await client.register(cardView);
      const req = await client.clarify(created);
      demand(
        req.prdMarkdown === request.prdMarkdown && req.title === request.title && req.targetModule === module,
        "wrong-request",
      );
      const before = await client.checkpoint(req);
      save("admission", before);
      update({ registration: card.key, request: req.reqId });
      demand(
        !automaticAdmission(req, before, { policy: digest(grant), budget: route.arm }).mismatch.length,
        "manual-admission",
      );
      check();
      const key = randomUUID();
      save("dispatch", { key, policy, contract: digest(contract), id: req.reqId, revision: req.revision });
      update({ stage: "queue", tokens: null });
      let result = await client.dispatch(before, key);
      const jobId = result.job!.id;
      update({ job: jobId });
      const start = Date.now();
      while (result.job && ["queued", "running", "cancelling"].includes(result.job.status)) {
        demand(Date.now() - start < 1500000, "job-timeout");
        if (state.stage !== codeStage(result)) update({ stage: codeStage(result) });
        await wait(2200);
        result = await client.checkpoint(req);
      }
      const usage = result.progress?.usage;
      update({
        stage: codeStage(result),
        codingCalls: result.job?.calls ?? 0,
        calibrated: result.progress?.calibrated,
        tokens: usage && metered !== null ? metered + usage.total : result.job?.calls === 0 ? metered : null,
      });
      save("terminal", result);
      demand(
        result.job?.id === jobId && result.job.request === key && result.receipt && result.policy === policy,
        "receipt-mismatch",
      );
      const expected = { jobId, reqId: req.reqId, revision: req.revision, policy };
      const read = (url: string) =>
        readNativeJob(url, expected, {
          request: (u, opts) =>
            fetch(u, { ...opts, headers: { ...opts?.headers, authorization: "Bearer " + token } }),
        });
      const first = await read(cp.url);
      demand(first.nativeReceipt?.hash === result.receipt, "invalid-receipt");
      await cp.close();
      cp = undefined;
      cp = await host.open(options);
      const restored = await new EnterpriseClient(cp.url, token).checkpoint(req);
      demand(
        digest(restored) === digest(result) &&
          digest((await read(cp.url)).nativeReceipt) === digest(first.nativeReceipt),
        "recovery-mismatch",
      );
      save("recovered", restored);
      check();
      update({ recovered: true, receipt: restored.receipt, tests: restored.tests });
      const passed =
        restored.verified &&
        restored.bound &&
        restored.decision.engineeringAccepted &&
        restored.progress?.targetRequired &&
        restored.progress.runtime?.status === "pass" &&
        restored.progress.runtime.fingerprint === runtime.fingerprint &&
        restored.progress.stage === "receipt" &&
        restored.progress.rebuildMs &&
        restored.job?.calls === 1 &&
        !restored.decision.approved.length &&
        !restored.quality?.takeover;
      if (passed && inventory) {
        // The independent runtime receipt is necessary. Check additional
        // counterexamples before the workbench can offer a handoff.
        const member = readBoundCandidate(
          { directory: join(dir, "work"), receipt: restored.receipt! },
          readFlow(files.nativeFlowFile),
        );
        demand(member.review && member.patch === restored.patch, "checkpoint-binding");
        const report = checkProductEdges(
          repo,
          privatePaths,
          plan,
          edges,
          member.turn.proposal.files.map((f) => f.source),
        );
        save("boundary", { receipt: member.receipt, contract: digest(contract), report });
        check();
        if (report.status === "blocked") {
          update({ status: "blocked", reason: "候选未通过独立业务反例，已暂停交接。", boundary: "blocked" });
          return;
        }
        update({ boundary: report.status });
        if (host.challenge) {
          const result = await host.challenge.verify(
            digest(request),
            new Map(profile.units.map((unit, i) => [unit.source, member.turn.proposal.files[i]!.source])),
          );
          check();
          const { checks, status } = result;
          demand(
            Number.isSafeInteger(checks) && checks > 0 && (status === "pass" || status === "blocked"),
            "incomplete-challenge",
          );
          save("challenge", {
            pin: host.challenge.pin,
            receipt: member.receipt,
            patch: member.patch,
            contract: digest(contract),
            result,
          });
          update({ challenge: { checks, status } });
          if (status !== "pass") {
            update({ status: "blocked", reason: "独立业务验收未通过，已暂停交接。" });
            return;
          }
        }
      }
      update(
        passed
          ? { status: "delivered" }
          : { status: "blocked", reason: restored.progress?.reason ?? "未取得完整工程证据" },
      );
      if (passed && host.afterSeal) {
        try {
          await host.afterSeal(dir, cp.url, restored);
        } catch {
          save("handoff-error", { status: "unverified" });
        }
      }
    } finally {
      await cp?.close();
    }
    return;
  }
}
