<div align="center">

# Agentic DevFlow

**From AI-assisted coding to AI-Native App delivery — an open-source workbench where Product, Design, QA, and Engineering co-drive AI across the full mobile lifecycle.**

[![CI](https://github.com/saintsh/agentic-devflow/actions/workflows/ci.yml/badge.svg)](https://github.com/saintsh/agentic-devflow/actions/workflows/ci.yml)
[![Release](https://img.shields.io/badge/release-v0.5.0--preview.1-6366f1)](https://github.com/saintsh/agentic-devflow/releases/tag/v0.5.0-preview.1)
[![License](https://img.shields.io/badge/license-Apache--2.0-blue)](LICENSE)
[![Node](https://img.shields.io/badge/Node.js-22%2B%20%7C%2024-339933)](docs/preview.md)

[简体中文](README.zh-CN.md) · [Why Agentic DevFlow](#why-agentic-devflow) · [AI-Native Efficiency](#where-ai-native-efficiency-actually-happens) · [Core Workflows](#core-ai-native-workflows) · [Quick Start](#choose-your-entry-point-and-quick-start) · [Maturity](#capability-maturity-and-boundaries) · [Full Framework (`framework/`)](framework/README.md)

</div>

![ClientAgentOS multi-role Web Workbench inbox showing role perspectives, concurrent agent slots, and requirement queues](docs/workspace.png)

> *Original Chinese Web Workbench UI (`ClientAgentOS`) running locally with synthetic demo data — role perspectives (All / PM / Design / QA / R&D L2), live concurrent agent slots, and requirement-level delivery queues.*

---

## Why Agentic DevFlow?

Even when every engineer uses Codex or Claude Code, **mobile app delivery rarely speeds up proportionally**. Writing code is only a small slice of shipping an app; once AI makes coding cheap, five deeper structural bottlenecks dominate:

| Deep Mobile R&D Pain Point | Why Single-Player AI Coding Fails | How Agentic DevFlow Solves It |
| :--- | :--- | :--- |
| **1. Engineers become the team's human "AI relay"** | Only engineers operate AI in a terminal. PMs clarifying edge cases, designers tweaking radius/spacing/font scale, and QA filing routine bugs still funnel through engineers — keeping devs stuck on low-risk busywork | **Multi-role AI-Native collaboration (Zero-Dev-Touch for low-risk flows):** PM, Design, and QA directly trigger AI workflows from specs, visual pins, and bug reports, freeing engineers for architecture and complex P0s |
| **2. Ephemeral AI chats break on long, async app workflows** | Shipping a mobile feature spans minutes (builds/tests), hours (design walkthroughs & QA), and days (staged rollouts). Chat sessions drop context on restart and cannot coordinate async human + agent steps | **Durable state machine & async agent queue (SQLite):** Persists requirements, clarifications, code candidates, walkthroughs, and QA rounds in one resumable lifecycle with concurrent agent slots |
| **3. Ad-hoc individual prompting never compounds into team capability** | Modern AI can inspect a screenshot and fix a single spot, but acceptance specs, design tokens, multi-device font/theme matrices, runtime repro state, and past defect lessons stay scattered in personal chats — re-explained from scratch every round | **Structured delivery context & engineering memory:** Turns PRD/Figma specs, Design Token rules, Inspector runtime bundles, and verified defect lessons into reusable, machine-readable inputs that power repeatable team pipelines |
| **4. Multi-platform duplication & drift (Android / iOS / HarmonyOS)** | Separate platform tracks duplicate business logic, drift in behavior, and require manual alignment across screens, themes, and font scales | **Single acceptance contract + KMP shared core + multi-platform matrix:** Unifies shared logic (`commonMain`), platform contracts, and per-platform visual/test verification inside one workbench |
| **5. The AI scaling dilemma: review fatigue vs. unsafe autonomy** | As AI produces more diffs, manual review becomes overwhelming — yet blind auto-merge risks breaking payment/auth flows or shipping size, startup, jank, and privacy regressions | **Decoupled verification & L1–L5 risk-tiered autonomy:** Coding agents never grade their own work. Routine UI/bug fixes move autonomously within deterministic guardrails, while high-risk paths auto-escalate to R&D L2 and release gates keep humans in control |

---

## Where AI-Native Efficiency Actually Happens

When a team adopts AI coding tools, **if spec clarification, UI walkthrough tweaks, routine bugs, and P0 incidents still serialize through the same mobile engineers, engineers remain the bottleneck**.

Take one realistic multi-platform requirement built right into the local workbench — **`REQ-CHECKOUT`** (*3-platform checkout coupon stacking & duplicate-submit guard*) — and compare how work flows:

| Work Track Inside One Requirement | Individual AI Coding (Status Quo) | Agentic DevFlow (Parallel AI-Native Routing) | AI-Native Efficiency Gain |
| :--- | :--- | :--- | :--- |
| **Spec & edge-case alignment** | Engineers read PRD/Figma, chase PMs in chat for edge cases, then manually compose prompts | AI surfaces structured clarification items; PM sign-off locks an executable acceptance contract | **Spec becomes contract**, eliminating translation loss & rework |
| **Design walkthrough tweak (`UI-101`)** | Designer drops screenshots in chat → engineer queues to fix radius/large-font overflow → rebuilds | Designer pins directly on walkthrough view & clicks *Return & Auto-Fix* → AI edits + token/visual check → fresh preview | **Low-risk Zero-Dev-Touch** — styling tweaks never interrupt engineers |
| **Reproducible routine bug (`BUG-201`)** | QA pastes steps → engineer reproduces, prompts AI, tests, and ships a new build | Repro bundle triggers red-to-green AI fix + regression rerun → loops directly back to QA retest | **Closed-loop routine fixes**, compressing cross-role wait time |
| **High-risk core incident (`BUG-202` P0)** | Mixed in with dozens of routine requests; engineers constantly context-switch | Hits risk gate (payment auth timeout) and **auto-escalates to R&D L2** with full diagnostic context | **Humans focus on high-value work** — architecture & P0 root causes |

> Run `cd framework && pnpm start` to walk through this exact `REQ-CHECKOUT` requirement (`UI-101`, `BUG-201`, and `BUG-202`) locally in under 3 minutes.

---

## Core AI-Native Workflows

### 1. Design Walkthrough → Direct AI UI Repair (Zero-Dev-Touch Preview)
> **Designer pin:** *"Card radius should be `12dp`, and titles over 2 lines must truncate with an ellipsis."*

`Pin on Screenshot (platform / theme / font scale)` → `AI Edits UI Code` → `Design Token & Overflow Audit` → `Pixel-Diff Heatmap` → `Fresh Preview Candidate`

Design feedback becomes an executable entry point instead of a chat screenshot waiting in an engineer's queue. Implemented in [`runUIWalkthroughFixWorkflow`](framework/packages/durable-engine/src/workflows.ts) and [`runDualEngineVisualCritique`](framework/packages/verifier-engine/src/visual-critic.ts).

![Visual walkthrough page with swipe curtain comparison, pin marker, and Return and Auto-Fix button](docs/walkthrough.png)

> *Visual Walkthrough view (original Chinese UI, demo data): curtain/heatmap comparison, platform/theme/font matrix, inline pin, and one-click "Return & Auto-Fix".*

### 2. QA Bug Reports → Closed-Loop AI Fix or Automatic R&D L2 Escalation
> **QA report:** *"Switching coupons leaves the previous network error banner visible."*

`QA Report + Inspector ReproBundle` → `Repro-First Failing Test (🔴)` → `AI Root-Cause Fix (🟢)` → `Independent Guardrails` → `QA Retest OR R&D L2 Dossier`

Routine reproducible bugs loop directly between QA and AI (carrying device, theme, font scale, intent history, state snapshot, and redacted HAR via [`kmp-inspector-sdk`](framework/sdks/kmp-inspector-sdk)), while high-risk or blocked bugs automatically escalate to engineers with full diagnostics. Implemented in [`runBug2VerifiedPRWorkflow`](framework/packages/durable-engine/src/workflows.ts).

![QA Defects and Tests view showing pending retest bug and P0 bug escalated to R&D L2](docs/qa.png)

> *Defects & Tests view (original Chinese UI, demo data): `BUG-201` loops straight back to QA for retest, while `BUG-202` (P0 payment auth timeout) auto-escalates to R&D L2.*

### 3. Product Spec → Executable Acceptance Contract → Multi-Platform Delivery
> **PM input:** *"Add coupon support to checkout; discount cannot exceed item total; block duplicate clicks while submitting."*

`PRD + Figma Input` → `Ambiguity & Clarification Queue` → `Executable Acceptance Contract` → `Isolated KMP Codegen` → `Candidate Build for Design & QA`

Product managers steer delivery by resolving structured clarifications and acceptance criteria instead of chasing status across tools. Implemented in [`runSpec2KmpFeatureWorkflow`](framework/packages/durable-engine/src/workflows.ts).

### 4. Built-In Engineering Foundations That Make Autonomy Safe
- **Bring Your Own Coding CLI ([`cli-drivers`](framework/packages/cli-drivers)):** Headless adapters for **Codex CLI**, **Claude Code**, **Gemini CLI**, **Cursor Agent**, and **Antigravity (`agy`)** — reuse local CLI subscriptions without vendor lock-in (`single-cli`, role-based `triad`, plus an experimental `fallback_chain` for availability fallback).
- **L1–L5 Risk-Tiered Autonomy & Release Gates ([`autonomy.ts`](framework/packages/durable-engine/src/autonomy.ts) · [`release-guardian`](framework/packages/release-guardian)):** Dynamically tightens human gates by risk class, evidence completeness, and failure streaks; enforces pre-release checks on binary size, cold-start P90, jank, restricted permissions, and SDK allowlists, with mandatory human approval for production release.
- **Deterministic Delivery Guardrails ([`verifier-engine`](framework/packages/verifier-engine) · [`context-memory`](framework/packages/context-memory)):** Runs AI edits in isolated Git worktrees, blocks weakened/skipped tests or out-of-scope edits ([`anti-hack.ts`](framework/packages/verifier-engine/src/anti-hack.ts)), binds artifacts by SHA-256 so replacement builds automatically reopen stale sign-offs, and turns confirmed defects into reusable regression memory.

---

## Choose Your Entry Point and Quick Start

This repository ships **two independently runnable entry points** with separate storage. Both default to port `4310` — run one at a time or assign a custom port.

| Entry Point | Directory & Version | Storage | Best For | Requirements |
| :--- | :--- | :--- | :--- | :--- |
| **A. Full AI-Native Workbench** *(Recommended for full experience)* | [`framework/`](framework/README.md) (`0.1.0-alpha.0`) | `.agentic-os/state.sqlite` | Full multi-role Web Workbench, durable SQLite queue, Spec/UI/Bug workflows, CLI drivers, MCP server, KMP showcase | macOS / Linux, Git, **Node.js 24**, **pnpm 12.29.0** *(JDK 21 for Kotlin tests)* |
| **B. Standalone DevFlow CLI** *(Lightweight repo integration)* | Repo root (`0.4.1-preview.1`) | `.amw/runs/` | Zero-server YAML checks, `amw init --auto` for Node/Android/KMP repos, `--repair` / `--fix-file`, artifact verification, offline QA viewer | macOS / Linux, Git, **Node.js 22+** |

### Option A: Start the Full ClientAgentOS Workbench (`framework/`)

No model account or Android SDK is required to experience the persistent multi-role workflow:

```sh
cd framework
pnpm install --frozen-lockfile
pnpm start
```

Open [http://127.0.0.1:4310/inbox](http://127.0.0.1:4310/inbox) and search `REQ-CHECKOUT`:
1. Inspect the three distinct paths on one requirement: **BUG-201** (QA retest), **UI-101** (Design walkthrough), and **BUG-202** (P0 escalated to R&D L2).
2. Close **BUG-201**, then return **UI-101** with a design note via **退回并自动修复** (Return & Auto-Fix).
3. Watch the replacement candidate automatically reopen **BUG-201** while keeping prior history intact; restart with `pnpm workbench` to confirm SQLite persistence (`AOS_SEED_DEMO=0` starts empty; `pnpm preview` uses a disposable database; `AOS_PORT=4320` changes the port).

Run the real Kotlin / Gradle worktree workflow locally (requires JDK 21):

```sh
pnpm validate:kmp
pnpm aos run bug-fix --fixture examples/kmp-showcase-app/fixtures/bug-repro-bundle.json --driver mock
pnpm aos list
```

> Full setup, live CLI driver configuration (`AOS_APPROVED_MODULES`), and test commands: **[framework/README.md](framework/README.md)**.

### Option B: Use the Standalone DevFlow CLI on Your Own Repo (Repo Root)

Try the lightweight in-memory rehearsal or disposable-repo replacement demo from the repository root:

```sh
npm ci
npm start                  # In-memory workbench rehearsal (Ctrl+C to stop)
npm start -- --retest-demo # Real checks in a disposable Git repo (#101 -> #102)
```

Onboard an existing Node.js, Android, or KMP repository (`amw init --auto` inspects manifests read-only without executing project scripts):

```sh
npm link                   # Or replace `amw` with `node /abs/path/to/dist/cli.js`
cd /path/to/your-project
amw init --auto --dry-run
amw init --auto
amw plan
amw run
```

Trigger a bounded Codex repair on measured retest failures:

```sh
amw plan --report first/report.json --feedback qa.json --feedback design.json
amw run -f retest.yaml --repair --fix-file src/target.ts
```

<details>
<summary><strong>More CLI workflows: offline QA viewer, quickstart demos, Android preflight, and legacy AMW remotes</strong></summary>

#### Additional built-in demos (from repo root after `npm ci`)
| Goal | Command | What it verifies |
| :--- | :--- | :--- |
| Web & API local checks | `npm run demo` | Resolves web/app deep links and API HTTP 200/404 locally |
| Inspect run in report viewer | `npm run workbench -- --latest-demo` | Displays step exit codes and timings locally |
| Trigger a predictable failure | `npm run demo:failure` | Empty-cart assertion exits with code 1 |
| Scripted repair + full rerun | `npm run demo:repair` | Stand-in edits a disposable copy; CLI reruns all checks (no LLM) |
| Recorded retry walkthrough | `npm run workbench` | Jump from failed attempt #1 to retest #2 ([preview](docs/workbench.png)) |
| Offline replacement report | `npm run demo:retest` | Generates standalone retest report ([preview](docs/retest.png)) |

#### Offline build review (no Node.js needed for QA / Design)
```sh
node dist/cli.js run -f examples/quickstart/amw.yaml \
  --ticket LINKS-42 --platform web --build 101 --artifact links.mjs
npm run workbench:offline   # Outputs dist/AMW-Workbench.html to share privately with the report
```
See [Build review & feedback exchange](docs/build-review.md) and [Retest guide](docs/retest.md).

#### Android emulator preflight
Requires an unlocked, English, gesture-navigation API 36 emulator ([setup](examples/android/README.md)):
```sh
ANDROID_SERIAL=emulator-5554 npm run preflight:android -- \
  --ticket TAP-43 --platform android --build 203 \
  --artifact app/build/outputs/apk/debug/app-debug.apk
```
See [Android preflight guide](docs/preflight.md) and [Team pilot timing guide](docs/team-pilot.md).

#### Existing `amw` checkouts
The `amw` command, `amw.yaml`, environment variables, and historical reports remain compatible. To update an existing HTTPS `origin`:
```sh
git remote set-url origin https://github.com/saintsh/agentic-devflow.git
```

</details>

---

## Architecture & Repository Map

```mermaid
flowchart LR
  Roles["PM · Design · QA · R&amp;D"] --> WB["Multi-Role Web Workbench &amp; CLI"]
  WB --> CP["Control Plane &amp; Durable Workflow Engine (SQLite)"]
  CP --> Drivers["CLI Drivers (Codex · Claude · Gemini · Cursor · Agy)"]
  Drivers --> Sandbox["Isolated Git Worktree Sandbox"]
  Sandbox --> Verify["Independent Verifier (Tests · Visual Critic · Device Gate · Anti-Hack)"]
  Verify -->|"Failed: feed structured diagnostics back"| Drivers
  Verify -->|"Passed: evaluate L1-L5 autonomy"| Candidate["Candidate Build &amp; Release Guardian"]
  Candidate -->|"Review, L2 escalation, or human release gate"| Roles
```

| Path | Role |
| :--- | :--- |
| `framework/apps/web-workbench` | Original multi-role Chinese Web Workbench (`ClientAgentOS`) |
| `framework/apps/control-plane` | Local HTTP/SSE server, requirement desk, inspector ingest, async task scheduler |
| `framework/packages/durable-engine` | Durable SQLite workflows (`Spec2KmpFeature`, `UIWalkthroughFix`, `Bug2VerifiedPR`) & L1–L5 autonomy policy |
| `framework/packages/verifier-engine` | Isolated Git sandboxes, Dual-Engine Visual Critic, Anti-Reward-Hacking audit, KMP/Gradle runners |
| `framework/packages/cli-drivers` | Headless adapters for Codex, Claude Code, Gemini CLI, Cursor Agent, Antigravity, and Mock |
| `framework/packages/context-memory` | Engineering knowledge store, model routing metrics, verified defect memory |
| `framework/packages/release-guardian` | Release gate checks (size, cold-start P90, jank, restricted permissions, SDK allowlist) & canary policies |
| `framework/packages/platform-mcp-server` & `mcp-connectors` | Scoped MCP server & Figma/GitHub connectors |
| `framework/sdks/kmp-inspector-sdk` | KMP SDK capturing `ReproBundle` (device, font scale, intents, HAR, UI node refs, crashes) |
| `framework/examples/kmp-showcase-app` | Standalone KMP + Android example app for end-to-end verification |
| `src/` & `workbench/` | Standalone DevFlow CLI (`amw`), YAML runner, Node/Android/KMP detector, offline HTML viewer |

---

## Capability Maturity and Boundaries

| Capability | Status | Honest Assessment |
| :--- | :---: | :--- |
| Durable multi-role workbench & candidate lifecycle | 🟢 Verified | SQLite persistence, role queues, L2 escalation, and replacement-build reopening verified end to end (526 framework tests + 9 UI suites in CI) |
| Isolated worktree verification & anti-hack guardrails | 🟢 Verified | Real Kotlin/Gradle execution, red-to-green verification, and diff guardrails verified in CI |
| Visual pixel-diff, Design Token & text-overflow critique | 🟢 Verified | Deterministic comparison and token/overflow rules verified in test suite |
| PM / Design / QA direct AI-driven delivery on real apps | 🟡 Preview | Full workflows shipped; default demo uses synthetic data & mock edits — live repos require local setup |
| Multi-CLI driver support & experimental fallback chain | 🟡 Preview | 5 CLI adapters + unit-tested fallback; live runs so far used Codex CLI — cross-CLI lift is unmeasured |
| Engineering memory, L1–L5 autonomy & release gates | 🟡 Preview | Policy engines implemented; org auth, signing, device farms & production release require custom wiring |
| Zero-config external KMP module wiring in `framework/` | ⚪ Next Stage | Root CLI detects renamed modules (e.g. `:core`); `framework/` currently defaults to `:shared:jvmTest` |
| End-to-end human team time-saved proof | ⚪ Pending | Paired human timing kit is included ([`docs/team-pilot.md`](docs/team-pilot.md)); human trial data pending |

### Safety & Usage Boundaries
- **Demo vs. Live Execution:** Out-of-the-box demos run synthetic data and simulated edits with zero model spend. Live execution requires authorizing your CLI driver, explicitly approving writable modules (`AOS_APPROVED_MODULES` / `--fix-file`), and reviewing diffs before committing.
- **Permissions & Privacy:** Workflow commands inherit your local user permissions and environment variables. Keep credentials, signing keys, and production publish commands outside automated repair steps. `.amw/runs/` and `.agentic-os/` may hold private reports or screenshots — see [SECURITY.md](SECURITY.md) and [framework/SECURITY.md](framework/SECURITY.md).
- **Separate Storage:** Root CLI runs (`.amw/`) do not automatically become Workbench sign-offs (`.agentic-os/state.sqlite`).

---

<div align="center">

[Contributing](CONTRIBUTING.md) · [Roadmap](ROADMAP.md) · [Preview Notes](docs/preview.md) · [Security](SECURITY.md) · [Onboarding Guide](docs/onboarding.md)

</div>
