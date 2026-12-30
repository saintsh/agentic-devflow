#!/usr/bin/env node
import { projectChangeCommand } from "./project-change.js";
import { createPrivateKey } from "node:crypto";
import { execFileSync, spawn } from "node:child_process";
import { readFileSync } from "node:fs";
import { join, resolve, isAbsolute } from "node:path";
import { runEnvironmentDoctor } from "@client-agent-os/cli-drivers";
import {
  CliDriverIdSchema,
  ReproBundleSchema,
  SpecInputSchema,
  loadAgenticConfig,
  type CliDriverId,
} from "@client-agent-os/core-types";
import {
  SqliteWorkflowStore,
  loadCheckoutTokenRenderDefaults,
  renderCheckoutVisualPng,
  runBug2VerifiedPRWorkflow,
  preflightReferenceDevices, executeReferenceDevices, runReferenceBuild, runCandidateCiVerification, runCiJob, verifySharedJob, runProjectReplay, reviewProjectReplay,
  runMobileAgentBenchmark,
  runSpec2KmpFeatureWorkflow,
  runUIWalkthroughFixWorkflow,
  type CandidateManifest,
} from "@client-agent-os/durable-engine";
import {
  createOrPreviewGitHubPr,
  fetchFigmaNodePng,
  renderEvidenceCardPrMarkdown,
} from "@client-agent-os/mcp-connectors";
import { KmpOhosStackPack } from "@client-agent-os/stack-pack-kmp-ohos";

function parseFlag(args: string[], flag: string): string | undefined {
  const idx = args.indexOf(flag);
  if (idx === -1) return undefined;
  return args[idx + 1];
}

function localWorkbench(args: string[]) {
  const base = new URL(parseFlag(args, "--url") ?? "http://127.0.0.1:4310");
  if (!["localhost", "127.0.0.1", "[::1]"].includes(base.hostname) || base.protocol !== "http:" ||
      base.username || base.password) throw Error("仅允许本机工作台");
  return base;
}

