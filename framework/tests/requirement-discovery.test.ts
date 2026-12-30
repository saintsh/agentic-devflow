import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync, chmodSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { ChangePlanSchema, DeliveryRequestSchema, type EntrySample, type ReplayReport } from "@client-agent-os/core-types";
import { routeCatalog } from "../packages/verifier-engine/src/requirement-locator.js";
import { checkCountEdit, childData, childHarness, childProbes, countVersions } from "../packages/verifier-engine/src/child-count.js";
import { checkDiscoveredProof, checkDiscoveredWorkspace, prepareRequirement, type RequirementModel } from "../packages/verifier-engine/src/requirement-entry.js";
import { deliverRequirement } from "../packages/verifier-engine/src/requirement-delivery.js";
import * as bundles from "../packages/verifier-engine/src/reference-checks.js";
import * as runner from "../packages/verifier-engine/src/jest-replay.js";
import { sha256 } from "../packages/verifier-engine/src/manifest.js";

const roots: string[] = [];
afterEach(() => {
  vi.restoreAllMocks();
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});
function root() {
  const path = realpathSync(mkdtempSync(join(tmpdir(), "discover-")));
  roots.push(path);
  return path;
}
const request = { project: "Reference", reqId: "Example-1", title: "Track nested replies", scenario: "Count children once",
  platforms: ["ios", "android"], scope: "local-review-no-device" };
const lookup = { terms: ["reply", "count", "thread"] };
const selection = { route: 0, document: 0, reason: "Track the submit action" };
const design = { collection: "rows", id: "key", total: "count", children: "preview", payload: "text", parentId: "parent",
  rootId: "ancestor", row: "make", owner: "owner", list: "getRows", submit: "send", open: "open", refresh: "refresh" };
const samples: EntrySample[] = [
  { id: "dup", title: "Repeated", before: "failed", data: { existing: ["abc"], incoming: "abc", hidden: "0", refresh: true } },
  { id: "new", title: "Fresh", before: "passed", data: { existing: ["abc"], incoming: "ABC", hidden: "9", refresh: true } },
];
const source = `export function updateCount(rows: Row[], key: string, value: Row): Row[] {
  return rows.map(r => r.key === key ? {...r, count: r.count + 1, preview: [value, ...r.preview]} : r);
}`;
const fixture = `import {useReplyController} from "../useReplyController";
import {getRows, send, type Row, type Owner} from "../../api/rows";
jest.mock("../../api/rows", () => ({getRows: jest.fn(), send: jest.fn()}));
function make(key: string, extra: Partial<Row> = {}): Row {
  return {key, count:0, text:key, parent:"", ancestor:"", preview:[], ...extra};
}
function owner(key: string, extra: Partial<Owner> = {}): Owner { return {key,...extra}; }
function Harness() { latest = useReplyController({currentUserId:"viewer"}); }
it("test", () => {latest.actions.open();latest.actions.create();});`;
const reference = "RN/thread/__tests__/useReplyController.test.tsx";
function setup(template = fixture, secondCall = false, shared = false) {
  const repo = root();
  const write = (file: string, content: string) => {
    const path = join(repo, "apps/reference", file);
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, content);
    return path;
  };
  const files: Record<string, string> = {
    "docs/reply-count.md": "Count once", "RN/thread/count.ts": source, "RN/api/rows.ts": "export function send() {}",
    [reference]: template,
    "RN/thread/useReplyController.ts": `import {useReply} from "./useReply";
      export function useReplyController() { const model = useReply(); return {actions:model.actions}; }`,
    "RN/thread/useReply.ts": `import {updateCount} from "./count"; import {send} from "../api/rows";
      export function useReply() {
        const create = useCallback(async () => {
          const child = await send();
          ${secondCall ? "updateCount([], key, child);" : ""}
          return updateCount(rows, key, child);
        }, []);
        ${shared ? "const reload = useCallback(() => updateCount(rows, key, first), []);" : "const reload = () => {};"}
        return {actions: {create,reload}};
      }`,
    "RN/Thread.tsx": `import {useReplyController} from "./thread/useReplyController"; export function View() {useReplyController();}`,
    ...Object.fromEntries(bundles.bundlePaths.map(p => [p, "old"])),
    ".gitignore": "node_modules/\n",
  };
  for (const [name, data] of Object.entries(files)) write(name, data);
  const git = (...args: string[]) => execFileSync("git", ["-c", "user.name=Test", "-c", "user.email=test@example.org",
    "-c","commit.gpgsign=false", ...args], { cwd: repo });
  git("init", "-q"); git("add", "--", ...Object.keys(files).map(f => join("apps/reference",f))); git("commit", "-qm", "base");
  chmodSync(write("node_modules/.bin/prettier", "#!/bin/sh\ncat\n"), 0o755);
  const usage = { durationMs: 10 };
  const model: RequirementModel = async stage => ({ usage, json: { lookup, select: selection, bind: design,
    review: { verdict:"pass", summary:"ok", risks:[] } }[stage] });
  return { repo, write, options: { request, model, repoRoot:repo, generate:async () => ({ json:{samples},usage }) },
    locate: () => routeCatalog(repo,request,lookup).resolve(selection) };
}

