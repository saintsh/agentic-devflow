import { createPublicKey, randomUUID, type KeyObject } from "node:crypto";
import { appendFileSync, existsSync, lstatSync, realpathSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { CallExpression, Node } from "typescript";
import { createRequire } from "node:module";
import {
  ChangeAuditSchema, ChangeEditsSchema, ChangePlanSchema, ChangeProposalSchema, ChangeReceiptSchema, EntryReviewSchema, priorChanges,
  type ChangeAudit, type ChangeAttempt, type ChangePlan, type ChangeProposal, type ChangeReview,
} from "@client-agent-os/core-types";
import { checkCountEdit } from "./child-count.js";
import { checkDiscoveredWorkspace } from "./requirement-entry.js";
import { checkPageWorkspace } from "./page-adapter.js";
import { checkProbes, formatSuite } from "./entry-cases.js";
import { checkPredecessor, checkRegression, fingerprint, readProposal, reviewProjectChange, storeProof } from "./change-evidence.js";
import { traceEntryRoutes, entryContext } from "./entry-trace.js";
import { repairEntryChange, checkAttempts, type RepairFeedback } from "./entry-repair.js";
import { checkSuiteStamp, reproduceFinding, withSamples, type GenerateCounterexample } from "./entry-learning.js";
import { git, regularFile } from "./project-snapshot.js";
import { outputDirectory } from "./project-replay.js";
import { digest, sha256 } from "./manifest.js";
import { runChangeTests } from "./jest-replay.js";
import { bundlePaths, checkCurrentBundles, verifyReferenceInputs, verifyReferenceQuality, generateReferenceBundles } from "./reference-checks.js";

interface Workspace { repoRoot: string; artifactsDir: string }
interface Candidate extends Workspace { run: string; developerKey: string }
export type GenerateChange = (input: { id: string; title: string; scenario: string;
  cases: string[]; original: string; caller?: ChangeProposal["caller"];
  context?: ReturnType<typeof entryContext>; feedback?: RepairFeedback }) => Promise<{ edits: unknown; generation: ChangeProposal["generation"] }>;

// Load the parser only in the local change worker. The control plane reads signed records.
const require = createRequire(import.meta.url);
function functionRange(text: string, symbol?: string) {
  const ts = require("typescript") as typeof import("typescript");
  const file = ts.createSourceFile("candidate.ts", text, ts.ScriptTarget.Latest, true);
  const functions = file.statements.filter(ts.isFunctionDeclaration).filter(fn =>
    fn.name && (!symbol || fn.name.text === symbol) && fn.modifiers?.some(m => m.kind === ts.SyntaxKind.ExportKeyword));
  const fn = functions[0];
  if (functions.length !== 1 || !fn?.body || fn.getWidth(file) > 9000 ||
      (!symbol && (file.statements.length !== 1 || fn.getStart(file) !== 0 || fn.end !== text.length)))
    throw Error("需要唯一且明确的顶层导出函数");
  const start = fn.getStart(file);
  return { start, end: fn.end, original: text.slice(start, fn.end), body: fn.body.getStart(file) - start };
}

function checkBody(original: string, candidate: string) {
  const ts = require("typescript") as typeof import("typescript");
  const { body } = functionRange(original);
  if (candidate === original || candidate.length > original.length + 1000 ||
      functionRange(candidate).body !== body || candidate.slice(0, body + 1) !== original.slice(0, body + 1) ||
      /\b(?:export|import|require|eval|fetch|Function|globalThis|process|jest)\b|@ts-|eslint-disable/.test(candidate.slice(body)) ||
      ts.transpileModule(candidate, { reportDiagnostics: true }).diagnostics?.some(d => d.category === ts.DiagnosticCategory.Error))
    throw Error("候选无变化或超出局部函数范围");
}

export function applyBodyEdits(original: string, raw: unknown) {
  const { edits } = ChangeEditsSchema.parse(raw);
  const { body } = functionRange(original);
  const spans = edits.map(e => {
    const start = original.indexOf(e.find);
    if (start <= body || start !== original.lastIndexOf(e.find) || start + e.find.length > original.length - 1)
      throw Error("模型替换片段不存在、不唯一或越界");
    return { ...e, start };
  }).sort((a, b) => b.start - a.start);
  let result = original;
  let right = original.length;
  for (const e of spans) {
    if (e.start + e.find.length > right) throw Error("模型替换片段重叠");
    result = result.slice(0, e.start) + e.replace + result.slice(e.start + e.find.length);
    right = e.start;
  }
  checkBody(original, result);
  return result;
}

// A caller fix is selected by the plan, never supplied as arbitrary model text.
// Only a single identifier argument of a direct named import can be forwarded.
function forwardArgument(plan: ChangePlan, base: string) {
  const ts = require("typescript") as typeof import("typescript");
  const { source, argument, from, to } = plan.caller!;
  const file = ts.createSourceFile(source, base, ts.ScriptTarget.Latest, true);
  const imported = file.statements.some(stmt => {
    if (!ts.isImportDeclaration(stmt) || !ts.isStringLiteral(stmt.moduleSpecifier)) return false;
    const names = stmt.importClause?.namedBindings;
    return join(dirname(source), stmt.moduleSpecifier.text) + ".ts" === plan.source &&
      names && ts.isNamedImports(names) && names.elements.some(e => !e.propertyName && e.name.text === plan.symbol);
  });
  const calls: CallExpression[] = [];
  function visit(node: Node) {
    if (ts.isCallExpression(node) && ts.isIdentifier(node.expression) && node.expression.text === plan.symbol)
      calls.push(node);
    ts.forEachChild(node, visit);
  }
  visit(file);
  const call = calls[0];
  const arg = call?.arguments[argument];
  if (!imported || calls.length !== 1 || !call || !arg || !ts.isIdentifier(arg) || arg.text !== from)
    throw Error("指定的调用点或原始参数不匹配");
  const content = base.slice(0, arg.getStart(file)) + to + base.slice(arg.end);
  const proof = {
    original: call.getText(file), replacement: content.slice(call.getStart(file), call.end + content.length - base.length),
    baseSha256: sha256(base), candidateSha256: sha256(content),
  };
  return { content, proof };
}

function snapshot(root: string, plan: ChangePlan, replayAdapter = false) {
  const repo = realpathSync(root);
  const previous = plan.entry?.previous;
  const history = priorChanges(previous);
  if (plan.entry && !plan.entry.adapter && !plan.entry.discovered && digest(traceEntryRoutes(repo, plan, plan.entry.binding)) !== digest(plan.entry.trace))
    throw Error("入口调用链已变化");
  const file = (name: string) => join(plan.appDir, name);
  const input = (name: string) => regularFile(repo, file(name), 512 * 1024);
  const gitText = (...args: string[]) => git(repo, ...args).toString().trim();
  if (gitText("rev-parse", "--show-toplevel") !== repo || gitText("rev-parse", "HEAD") !== plan.head)
    throw Error("业务工程 HEAD 不符");
  const base = git(repo, "show", plan.head + ":" + file(plan.source)).toString("utf8");
  const range = functionRange(base, plan.symbol);
  const caller = plan.caller && forwardArgument(plan,
    git(repo, "show", plan.head + ":" + file(plan.caller.source)).toString("utf8"));
  const candidateHash = (bytes: string | Buffer) => caller
    ? digest({ source: sha256(bytes), caller: caller.proof.candidateSha256 }) : sha256(bytes);
  const tree = gitText("rev-parse", "HEAD^{tree}");
  const requirementSha256 = sha256(git(repo, "show", plan.head + ":" + file(plan.requirement)));
  const baseSha256 = sha256(base);
  // The independent reviewer must be able to read the entire frozen suite.
  const testPath = join(repo, file(plan.test));
  const test = regularFile(repo, file(plan.test), 24 * 1024);
  const source = join(repo, file(plan.source));
  function check(candidate?: string, bundled = false, expectedTest = plan.testSha256) {
    const allowed = ["?? " + file(plan.test)];
    if (candidate) allowed.push(" M " + file(plan.source));
    if (candidate && plan.caller) allowed.push(" M " + file(plan.caller.source));
    for (const previous of history) {
      allowed.push("?? " + file(previous.test.path), ...previous.sources.map(f => " M " + file(f.path)));
      for (const f of [...previous.sources, previous.test])
        if (sha256(input(f.path)) !== f.sha256) throw Error("前序变更已变化，保留现场");
    }
    if (bundled || previous) allowed.push(...bundlePaths.map(f => " M " + file(f)));
    const status = git(repo, "status", "--porcelain=v1", "-z", "--untracked-files=all").toString().split("\0").filter(Boolean);
    if (gitText("rev-parse", "HEAD") !== plan.head || status.length !== allowed.length ||
        status.some(row => !allowed.includes(row))) throw Error("工程版本或改动范围已变化，保留现场");
    if (lstatSync(testPath).nlink !== 1 || sha256(input(plan.test)) !== expectedTest || sha256(input(plan.requirement)) !== requirementSha256 ||
        lstatSync(source).nlink !== 1 || (candidate ? candidateHash(input(plan.source)) !== candidate :
          sha256(input(plan.source)) !== baseSha256))
      throw Error("用例、需求依据或源码已变化");
    if (plan.caller && caller && (lstatSync(join(repo, file(plan.caller.source))).nlink !== 1 ||
        sha256(input(plan.caller.source)) !== (candidate ? caller.proof.candidateSha256 : caller.proof.baseSha256)))
      throw Error("调用文件已变化");
    for (const suite of plan.suites) {
      if (history.some(item => suite === item.test.path)) continue;
      if (!input(suite).equals(git(repo, "show", plan.head + ":" + file(suite)))) throw Error("回归套件偏离 HEAD");
    }
  }
  if (plan.entry?.discovered) {
    if (replayAdapter) check();
    checkDiscoveredWorkspace(repo, plan, test, replayAdapter);
  }
  if (plan.entry?.adapter) {
    if (replayAdapter) check();
    checkPageWorkspace(repo, plan, test, replayAdapter);
  }
  const compose = (replacement: string) => base.slice(0, range.start) + replacement + base.slice(range.end);
  return { repo, source, caller, candidateHash, test, testPath, tree, requirementSha256, baseSha256, original: range.original, compose, check };
}

export async function proposeProjectChange(options: Workspace & {
  plan: unknown; generate: GenerateChange; privateKey: KeyObject; audit?: AuditChange; prior?: ChangeReview;
  counterexample?: GenerateCounterexample;
  // Optional operator-supplied negative control. Never eligible for application.
  negativeControl?: unknown;
}) {
  let plan = ChangePlanSchema.parse(options.plan);
  checkPredecessor(plan, options.prior);
  const state = snapshot(options.repoRoot, plan, true);
  state.check();
  const root = outputDirectory(options.artifactsDir, state.repo, "project-changes");
  const id = randomUUID();
  const seed = plan.entry?.learning;
  const control = options.negativeControl === undefined ? undefined : ChangeEditsSchema.parse(options.negativeControl);
  if (control && !seed) throw Error("对照实验要求启用审查反例验证");
  let samples = seed?.samples ?? [];
  let test = state.test;
  if (seed) {
    checkSuiteStamp(test, seed);
    if (!options.counterexample || seed.bytes !== test.length || digest(withSamples(plan, samples, seed)) !== digest(plan))
      throw Error("反例策略、初始测试或验收矩阵不符");
  }
  let red = runChangeTests(state.repo, plan, [plan.test]);
  checkProbes(plan, red, "red");
  state.check();
  const baseline = runChangeTests(state.repo, plan, plan.suites);
  checkRegression(plan, baseline);
  state.check();
  const context = plan.entry && entryContext(state.repo, plan, plan.entry.trace);
  const generate = async (feedback?: RepairFeedback) => {
    const { edits, generation } = control && !feedback ? { edits: control, generation: { durationMs: 0 } }
      : await options.generate({ id, title: plan.title, scenario: plan.scenario,
      cases: plan.probes.map(c => c.title), original: state.original, caller: state.caller?.proof, context, feedback });
    state.check();
    const edited = applyBodyEdits(state.original, edits);
    const replacement = plan.entry?.discovered
      ? formatSuite(join(state.repo, plan.appDir), plan.source, edited).toString().trim() : edited;
    if (plan.entry?.discovered) {
      checkBody(state.original, replacement);
      checkCountEdit(state.original, replacement, plan.entry.discovered.design);
    }
    return { generation, replacement, candidateSha256: state.candidateHash(state.compose(replacement)) };
  };
  const base = () => ({
    version: "m2.2.proposal" as const, id, plan, red, baseline, driver: "codex-cli" as const,
    tree: state.tree, baseSha256: state.baseSha256, requirementSha256: state.requirementSha256,
    original: state.original, ...(state.caller && { caller: state.caller.proof }),
  });
  const preview = (replacement: string, bytes?: Buffer) => ({
    target: plan.source, baseSha256: state.baseSha256, source: state.compose(replacement),
    suite: bytes && bytes !== state.test ? { expected: seed!.testSha256, bytes } : undefined,
  });
  const promote = async (targetSha256: string, reviewed: string, review: NonNullable<ChangeAttempt["review"]>, original = false) => {
    const result = await reproduceFinding({
      repo: state.repo, plan, samples, test, targetSha256, reviewed, review, baseline: original,
      generate: options.counterexample!, check: () => state.check(),
      run: (bytes, head) => runChangeTests(state.repo, plan, [plan.test], preview(head ? state.original : reviewed, bytes)),
    });
    ({ plan, samples, test, red } = result);
    return result;
  };
  let baselineReview: ChangeProposal["baselineReview"];
  if (seed?.reviewBaseline) {
    if (!options.audit) throw Error("缺少基线审查");
    const review = EntryReviewSchema.parse(await options.audit({
      proposal: { ...base(), createdAt: new Date().toISOString(), replacement: state.original,
        candidateSha256: state.baseSha256, generation: { durationMs: 0 } },
      context, test: test.toString(), baseline: true,
    }));
    state.check();
    baselineReview = { review, red };
    if (review.decision.verdict === "changes_requested")
      baselineReview.promotion = (await promote(state.baseSha256, state.original, review, true)).promotion;
  }
  const candidate = plan.entry ? await repairEntryChange({
    generate, plan, baseline, negativeControl: !!control, check: () => state.check(),
    promote: (current, review) => promote(current.candidateSha256, current.replacement, review),
    preview: ({ replacement }) => {
      const tests = runChangeTests(state.repo, plan, [plan.test], preview(replacement, test));
      state.check();
      const regression = tests.tests.every(t => t.status === "passed")
        ? runChangeTests(state.repo, plan, plan.suites, preview(replacement)) : undefined;
      return { tests, regression };
    },
    audit: async current => {
      if (!options.audit) throw Error("入口候选需要独立审查");
      return options.audit({ proposal: { ...base(), ...current, createdAt: new Date().toISOString() },
        test: test.toString(), context });
    },
  }) : await generate();
  const proposal = ChangeProposalSchema.parse({ ...base(), baselineReview, ...candidate, createdAt: new Date().toISOString() });
  checkAttempts(proposal, test);
  state.check();
  storeProof(root, id, proposal, options.privateKey, test);
  return proposal;
}

function rebuildCandidate(repoRoot: string, p: ChangeProposal) {
  const state = snapshot(repoRoot, p.plan);
  checkBody(state.original, p.replacement);
  if (p.plan.entry?.discovered) checkCountEdit(state.original, p.replacement, p.plan.entry.discovered.design);
  const content = state.compose(p.replacement);
  if (state.original !== p.original || state.tree !== p.tree || state.baseSha256 !== p.baseSha256 ||
      state.requirementSha256 !== p.requirementSha256 || state.candidateHash(content) !== p.candidateSha256 ||
      digest(state.caller?.proof ?? null) !== digest(p.caller ?? null))
    throw Error("候选无法从已签名基线精确重建");
  return { state, content };
}

function loadCandidate(options: Candidate) {
  const proof = readProposal(options.artifactsDir, options.run, options.developerKey);
  return { ...proof, ...rebuildCandidate(options.repoRoot, proof.proposal) };
}

export function applyProjectChange(options: Candidate & { candidateSha256: string }) {
  const { proposal: p, state, content, test } = loadCandidate(options);
  if (p.candidateSha256 !== options.candidateSha256) throw Error("选定的候选摘要不匹配");
  const seed = p.plan.entry?.learning;
  state.check(undefined, false, seed?.testSha256);
  if (seed && seed.bytes < test.length) {
    appendFileSync(state.testPath, test.subarray(seed.bytes));
    state.check();
  }
  writeFileSync(state.source, content);
  if (p.plan.caller && state.caller)
    writeFileSync(join(state.repo, p.plan.appDir, p.plan.caller.source), state.caller.content);
  state.check(p.candidateSha256);
  return { id: p.id, source: p.plan.source, caller: p.plan.caller?.source, candidateSha256: p.candidateSha256 };
}

export async function verifyProjectChange(options: Candidate & { privateKey: KeyObject }) {
  const { state, dir, proposal: p, developerFingerprint, proposalSha256 } = loadCandidate(options);
  const key = createPublicKey(options.privateKey);
  if (key.asymmetricKeyType !== "ed25519" || fingerprint(key) === developerFingerprint || existsSync(join(dir, "verified")))
    throw Error("需要独立复核密钥且本轮只能签收一次");
  const check = () => state.check(p.candidateSha256);
  check();
  const inputs = verifyReferenceInputs(state.repo, p.plan);
  const green = runChangeTests(state.repo, p.plan, [p.plan.test]);
  checkProbes(p.plan, green, "green");
  check();
  const regression = runChangeTests(state.repo, p.plan, p.plan.suites);
  checkRegression(p.plan, regression, p.baseline);
  check();
  const checks = await verifyReferenceQuality(state.repo, p.plan);
  check();
  const bundles = await generateReferenceBundles(state.repo, p.plan, inputs);
  state.check(p.candidateSha256, true);
  const receipt = ChangeReceiptSchema.parse({
    version: "m2.2.verified", id: p.id, verifiedAt: new Date().toISOString(), proposalSha256,
    candidateSha256: p.candidateSha256, testSha256: p.plan.testSha256, green, regression, checks, ...bundles,
  });
  storeProof(dir, "verified", receipt, options.privateKey);
  return reviewProjectChange(options.artifactsDir, options.run, options.developerKey,
    key.export({ type: "spki", format: "pem" }).toString());
}

export function checkChangeWorkspace(repoRoot: string, review: ChangeReview) {
  const { proposal: p, receipt } = review;
  const { state } = rebuildCandidate(repoRoot, p);
  state.check(p.candidateSha256, true);
  checkCurrentBundles(state.repo, p.plan, receipt);
}

export type AuditChange = (input: {
  proposal: ChangeProposal; test: string; baseline?: boolean; context?: ReturnType<typeof entryContext>;
}) => Promise<{ decision: unknown; usage: ChangeAudit["usage"] }>;

export async function auditProjectChange(options: Candidate & { publicKey: string; privateKey: KeyObject; audit: AuditChange }) {
  const { artifactsDir, run, developerKey, publicKey } = options;
  const review = reviewProjectChange(artifactsDir, run, developerKey, publicKey);
  const key = createPublicKey(options.privateKey);
  const { dir, proposal } = readProposal(artifactsDir, run, developerKey);
  if (key.asymmetricKeyType !== "ed25519" || [review.developerFingerprint, review.keyFingerprint].includes(fingerprint(key)) ||
      existsSync(join(dir, "audit"))) throw Error("审查密钥不可复用，每轮只允许一份审查");
  checkChangeWorkspace(options.repoRoot, review);
  const test = regularFile(realpathSync(options.repoRoot), join(proposal.plan.appDir, proposal.plan.test), 24 * 1024);
  if (sha256(test) !== proposal.plan.testSha256) throw Error("审查用例已变化");
  const context = proposal.plan.entry && entryContext(realpathSync(options.repoRoot), proposal.plan, proposal.plan.entry.trace);
  const { decision, usage } = await options.audit({ proposal, test: test.toString(), context });
  const record = ChangeAuditSchema.parse({
    version: "m2.2.audit", id: run, reviewedAt: new Date().toISOString(), receiptSha256: digest(review.receipt),
    verifierFingerprint: review.keyFingerprint, decision, usage, driver: "codex-cli",
  });
  checkChangeWorkspace(options.repoRoot, review);
  storeProof(dir, "audit", record, options.privateKey);
  return reviewProjectChange(artifactsDir, run, developerKey, publicKey,
    key.export({ type: "spki", format: "pem" }).toString());
}
