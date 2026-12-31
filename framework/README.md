# ClientAgentOS · Agentic DevFlow Full Framework

[← Back to Repository Overview](../README.md) · [简体中文](README.zh-CN.md) · [Configuration](agentic.config.example.yaml) · [Native Adapter](config/README.md) · [Security & Data](SECURITY.md)

> **Workspace version `0.1.0-alpha.0`** (part of `v0.5.0-preview.1`) · Runs independently of the root DevFlow CLI (`0.4.1-preview.1`) with its own SQLite database (`.agentic-os/state.sqlite`). Both entry points default to port `4310` — use `AOS_PORT` if running alongside the root preview.

This workspace contains the full AI-Native engineering workbench: the original Chinese [Web Workbench](apps/web-workbench/src/App.tsx), [local control plane](apps/control-plane), [SQLite durable workflow engine](packages/durable-engine), [independent verifier & visual critic](packages/verifier-engine), [headless CLI drivers](packages/cli-drivers), [MCP server & connectors](packages/platform-mcp-server), [release guardian](packages/release-guardian), [KMP Inspector SDK](sdks/kmp-inspector-sdk), and a standalone [KMP showcase app](examples/kmp-showcase-app).

---

## Run Locally

Requires **macOS or Linux**, **Git**, **Node.js 24**, and **pnpm 12.29.0** (run from this `framework/` directory):

```sh
pnpm install --frozen-lockfile
pnpm start
```

Open [http://127.0.0.1:4310/inbox](http://127.0.0.1:4310/inbox) and search `REQ-CHECKOUT`:
1. Open **BUG-201**, check the candidate ID, and close the sample retest.
2. Open **UI-101**, enter a design walkthrough comment, and click **退回并自动修复** (Return & Auto-Fix).
3. Observe how generating a replacement candidate automatically reopens **BUG-201** while keeping the old build's decision in history.
4. Restart with `pnpm workbench` to confirm SQLite persistence across restarts.

### Database & Port Options
- **Resume existing database:** `pnpm workbench` (after building; stores state in `.agentic-os/state.sqlite`)
- **Start with an empty database:** `AOS_SEED_DEMO=0 pnpm workbench` (does not erase an existing database)
- **Disposable rehearsal:** `pnpm preview` (temporary database removed on Ctrl+C; restricts live execution)
- **Custom port:** `AOS_PORT=4320 pnpm workbench` (bind locally only; never expose to the public internet)

---

## Try Workflows & Connect Your Repository

Run the local doctor, KMP contract check, and mock bug-fix workflow (requires **JDK 21** for Gradle checks):

```sh
pnpm aos doctor
pnpm validate:kmp
pnpm aos run bug-fix --fixture examples/kmp-showcase-app/fixtures/bug-repro-bundle.json --driver mock
pnpm aos list
```

To connect your own repository:
1. Copy [`agentic.config.example.yaml`](agentic.config.example.yaml) to a local `agentic.config.yaml` and configure `project.repo_root`, `project.targets`, and separate `storage` paths (`AOS_CONFIG` sets the server config path; `--config` sets it for `pnpm aos`).
2. Authorize your preferred CLI driver (**Codex CLI**, **Claude Code**, **Gemini CLI**, **Cursor Agent**, or **Antigravity**) and register allowed module paths with `AOS_APPROVED_MODULES`.
3. Select the driver and enable live JVM verification in Workbench Settings. Review every diff and test result before committing.

> **Current KMP module note:** In `v0.5.0-preview.1`, the full framework's KMP plan and execution default to `:shared:jvmTest`. Dynamic module selection (matching the root CLI's auto-detector) is planned for the next preview.

---

## Module Map

| Area | Packages / Apps | Boundary |
| :--- | :--- | :--- |
| Multi-role UI & control plane | [`apps/web-workbench`](apps/web-workbench) · [`apps/control-plane`](apps/control-plane) | Default demo uses synthetic data & mock edits; SQLite and queue run for real |
| Durable workflows & memory | [`packages/durable-engine`](packages/durable-engine) · [`packages/context-memory`](packages/context-memory) | Local SQLite; role switcher is a view filter, not user authentication |
| Coding CLI & MCP layer | [`packages/cli-drivers`](packages/cli-drivers) · [`packages/platform-mcp-server`](packages/platform-mcp-server) · [`packages/mcp-connectors`](packages/mcp-connectors) | Bring your own authorized CLI; cross-CLI fallback is experimental & unit-tested |
| KMP verification & visual/anti-hack gates | [`packages/verifier-engine`](packages/verifier-engine) · [`packages/stack-packs/kmp-ohos`](packages/stack-packs/kmp-ohos) · [`examples/kmp-showcase-app`](examples/kmp-showcase-app) | Static contracts, JVM regression, platform builds, and device checks are tracked separately |
| Release gates & macOS runner | [`packages/release-guardian`](packages/release-guardian) · [`apps/macos-runner-agent`](apps/macos-runner-agent) | Requires baseline metrics, signing, and device evidence; no production auto-publish |
| Repro capture & enterprise integration | [`sdks/kmp-inspector-sdk`](sdks/kmp-inspector-sdk) · [`packages/enterprise-adapter-template`](packages/enterprise-adapter-template) · [`packages/core-types`](packages/core-types) | Integrate per project; auth, storage, and org tools require local wiring |

---

## Reproduce the Full Verification Suite

Requires **JDK 21**, **Git**, and Gradle dependency access or cache (macOS/Xcode needed for iOS simulator checks):

```sh
pnpm build
pnpm typecheck
pnpm test
npm ci --prefix tests/browser
npm run browser --prefix tests/browser
pnpm run test:ui
```

With **Android SDK 35** and `ANDROID_HOME` configured, build and test the example from `examples/kmp-showcase-app`:

```sh
./gradlew :shared:jvmTest -PenableAndroidApp=true :androidApp:assembleDebug
```