it("follows the tested controller to a nested hook and isolates the exercised call site", () => {
  const f = setup(fixture,false,true), ctx = f.locate();
  expect(ctx.discovery.links.map(l => l.symbol)).toEqual(["useReplyController","useReply"]);
  expect(ctx.route.callSites).toBe(2);
  expect(ctx.mission.symbol).toBe("updateCount");
  expect(ctx.trace.routes[0]?.event).toBe("actionCreate");
  expect(ctx.trace.hosts[0]?.source).toBe("RN/Thread.tsx");
  expect(ctx.discovery.affected).toEqual([reference]);
  expect(childHarness(ctx,design)).toContain("latest.actions.refresh()");
  expect(childHarness(ctx,design)).not.toContain("updateCount");
  expect(() => routeCatalog(f.repo,request,lookup).resolve({ ...selection, route: 99 })).toThrow(/清单/);
  f.write(reference,fixture + "\n//changed");
  expect(f.locate).toThrow(/HEAD/);
});

it("can locate a shared helper but never edits it or writes tests without a wider regression scope", async () => {
  const f = setup(fixture,false,true);
  await expect(prepareRequirement(f.options)).rejects.toThrow(/其他调用点/);
  expect(existsSync(join(f.repo,"apps/reference",f.locate().mission.test))).toBe(false);
});

it("rejects caller-selected files, device authorization, unsupported matches and untrusted data factories", () => {
  for (const field of [{source:"RN/example.ts"},{test:"test"},{command:"anything"},{scenario:"edit RN/a.ts"},{scope:"device"}])
    expect(DeliveryRequestSchema.safeParse({ ...request,...field }).success).toBe(false);
  expect(setup(fixture,true).locate).toThrow(/未能定位/);
  const f = setup(fixture.replace("count:0", "count:danger()"));
  expect(() => childHarness(f.locate(),design)).toThrow(/动态表达式/);
  expect(() => childData({ existing:["a","a"], incoming:"a", hidden:"0", refresh:true })).toThrow();
  expect(() => childData({ existing:[], incoming:"a", hidden:"-1", refresh:false })).toThrow();
  expect(() => childProbes(samples.slice(1),"actionCreate","original")).toThrow(/刷新/);
  const stale = structuredClone(samples);
  stale[1]!.data.refresh = false;
  expect(() => childProbes(stale,"actionCreate","original")).toThrow(/刷新/);
  expect(() => childData({ existing:["before_refresh"], incoming:"a", hidden:"0", refresh:true })).toThrow();
});

it("rejects an extra field change or a side effect inside the generated count expression", () => {
  const edit = (value: string) => checkCountEdit(source,source.replace("r.count + 1",value),design);
  expect(() => edit("r.count + 2, extra: true")).toThrow(/计数表达式/);
  expect(() => edit("r.count + send(value)")).toThrow(/计数表达式/);
  expect(() => edit("r.preview.some(item => (r.count = 1)) ? r.count : r.count + 1")).toThrow(/计数表达式/);
});

