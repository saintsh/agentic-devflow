import { createHash } from "node:crypto";
import { existsSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { it, expect, describe } from "vitest";
import { startControlPlane } from "@client-agent-os/control-plane";
import { ingestFeedback, verifyFeedbackReceipt } from "../apps/control-plane/src/feedback-intake.js";
import { prepareFeedback, sealFeedback, feedbackDigest as hash, feedbackView } from "@client-agent-os/release-guardian";
import { feedbackPrompt } from "@client-agent-os/cli-drivers";
import type { FeedbackBatch, FeedbackAnalysis, FeedbackPromptData } from "@client-agent-os/core-types";

const source: FeedbackBatch["rows"][number] = {
  id: "F01",
  token: hash("key-1"),
  source: "store",
  day: "2026-10-10",
  platform: "android",
  version: "2.1.0",
  market: "US",
  stars: 2,
  summary: "Editor blank. Wants a progress indicator.",
};
const input: FeedbackBatch = {
  product: "example.store",
  reviewed: true,
  rows: [source, { ...source, market: "GB" }, { ...source, id: "F02", token: hash("key-2") }],
  catalog: [
    {
      ref: "feature",
      kind: "requirement",
      title: "编辑面板",
      scope: "处理等待进度",
      platform: "unknown",
      version: null,
      evidenceHash: hash("prd"),
    },
    {
      ref: "failure",
      kind: "incident",
      title: "编辑器空白",
      scope: "选择后绘制空白",
      platform: "android",
      version: "2.1.0",
      evidenceHash: hash("fault"),
    },
  ],
};
const analysis: FeedbackAnalysis = {
  topics: [
    {
      kind: "requirement",
      members: ["F01", "F02"],
      title: "增加进度提示",
      observation: "希望展示加载进度",
      target: "展示等待状态",
      checks: ["加载时展示进度", "失败时复位进度"],
      question: "如何定义等待时间？",
      links: [{ ref: "feature", ids: ["F01"], reason: "同一面板的进度" }],
    },
    {
      kind: "defect",
      members: ["F01", "F02"],
      title: "编辑页面空白",
      observation: "点击后绘制空白",
      target: "可编辑",
      checks: ["点击后检查面板", "切换后返回检查内容"],
      question: "是否涉及特定版本？",
      links: [{ ref: "failure", ids: ["F02"], reason: "表现相似，需复现" }],
    },
  ],
};
const metrics = (packet: FeedbackPromptData) => ({
  cli: "codex-cli 0.1.0",
  commands: 0 as const,
  promptHash: createHash("sha256").update(feedbackPrompt(packet)).digest("hex"),
  input: 5,
  output: 3,
  cached: 0,
  elapsedMs: 10,
});
const seal = (b = input, a = analysis) => sealFeedback(b, a, metrics(prepareFeedback(b)));
describe("feedback intake", () => {
  it("merges storefront mirrors but preserves other authors, multiple intents and stable review identities", () => {
    const v = feedbackView(seal());
    expect(v.counts).toMatchObject({ unique: 2, received: 3, duplicates: 1, multi: 2, requirements: 1, defects: 1 });
    expect(v.entries.map((e) => e.copies)).toEqual([2, 1]);
    expect(v.topics.map((t) => t.draft?.owner)).toEqual(["product", "qa"]);
    const b = { ...input, rows: input.rows.toReversed() };
    expect(prepareFeedback(b)).toEqual(prepareFeedback(input));
    expect(feedbackView(seal(b)).topics).toEqual(v.topics);
    expect(v.topics.map((t) => t.links[0]?.status)).toEqual(["related", "candidate"]);
  });
  it("withholds tokens, market, stars, dates and fingerprints from prompts and abstracts from views", () => {
    const packet = prepareFeedback(input),
      prompt = feedbackPrompt(packet),
      view = JSON.stringify(feedbackView(seal()));
    for (const field of ["stars", "market", "2026-10-10", source.token, hash("prd")])
      expect(prompt).not.toContain(field);
    for (const value of [source.token, source.summary, "market", "stars"]) expect(view).not.toContain(value);
    expect(() => feedbackPrompt({ ...packet, entries: [source] })).toThrow();
  });
  it("rejects stale edits, identity aliases, mixed cohorts and missing review", () => {
    for (const patch of [
      { id: "F03" },
      { token: hash("new") },
      { summary: "Different event" },
      { stars: 1 },
      { source: "probe" },
    ])
      expect(() => prepareFeedback({ ...input, rows: [...input.rows, { ...source, ...patch }] })).toThrow();
    expect(() => prepareFeedback({ ...input, reviewed: false })).toThrow();
    expect(() => prepareFeedback({ ...input, catalog: [...input.catalog, ...input.catalog] })).toThrow();
  });
  it.each([
    "a＠example.org",
    "https://example.org/x",
    "+1 202 555 0182",
    ["", "Users", "fixture", "data"].join("/"),
    "evil\u202eactor",
    "<img src=x>",
  ])("blocks contact, control or active text in either direction (%s)", (value) => {
    expect(() => prepareFeedback({ ...input, rows: [{ ...source, summary: value }] })).toThrow();
    const a = structuredClone(analysis);
    a.topics[0]!.target = value;
    expect(() => seal(input, a)).toThrow();
  });
  it("blocks fabricated, missing, inflated or incomplete evidence", () => {
    for (const mutate of [
      (a: FeedbackAnalysis) => a.topics.forEach((t) => (t.members = ["F01"])),
      (a: FeedbackAnalysis) => a.topics[0]!.members.push("F03"),
      (a: FeedbackAnalysis) => a.topics[0]!.members.push("F01"),
      (a: FeedbackAnalysis) => a.topics[0]!.checks.pop(),
      (a: FeedbackAnalysis) => (a.topics[0]!.links[0]!.ref = "invented"),
      (a: FeedbackAnalysis) => (a.topics[0]!.members = ["F02"]),
      (a: FeedbackAnalysis) => a.topics[1]!.links[0]!.ids.push("F02"),
      (a: FeedbackAnalysis) => a.topics.push(a.topics[0]!),
      (a: FeedbackAnalysis) => Object.assign(a.topics[0]!, { approved: true }),
      (a: FeedbackAnalysis) => (a.topics[0]!.question = ""),
    ]) {
      const a = structuredClone(analysis);
      mutate(a);
      expect(() => seal(input, a)).toThrow();
    }
  });
  it("keeps incompatible references excluded even if an Agent suggests them", () => {
    for (const changes of [{ platform: "ios" as const }, { version: "1.2.0" }]) {
      const b = structuredClone(input);
      Object.assign(b.catalog[1]!, changes);
      expect(feedbackView(seal(b)).topics[1]!.links[0]?.status).toBe("incompatible");
    }
  });
  it("distinguishes a same-document reference from a symptom and excludes technical probes", () => {
    const b = structuredClone(input);
    b.rows.forEach((r) => {
      r.source = "case";
      if (r.id === "F02") r.token = hash("fault");
    });
    expect(feedbackView(seal(b)).topics[1]!.links[0]?.status).toBe("same-record");
    b.rows.forEach((r) => {
      r.source = "probe";
    });
    const probe = seal(b);
    expect(feedbackView(probe).topics.every((t) => !t.draft)).toBe(true);
    expect(() => verifyFeedbackReceipt(probe)).toThrow();
  });
  it("keeps praise and vague complaints out of both draft queues", () => {
    const a: FeedbackAnalysis = {
      topics: [
        {
          kind: "praise",
          title: "体验良好",
          observation: "赞赏体验",
          question: "",
          target: "",
          checks: [],
          members: ["F01"],
          links: [],
        },
        {
          kind: "clarify",
          title: "不确定问题",
          observation: "缺少复现信息",
          question: "哪个功能出现问题？",
          target: "",
          checks: [],
          members: ["F02"],
          links: [],
        },
      ],
    };
    const view = feedbackView(seal(input, a));
    expect(view.counts).toMatchObject({ praise: 1, unresolved: 1, requirements: 0, defects: 0 });
    a.topics[1]!.members.push("F01");
    expect(() => seal(input, a)).toThrow();
  });
  it("binds a local batch once, including the model input, without a second turn on replay", async () => {
    const dir = mkdtempSync(join(tmpdir(), "intake-test-")),
      path = join(dir, "once"),
      signal = new AbortController().signal;
    let calls = 0;
    const driver = async (packet: FeedbackPromptData) => {
      calls++;
      return { turn: metrics(packet), data: JSON.stringify(analysis) };
    };
    try {
      const result = await ingestFeedback(input, path, signal, driver);
      const receipt = JSON.parse(readFileSync(join(path, "receipt.json"), "utf8"));
      expect(verifyFeedbackReceipt(receipt).digest).toEqual(result.digest);
      await expect(ingestFeedback(input, path, signal, driver)).rejects.toThrow();
      expect(calls).toBe(1);
      const wrong = { ...metrics(prepareFeedback(input)), promptHash: hash("other-batch") };
      await expect(
        ingestFeedback(input, join(dir, "bad"), signal, async () => ({ data: JSON.stringify(analysis), turn: wrong }))
      ).rejects.toThrow();
      expect(existsSync(join(dir, "bad/receipt.json"))).toBe(false);
      expect(() => verifyFeedbackReceipt(sealFeedback(input, analysis, wrong))).toThrow();
      await expect(ingestFeedback(input, join(dir, "abort"), AbortSignal.abort(), driver)).rejects.toThrow();
      expect(calls).toBe(1);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
  it("serves only a verified projection on local GET, without demo data, team exposure or file selection", async () => {
    const dir = mkdtempSync(join(tmpdir(), "feedback-test-")),
      file = join(dir, "receipt.json");
    const options = {
      feedbackIntakeFile: file,
      seedDemo: false,
      port: 0,
      host: "127.0.0.1",
      sqlitePath: join(dir, "db"),
      artifactsDir: join(dir, "artifacts"),
    };
    const path = "/api/feedback-intake";
    try {
      const receipt = seal();
      writeFileSync(file, JSON.stringify(receipt));
      const cp = await startControlPlane(options);
      try {
        const url = cp.url + path;
        const res = await fetch(url);
        expect(res.headers.get("cache-control")).toBe("no-store");
        expect(res.headers.has("access-control-allow-origin")).toBe(false);
        expect(await res.json()).toEqual(feedbackView(receipt));
        expect(await (await fetch(cp.url + "/api/session")).json()).toMatchObject({ feedbackIntake: true });
        expect(await (await fetch(cp.url + "/api/release/overview")).json()).toMatchObject({ feedbackClusters: [] });
        expect((await fetch(url + "?path=other")).status).toBe(400);
        expect((await fetch(url, { method: "POST" })).status).toBe(405);
        expect((await fetch(url, { headers: { origin: "http://example.org" } })).status).toBe(403);
        writeFileSync(file, JSON.stringify({ ...receipt, digest: hash("bad") }));
        expect(await (await fetch(url)).json()).toEqual(feedbackView(receipt));
      } finally {
        await cp.close();
      }
      await expect(startControlPlane(options)).rejects.toThrow("反馈回执");
      const team = await startControlPlane({
        ...options,
        team: { space: "team", members: [{ id: "tester", role: "qa", tokenSha256: "0".repeat(64) }] },
      });
      try {
        expect((await fetch(team.url + path)).status).toBe(404);
      } finally {
        await team.close();
      }
      const link = join(dir, "link");
      symlinkSync(file, link);
      await expect(startControlPlane({ ...options, feedbackIntakeFile: link })).rejects.toThrow("反馈回执");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