function printHelp(): void {
  console.log(`
ClientAgentOS CLI (aos) — v0.1 Control Plane
Usage:
  aos draft submit --req <reqId> --revision <number> [--url http://127.0.0.1:4310]
  aos draft show --job <jobId> [--url http://127.0.0.1:4310]
  aos draft rebuild --job <jobId> --revision <number> --draft <hash> [--url <local>]
  aos draft approve --job <jobId> --revision <number> --draft <hash> --receipt <hash> --request <id> [--url <local>]
    Approval reads the RD credential from AOS_RD_TOKEN, never from command arguments.
  aos device show --req <reqId> [--url <local>]
  aos device open --req <id> --revision <n> --candidate <id> --manifest <hash> --attempt <build> --build-receipt <hash> [--previous <device>]
  aos device preflight|review <same build selection> --device-attempt <id> [--config <local.json>]
  aos device run <same build selection> --device-attempt <id> --config <local.json> --execute-on-devices --grant <file> < device-key.pem
  aos platform show --req <reqId> [--url <local>]
  aos platform open --req <reqId> --revision <number> --candidate <id> --manifest <hash> [--previous <attemptId>] [--url <local>]
  aos platform build --req <reqId> --revision <number> --candidate <id> --manifest <hash> --attempt <attemptId> --config <reference.json> [--url <local>] < ci-key.pem
  aos platform review --req <reqId> --revision <number> --candidate <id> --manifest <hash> --attempt <attemptId> [--url <local>]
  aos doctor [--config <path>]
  aos validate-kmp [project-dir]
  aos project-change locate --repo <root> --request <json>
  aos project-change deliver --repo <root> --artifacts <dir> --request <json> --bundle [--prior-trust <json> --prior-artifacts <dir>]
  aos project-change reuse-id
  aos project-change reuse --repo <root> --artifacts <dir> --matrix <json> --prior-trust <json> --prior-artifacts <dir> < measurement.pem
  aos project-change reuse-review --artifacts <dir> --run <id> --public-key <pem> [--repo <root> --matrix <json> --prior-trust <json> --prior-artifacts <dir>]
  aos project-change prepare --repo <root> --artifacts <dir> --mission <json> (--auto-adapter | --harness <js>) [--prior-trust <json> --prior-artifacts <dir>]
  aos project-change propose --repo <root> --artifacts <dir> --plan <json> [--prior-trust <json> --prior-artifacts <dir>] < developer.pem
  aos project-change apply --repo <root> --artifacts <dir> --run <id> --developer-key <public.pem> --candidate <sha256>
  aos project-change verify --repo <root> --artifacts <dir> --run <id> --developer-key <public.pem> --bundle < verifier.pem
  aos project-change audit --repo <root> --artifacts <dir> --run <id> --developer-key <public.pem> --public-key <verifier-public.pem> < auditor.pem
  aos project-change review --artifacts <dir> --run <id> --developer-key <public.pem> --public-key <verifier-public.pem> [--auditor-key <public.pem>] [--repo <root>] [--prior-trust <json> --prior-artifacts <dir>]
  aos project-replay --repo <root> --profile <profile.json> --probe <test.js> --design <reference.png> --artifacts <dir> < private.pem
  aos project-review --artifacts <dir> --run <id> --public-key <public.pem>
  aos ci-worker --url <control-plane> --job <id> --artifacts <dir> [--shared --module <module> --repo <path> | --adapter <absolute-path>]
  aos ci-verify --candidate <manifest.json|http-url> [--repo <path>] [--artifacts <dir>] [--figma-file <key>] [--figma-node <id>] [--figma-base-url <url>] [--figma-token <token>] [--notify <control-plane-url> --attempt <signed-run>] [--config <path>]
  aos sim-capture <ios|android> [--out <png-path>] [--repo <path>]
  aos pr <runId> --owner <org> --repo <name> [--branch <head>] [--base main] [--config <path>]
  aos ingest-bundle --bundle <repro-bundle.json> [--url http://127.0.0.1:4310] [--req <reqId>] [--driver <mode>]
  aos run <spec|ui-fix|bug-fix> --fixture <json-path> [--driver agy-cli|gemini-cli|codex-cli|claude-code|cursor-agent|mock] [--live-gradle] [--config <path>]
  aos benchmark [--config <path>]
  aos list [--config <path>]
  aos inspect <runId> [--config <path>]
  aos claim <runId> [--config <path>]
`);
}

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  const cmd = args[0];

  if (!cmd || cmd === "-h" || cmd === "--help") {
    printHelp();
    return;
  }

  if (cmd === "device") {
    const op = args[1], reqId = parseFlag(args,"--req"), base = localWorkbench(args);
    if (!reqId || !/^[\w-]{1,160}$/.test(reqId) || !op || !["show","open","preflight","review","run"].includes(op))
      throw Error("请指定设备轮次操作和需求编号");
    const build = { revision:Number(parseFlag(args,"--revision")),candidateId:parseFlag(args,"--candidate"),
      manifestHash:parseFlag(args,"--manifest"),attemptId:parseFlag(args,"--attempt"),
      buildReceiptHash:parseFlag(args,"--build-receipt") };
    const selection = {...build,deviceAttemptId:parseFlag(args,"--device-attempt")};
    if (op!=="run" && (args.includes("--execute-on-devices") || args.includes("--grant")))
      throw Error("当前操作不接受设备执行权限");
    if (op==="preflight" || op==="run") {
      const file = parseFlag(args,"--config");
      if (!file) throw Error("请指定本地设备核验配置");
      const job = { base,reqId,selection,config:JSON.parse(readFileSync(file,"utf8")) };
      if (op==="preflight") {
        console.log(JSON.stringify(await preflightReferenceDevices(job)));
        return;
      }
      const grant = parseFlag(args,"--grant");
      if (!args.includes("--execute-on-devices") || !grant || process.stdin.isTTY)
        throw Error("需要显式执行开关、限时双机授权和独立设备签名密钥");
      const pem = readFileSync(0);
      try {
        const key = createPrivateKey(pem);
        pem.fill(0);
        console.log(JSON.stringify(await executeReferenceDevices(job,JSON.parse(readFileSync(grant,"utf8")),key)));
      } finally { pem.fill(0); }
      return;
    }
    const body = op==="show" ? undefined : op==="review" ? selection :
      {...build,previousDeviceAttemptId:parseFlag(args,"--previous") ?? null};
    const url = new URL("/api/requirements/"+reqId+"/device-"+(op==="review"?"review":"round"),base);
    const response = await fetch(url,{method:body?"POST":"GET",redirect:"error",
      headers:{"content-type":"application/json"},body:body && JSON.stringify(body)});
    const result = await response.json() as { error?: string };
    if (!response.ok) throw Error(result.error ?? "设备轮次操作失败");
    console.log(JSON.stringify(result));
    return;
  }

  if (cmd === "platform") {
    const op = args[1], id = parseFlag(args, "--req");
    if (!id || !/^[\w-]+$/.test(id) || !op || !["show","open","review","build"].includes(op))
      throw Error("请指定端侧轮次操作和需求编号");
    const subject = { revision: Number(parseFlag(args, "--revision")), candidateId: parseFlag(args, "--candidate"),
      manifestHash: parseFlag(args, "--manifest") };
    const attemptId = parseFlag(args, "--attempt");
    if (op !== "show" && (!Number.isSafeInteger(subject.revision) || !subject.candidateId ||
        !subject.manifestHash || (["review","build"].includes(op) && !attemptId))) throw Error("请指定版本、候选、清单摘要和对应轮次");
    if (op === "build") {
      const url = localWorkbench(args), file = parseFlag(args, "--config");
      if (!file || process.stdin.isTTY) throw Error("请指定本地构建配置并从标准输入传入独立签名密钥");
      const config = JSON.parse(readFileSync(file,"utf8"));
      const pem = readFileSync(0);
      try {
        const key = createPrivateKey(pem);
        pem.fill(0);
        console.log(JSON.stringify(await runReferenceBuild(url,id,{...subject,attemptId},config,key)));
      } finally { pem.fill(0); }
      return;
    }
    const body = op === "show" ? undefined : op === "review" ? { ...subject, attemptId } :
      { ...subject, previousAttemptId: parseFlag(args, "--previous") ?? null };
    const url = new URL("/api/requirements/" + id + "/platform-" + (op === "review" ? op : "round"), localWorkbench(args));
    const response = await fetch(url, { method: body ? "POST" : "GET", redirect: "error",
      headers: { "content-type": "application/json" }, body: body && JSON.stringify(body) });
    const result = await response.json() as { error?: string };
    if (!response.ok) throw Error(result.error ?? "端侧轮次操作失败");
    console.log(JSON.stringify(result));
    return;
  }

  if (cmd === "draft") {
    const op = args[1], submit = op === "submit", read = op === "show";
    const id = parseFlag(args, submit ? "--req" : "--job");
    const revision = Number(parseFlag(args, "--revision"));
    if (!op || !["submit","show","rebuild","approve"].includes(op) || !id || !/^[\w-]+$/.test(id) ||
        (!read && (!Number.isSafeInteger(revision) || revision < 1))) throw Error("请指定草稿任务或需求和版本");
    const base = localWorkbench(args);
    const url = new URL(submit ? "/api/requirements/" + id + "/dev" : "/api/jobs/" + id + "/" + (read ? "proposals" : op), base);
    const draft = parseFlag(args, "--draft"), receiptHash = parseFlag(args, "--receipt"), requestId = parseFlag(args, "--request");
    if (!read && !submit && !draft) throw Error("请绑定待复建的草稿摘要");
    if (op === "approve" && (!receiptHash || !requestId || !process.env.AOS_RD_TOKEN))
      throw Error("请提供回执摘要、独立请求号和研发审批凭证");
    const headers: Record<string,string> = { "Content-Type": "application/json" };
    if (op === "approve") headers.Authorization = "Bearer " + process.env.AOS_RD_TOKEN;
    const body = submit ? { revision, driverMode: "native-codex", async: true } :
      op === "approve" ? { revision, draft, receiptHash, requestId } : { revision, draft };
    const response = await fetch(url, { redirect: "error", method: read ? "GET" : "POST", headers,
      body: read ? undefined : JSON.stringify(body) });
    const data = await response.json() as { error?: string };
    if (!response.ok) throw Error(data.error ?? "工作台操作失败");
    console.log(JSON.stringify(data));
    return;
  }

  if (cmd === "project-change") {
    console.log(JSON.stringify(await projectChangeCommand(args)));
    return;
  }

  if (cmd === "project-replay" || cmd === "project-review") {
    const required = (name: string) => {
      const value = parseFlag(args, name);
      if (!value || value.startsWith("--")) throw Error("请提供 " + name);
      return value;
    };
    const artifactsDir = resolve(required("--artifacts"));
    const review = cmd === "project-review"
      ? reviewProjectReplay(artifactsDir, required("--run"), readFileSync(required("--public-key"), "utf8")).review
      : runProjectReplay({
          artifactsDir, repoRoot: required("--repo"), profile: JSON.parse(readFileSync(required("--profile"), "utf8")),
          probe: required("--probe"), design: required("--design"), privateKey: createPrivateKey(readFileSync(0)),
        });
    console.log(JSON.stringify(review));
    if (!review.result.passed) process.exitCode = 1;
    return;
  }

  const configPath = parseFlag(args, "--config");
  const config = loadAgenticConfig(configPath);

  if (cmd === "ci-worker") {
    const adapter = parseFlag(args, "--adapter");
    const shared = args.includes("--shared");
    const module = parseFlag(args, "--module");
    const dir = parseFlag(args, "--artifacts");
    if (!dir || (shared ? !module || adapter : !adapter || !isAbsolute(adapter)))
      throw new Error("请指定证据目录，选择 --shared --module 或 --adapter 绝对路径");
    const artifactsDir = resolve(dir);
    const repoRoot = resolve(parseFlag(args, "--repo") ?? config.project.repo_root);
    const token = process.env.AOS_CI_TOKEN;
    delete process.env.AOS_CI_TOKEN;
    const privateKey = shared ? createPrivateKey(readFileSync(0)) : undefined;
    const receipt = await runCiJob({
      url: parseFlag(args, "--url") ?? "", job: parseFlag(args, "--job") ?? "", token,
      scope: shared ? "shared" : "platform",
      execute: async job => {
        if (privateKey) return verifySharedJob(job, { repoRoot, artifactsDir, module: module!, privateKey });
        await new Promise<void>((done, fail) => {
          const child = spawn(adapter!, [], { stdio: ["pipe", "inherit", "inherit"], signal: job.signal });
          child.on("error", fail);
          child.stdin.on("error", fail);
          child.on("close", code => code === 0 ? done() : fail(new Error("受信平台执行器未完成")));
          child.stdin.end(JSON.stringify({ manifest: job.manifest, attemptId: job.attemptId, repoRoot, artifactsDir }));
        });
      },
    });
    console.log(JSON.stringify(receipt));
    if (receipt.status !== "completed") process.exitCode = 1;
    return;
  }

  if (cmd === "doctor") {
    const report = await runEnvironmentDoctor(config);
    console.log("\n=== ClientAgentOS Environment Doctor ===");
    console.log(`Timestamp: ${report.timestamp}\n`);

    console.log("1. Phase 0 AI CLI Triad (Gemini CLI / Codex CLI / Claude Code):");
    for (const d of report.cliDrivers) {
      const badge = d.ready ? "[READY]" : d.installed ? "[NEEDS AUTH]" : "[MISSING]";
      console.log(
        `  ${badge.padEnd(13)} ${d.driverId.padEnd(12)} cmd=${d.command.padEnd(7)} auth=${d.authMode.padEnd(11)} ${d.version ?? d.note}`,
      );
    }

    console.log("\n2. Mobile Three-Platform Toolchains (Android + iOS + HarmonyOS):");
    for (const t of report.toolchains) {
      const badge = t.installed ? "[OK]" : "[--]";
      console.log(
        `  ${badge.padEnd(6)} [${t.category.padEnd(9)}] ${t.name.padEnd(11)} ${t.version ?? "not installed"}`,
      );
    }
    console.log("");
    return;
  }

  if (cmd === "validate-kmp") {
    const targetDir = resolve(args[1] ?? config.project.repo_root);
    const pack = new KmpOhosStackPack();
    const report = pack.validateContracts(targetDir);
    const plan = pack.planVerification(config.project.targets);

    console.log(`\n=== KMP Three-Platform AI-Ready Contract Audit ===`);
    console.log(`Stack Pack   : ${pack.displayName}`);
    console.log(`Project Root : ${report.projectRoot}`);
    console.log(`Overall Score: ${report.overallScore}/100 (${report.passed ? "PASSED" : "NEEDS ATTENTION"})`);
    console.log(`Targets Found: ${report.targetsDetected.join(", ") || "none"}`);
    console.log(`Shared Ratio : ${(report.commonCodeRatio * 100).toFixed(0)}%\n`);

    for (const c of report.checks) {
      const badge = c.passed ? "[PASS]" : "[FAIL]";
      console.log(`  ${badge} ${c.contractId} ${c.name} (${c.score}/100)`);
      for (const detail of c.details) {
        console.log(`         - ${detail}`);
      }
    }

    console.log("\nPlanned Verification Pyramid:");
    for (const step of plan) {
      console.log(
        `  [${step.tier.toUpperCase()} | ${step.target.padEnd(9)}] ~${step.estimatedSec}s  ${step.command} ${step.args.join(" ")}`,
      );
    }
    console.log("");
    process.exitCode = report.passed ? 0 : 1;
    return;
  }

  if (cmd === "benchmark") {
    const report = await runMobileAgentBenchmark({ config });
    console.log("\n=== ClientAgentOS Mobile Agent Leaderboard (KMP 3-Platform Golden Eval) ===");
    console.log(`Suite Size: ${report.suiteSize} cases | Mode: ${report.mode}\n`);
    console.log(report.markdownTable);
    console.log("");
    return;
  }

  if (cmd === "ci-verify") {
    const candidateRef = parseFlag(args, "--candidate");
    if (!candidateRef) {
      console.error(
        "Usage: aos ci-verify --candidate <manifest.json|http-url> [--repo <path>] [--artifacts <dir>] [--figma-file <key>] [--figma-node <id>] [--notify <control-plane-url> --attempt <signed-run>]",
      );
      process.exitCode = 1;
      return;
    }

    let manifest: CandidateManifest;
    if (/^https?:\/\//i.test(candidateRef)) {
      const res = await fetch(candidateRef);
      if (!res.ok) {
        throw new Error(`Failed to fetch candidate manifest (${res.status}): ${await res.text()}`);
      }
      manifest = (await res.json()) as CandidateManifest;
    } else {
      manifest = JSON.parse(readFileSync(resolve(candidateRef), "utf-8")) as CandidateManifest;
    }

    const repoRoot = resolve(parseFlag(args, "--repo") ?? config.project.repo_root);
    const artifactsDir = resolve(parseFlag(args, "--artifacts") ?? config.storage.artifacts_dir);
    const figmaFile = parseFlag(args, "--figma-file") ?? "figma-demo-kmp-checkout";
    const explicitFigmaNode = parseFlag(args, "--figma-node");
    const figmaBaseUrl = parseFlag(args, "--figma-base-url") ?? process.env.FIGMA_API_BASE_URL;
    const figmaToken = parseFlag(args, "--figma-token") ?? process.env.FIGMA_ACCESS_TOKEN;
    const maxDiffRaw = parseFlag(args, "--max-diff");
    const maxDiffRatioPct = maxDiffRaw ? Number(maxDiffRaw) : undefined;
    const notifyUrl = parseFlag(args, "--notify");

    if (notifyUrl) {
      const attemptId = parseFlag(args, "--attempt");
      if (!attemptId) throw new Error("--notify requires --attempt <signed CI attempt ID>");
      const target = `${notifyUrl.replace(/\/$/, "")}/api/requirements/${encodeURIComponent(manifest.reqId)}/qa/run-tests`;
      const notifyRes = await fetch(target, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ candidateId: manifest.candidateId, attemptId }),
      });
      if (!notifyRes.ok) {
        throw new Error(`Failed to notify control plane (${notifyRes.status}): ${await notifyRes.text()}`);
      }
      const { requirement } = await notifyRes.json() as { requirement: {
        candidate: { checks: { platform: string; status: string; detail: string }[] };
        readiness: { readyForQa: boolean; readyForIntegration: boolean };
      } };
      for (const c of requirement.candidate.checks) console.log(c.platform, c.status, c.detail);
      console.log("QA ready", requirement.readiness.readyForQa, "Integration ready", requirement.readiness.readyForIntegration);
      process.exitCode = requirement.readiness.readyForIntegration ? 0 : 1;
      return;
    }

    console.log(`\n=== ClientAgentOS Independent CI Candidate Verifier ===`);
    console.log(`Candidate  : ${manifest.candidateId} (req=${manifest.reqId}, rev=v${manifest.revision})`);
    console.log(`Base Commit: ${manifest.baseRevision}`);
    console.log(`Platforms  : ${manifest.platforms.join(", ")}`);
    console.log(`Artifacts  : ${artifactsDir}/verification/${manifest.candidateId}\n`);

    const result = await runCandidateCiVerification({
      manifest,
      repoRoot,
      artifactsDir,
      maxDiffRatioPct,
      resolveReferencePng: async ({ platform, theme, fontScale, designTokensPath }) => {
        const defaults = loadCheckoutTokenRenderDefaults(designTokensPath);
        const scaleTag = fontScale >= 1.2 ? "1.3" : "1";
        const slotNodeId =
          explicitFigmaNode ??
          (figmaBaseUrl ? `checkout:${platform}:${theme}:${scaleTag}` : "104:882");
        const rendered = await fetchFigmaNodePng({
          fileKey: figmaFile,
          nodeId: slotNodeId,
          apiBaseUrl: figmaBaseUrl,
          figmaAccessToken: figmaToken,
          fallbackRenderer: () =>
            renderCheckoutVisualPng({
              ...defaults,
              platform,
              theme,
              fontScale,
            }),
        });
        return { buffer: rendered.pngBuffer, source: rendered.source };
      },
    });

    console.log(`Tier-0 JVM : ${result.tier0.passed ? "PASSED" : "FAILED"} (${result.tier0.passedTests.length} passed, ${result.tier0.failedTests.length} failed, ${result.tier0.durationMs}ms)`);
    for (const r of result.reports) {
      console.log(
        `  [${r.platform.padEnd(9)}] device=unverified tests=${r.tests.filter((t) => t.status === "passed").length}/${r.tests.length} mode=${result.packagingModes[r.platform]} sha256=${r.artifactSha256?.slice(0, 12) ?? "none"}...`,
      );
    }

    console.log("Diagnostic attempt " + result.attemptId + " · formal platform acceptance pending");
    process.exitCode = result.tier0.passed && Object.values(result.visualSlots).every(s => s.matched) ? 0 : 1;
    return;
  }

  if (cmd === "sim-capture") {
    const target = args[1];
    if (target !== "ios" && target !== "android") {
      console.error("Usage: aos sim-capture <ios|android> [--out <png-path>] [--repo <path>]");
      process.exitCode = 1;
      return;
    }
    const repoRoot = resolve(parseFlag(args, "--repo") ?? config.project.repo_root);
    const outPath = resolve(
      parseFlag(args, "--out") ??
        join(config.storage.artifacts_dir, "simulator-captures", `${target}-live.png`),
    );
    const script =
      target === "ios"
        ? join(repoRoot, "platforms/ios/run-ios-simulator.sh")
        : join(repoRoot, "platforms/android/run-android-emulator.sh");
    const scriptArgs =
      target === "ios"
        ? [script, join(config.storage.artifacts_dir, "simulator-captures", "ShowcaseCheckout.app"), outPath]
        : [script, outPath];
    execFileSync("bash", scriptArgs, { cwd: repoRoot, stdio: "inherit" });
    return;
  }

  if (cmd === "ingest-bundle") {
    const bundlePath = parseFlag(args, "--bundle");
    if (!bundlePath) {
      console.error(
        "Usage: aos ingest-bundle --bundle <repro-bundle.json> [--url http://127.0.0.1:4310] [--req <reqId>] [--driver <mode>]",
      );
      process.exitCode = 1;
      return;
    }
    const baseUrl = (parseFlag(args, "--url") ?? "http://127.0.0.1:4310").replace(/\/$/, "");
    const reqId = parseFlag(args, "--req");
    const driverMode = parseFlag(args, "--driver");
    const runLiveTier0Gradle = args.includes("--live-gradle");
    const bundle = ReproBundleSchema.parse(
      JSON.parse(readFileSync(resolve(bundlePath), "utf-8")),
    );
    const res = await fetch(`${baseUrl}/api/inspector/ingest`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        reqId,
        driverMode,
        runLiveTier0Gradle,
        bundle,
      }),
    });
    const text = await res.text();
    if (!res.ok) {
      throw new Error(`Ingest failed (${res.status}): ${text}`);
    }
    console.log(text);
    return;
  }

  const sqlitePath = resolve(config.storage.sqlite_path);
  const store = new SqliteWorkflowStore(sqlitePath);

  try {
    if (cmd === "list") {
      const runs = store.listRuns(20);
      console.log(`\n=== Persisted Workflow Runs (${sqlitePath}) ===`);
      if (runs.length === 0) {
        console.log("  No runs recorded yet.");
      }
      for (const r of runs) {
        console.log(`  ${r.runId.padEnd(18)} ${r.kind.padEnd(22)} ${r.status.padEnd(11)} ${r.createdAt}`);
      }
      console.log("");
      return;
    }

    if (cmd === "pr") {
      const runId = args[1];
      const owner = parseFlag(args, "--owner") ?? process.env.GITHUB_OWNER;
      const repo = parseFlag(args, "--repo") ?? process.env.GITHUB_REPO ?? config.project.name;
      const headBranch = parseFlag(args, "--branch") ?? `aos/${runId ?? "candidate"}`;
      const baseBranch = parseFlag(args, "--base") ?? "main";
      if (!runId || !owner) {
        console.error("Usage: aos pr <runId> --owner <org> --repo <name> [--branch <head>] [--base main]");
        process.exitCode = 1;
        return;
      }
      const card = store.getEvidenceCard(runId);
      if (!card) {
        console.error(`Evidence card not found for runId: ${runId}`);
        process.exitCode = 1;
        return;
      }
      const result = await createOrPreviewGitHubPr(card, {
        owner,
        repo,
        headBranch,
        baseBranch,
      });
      console.log(JSON.stringify(result, null, 2));
      return;
    }

    if (cmd === "inspect" || cmd === "claim") {
      const runId = args[1];
      if (!runId) {
        console.error(`Usage: aos ${cmd} <runId>`);
        process.exitCode = 1;
        return;
      }
      const run = store.getRun(runId);
      if (!run) {
        console.error(`Run not found: ${runId}`);
        process.exitCode = 1;
        return;
      }
      const steps = store.listSteps(runId);
      const events = store.listEvents(runId);
      const card = store.getEvidenceCard(runId);
      if (cmd === "claim") {
        console.log("\n=== L2 AI IDE Handoff Dossier ===");
        console.log(
          JSON.stringify(
            {
              runId,
              status: run.status,
              input: JSON.parse(run.inputJson),
              steps,
              card,
              prMarkdown: card ? renderEvidenceCardPrMarkdown(card) : null,
            },
            null,
            2,
          ),
        );
        return;
      }
      console.log(JSON.stringify({ run, steps, eventsCount: events.length, card }, null, 2));
      return;
    }

    if (cmd === "run") {
      const flow = args[1];
      const fixturePath = parseFlag(args, "--fixture");
      const rawDriver = parseFlag(args, "--driver");
      const runLiveTier0Gradle = args.includes("--live-gradle");
      const overrideDriver: CliDriverId | undefined = rawDriver
        ? CliDriverIdSchema.parse(rawDriver)
        : undefined;

      if (!flow || !fixturePath) {
        console.error("Usage: aos run <spec|ui-fix|bug-fix> --fixture <json-path> [--driver ...] [--live-gradle]");
        process.exitCode = 1;
        return;
      }

      const fixtureJson = JSON.parse(readFileSync(resolve(fixturePath), "utf-8"));
      const runtimeCtx = {
        config,
        store,
        overrideDriver,
        runLiveTier0Gradle,
        onEvent: (ev: { stepId: string; driver: string; type: string; summary: string }) => {
          console.log(`  [${ev.driver.padEnd(11)} | ${ev.type.padEnd(9)}] (${ev.stepId}) ${ev.summary}`);
        },
      };

      console.log(`\n=== Launching Durable Workflow: ${flow} ===`);
      let card;
      if (flow === "spec") {
        card = await runSpec2KmpFeatureWorkflow(SpecInputSchema.parse(fixtureJson), runtimeCtx);
      } else if (flow === "ui-fix") {
        card = await runUIWalkthroughFixWorkflow(ReproBundleSchema.parse(fixtureJson), runtimeCtx);
      } else if (flow === "bug-fix") {
        card = await runBug2VerifiedPRWorkflow(ReproBundleSchema.parse(fixtureJson), runtimeCtx);
      } else {
        throw new Error(`Unknown workflow "${flow}". Expected: spec | ui-fix | bug-fix`);
      }

      console.log("\n=== Evidence Card ===");
      console.log(JSON.stringify(card, null, 2));
      return;
    }

    printHelp();
  } finally {
    store.close();
  }
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : String(err));
  process.exitCode = 1;
});