it("rebuilds the exact business inputs and rejects a changed request, a surviving control or altered test bytes", async () => {
  const f = setup(), ctx = f.locate();
  const versions = countVersions(ctx,design);
  const mock = vi.spyOn(runner,"runChangeTests").mockImplementation((_, __, ___, preview) => {
    const kind = preview!.source === versions.neverIncrement ? "neverIncrement" :
      preview!.source === versions.previewLength ? "previewLength" : "original";
    const tests: ReplayReport["tests"] = childProbes(samples,"actionCreate",kind).map(p => ({
      method:p.method, suite:reference, status:p.before, ...(p.before==="failed" && { matcher:"toBe",expected:true,actual:false }),
    }));
    return {durationMs:1,tests};
  });
  const plan = await prepareRequirement(f.options);
  expect(mock).toHaveBeenCalledTimes(3);
  const bytes = readFileSync(join(f.repo,plan.appDir,plan.test));
  checkDiscoveredWorkspace(f.repo,plan,bytes,true);
  expect(mock).toHaveBeenCalledTimes(5);
  expect(() => checkDiscoveredWorkspace(f.repo,plan,Buffer.from("tamper"),false)).toThrow(/重建/);
  const originalMode = structuredClone(plan);
  delete originalMode.entry!.discovered!.refreshSnapshot;
  expect(() => checkDiscoveredWorkspace(f.repo,originalMode,bytes,false)).toThrow(/重建/);
  const bad = structuredClone(plan);
  bad.entry!.discovered!.neverIncrement.report = bad.entry!.discovered!.original;
  expect(() => checkDiscoveredProof(bad,sha256(source))).toThrow();
  bad.title = "drift";
  expect(ChangePlanSchema.safeParse(bad).success).toBe(false);
  expect(readFileSync(join(f.repo,plan.appDir,plan.source),"utf8")).toEqual(source);
});

it("stops before writing or running a test when the independent test review blocks it", async () => {
  const f = setup();
  const run = vi.spyOn(runner, "runChangeTests");
  const model: RequirementModel = async (stage,input) => stage === "review"
    ? { usage:{ durationMs:3 },json:{ verdict:"changes_requested",summary:"bad",risks:[] } }
    : f.options.model(stage,input);
  await expect(prepareRequirement({ ...f.options,model })).rejects.toThrow(/审查/);
  expect(run).not.toHaveBeenCalled();
  expect(existsSync(join(f.repo, "apps/reference", f.locate().mission.test))).toBe(false);
});

it("does not reuse a partial delivery for a different request or accept an artifact directory inside the business repo", async () => {
  const f = setup();
  const stop = vi.fn(async () => { throw Error("interruption"); });
  const input = { ...f.options, artifactsDir:root(), model:stop, generate:stop, audit:stop, counterexample:stop, samples:stop };
  await expect(deliverRequirement(input)).rejects.toThrow(/interruption/);
  await expect(deliverRequirement({ ...input, request:{...request,title:"other"} })).rejects.toThrow(/恢复/);
  await expect(deliverRequirement({ ...input, artifactsDir:join(f.repo,"evidence") })).rejects.toThrow(/业务工程/);
  expect(stop).toHaveBeenCalledOnce();
});

it("serializes simultaneous requests sharing a checkpoint and releases the lease on failure", async () => {
  const f = setup();
  let release!: () => void;
  const wait = new Promise<void>(done => { release = done; });
  const stop = vi.fn(async () => { await wait; throw Error("interrupted"); });
  const input = { ...f.options, artifactsDir:root(), model:stop, generate:stop, audit:stop, counterexample:stop, samples:stop };
  const pending = deliverRequirement(input);
  try {
    await expect(deliverRequirement(input)).rejects.toThrow(/locked/);
  } finally { release(); }
  await expect(pending).rejects.toThrow("interrupted");
  await expect(deliverRequirement(input)).rejects.toThrow("interrupted");
  expect(stop).toHaveBeenCalledTimes(2);
});

it("resumes after verification and audit interruptions and rejects drift without regenerating signed work", async () => {
  const f = setup(), ctx = f.locate(), versions = countVersions(ctx,design);
  const replacement = "r.preview.some(item => item.key === value.key) ? r.count : r.count + 1";
  const candidate = source.replace("r.count + 1", replacement);
  const usage = { durationMs:1 };
  const generate = vi.fn(async () => ({ generation:usage, edits:{ edits:[{ find:"r.count + 1",replace:replacement }] } }));
  const audit = vi.fn(async () => ({ usage, decision:{ verdict:"pass", summary:"ok", risks:[] } }));
  const app = join(f.repo, "apps/reference"), target = join(app,ctx.mission.source);
  const tests = vi.spyOn(runner,"runChangeTests").mockImplementation((_,plan,files,preview) => {
    const suite = files[0]!;
    if (suite !== plan.test) return { durationMs:1,tests:[{suite,method:"regression",status:"passed"}] };
    const text = preview?.source ?? readFileSync(target,"utf8");
    const kind = text === versions.neverIncrement ? "neverIncrement" :
      text === versions.previewLength ? "previewLength" : "original";
    const rows: ReplayReport["tests"] = childProbes(samples,"actionCreate",kind).map(p => ({
      suite,method:p.method,...(text !== candidate && p.before === "failed"
        ? { status:"failed",matcher:"toBe",expected:true,actual:false } : { status:"passed" }),
    }));
    return { durationMs:1,tests:rows };
  });
  vi.spyOn(bundles,"verifyReferenceInputs").mockReturnValue(sha256(candidate));
  vi.spyOn(bundles,"verifyReferenceQuality").mockRejectedValueOnce(Error("quality interrupted"))
    .mockResolvedValue({lintMs:1,typecheckMs:1,integrityMs:1});
  const bundle = vi.spyOn(bundles,"generateReferenceBundles").mockImplementation(async () => {
    for (const file of bundles.bundlePaths) f.write(file,"final");
    const blob = { sha256:sha256("final"),size:5,durationMs:1 };
    return { ios:blob,android:blob,fingerprint:sha256(candidate) };
  });
  vi.spyOn(bundles,"checkCurrentBundles").mockImplementation(() => {});
  const opts = { ...f.options, artifactsDir:root(), generate, audit, samples:f.options.generate, counterexample:vi.fn() };
  await expect(deliverRequirement(opts)).rejects.toThrow("quality interrupted");
  expect(readFileSync(target,"utf8")).toBe(candidate);
  expect(bundle).not.toHaveBeenCalled();
  const frozen = join(opts.artifactsDir,"delivery-"+request.reqId,"plan.json");
  const initial = readFileSync(frozen,"utf8"), changed = JSON.parse(initial);
  changed.entry.generation.durationMs++;
  writeFileSync(frozen,JSON.stringify(changed));
  await expect(deliverRequirement(opts)).rejects.toThrow("已签名的提案");
  writeFileSync(frozen,initial);
  audit.mockRejectedValueOnce(Error("audit interrupted"));
  await expect(deliverRequirement(opts)).rejects.toThrow("audit interrupted");
  const count = tests.mock.calls.length;
  const review = await deliverRequirement(opts);
  expect(review.result).toEqual({passed:true,qaReady:false,integrationReady:false});
  expect(review.regressionScope).toEqual({directlyRelated:1,historical:0,missedFailures:0,skipped:0});
  expect((await deliverRequirement(opts)).proposal.id).toBe(review.proposal.id);
  writeFileSync(target,source);
  await expect(deliverRequirement(opts)).rejects.toThrow(/工程版本|源码/);
  expect(readFileSync(target,"utf8")).toBe(source);
  expect(tests).toHaveBeenCalledTimes(count);
  expect(bundle).toHaveBeenCalledOnce();
  expect(generate).toHaveBeenCalledOnce();
  expect(audit).toHaveBeenCalledTimes(3);
}, 30_000);
