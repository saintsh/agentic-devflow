# ClientAgentOS · Agentic DevFlow 完整框架

[← 返回仓库首页](../README.zh-CN.md) · [English](README.md) · [原版工作台](apps/web-workbench/src/App.tsx) · [配置模板](agentic.config.example.yaml) · [适配器说明](config/README.md) · [数据与权限](SECURITY.md)

> **框架工作区版本 `0.1.0-alpha.0`**（随 `v0.5.0-preview.1` 发布）· 可独立于根目录 DevFlow CLI（`0.4.1-preview.1`）运行，使用独立的 SQLite 数据库（`.agentic-os/state.sqlite`）。两套入口默认均占用 `4310` 端口，同时启动时请用 `AOS_PORT` 指定不同端口。

本目录包含完整的 AI Native 多端研发协作框架：原版中文 [Web 工作台](apps/web-workbench/src/App.tsx)、[本地控制服务](apps/control-plane)、[SQLite 持久化工作流引擎](packages/durable-engine)、[独立验证器与视觉双引擎](packages/verifier-engine)、[主流编码 CLI 驱动](packages/cli-drivers)、[MCP 服务与连接器](packages/platform-mcp-server)、[发布守卫](packages/release-guardian)、[KMP Inspector SDK](sdks/kmp-inspector-sdk) 以及可独立运行的 [KMP 示例工程](examples/kmp-showcase-app)。

---

## 本地启动

需准备 **macOS 或 Linux**、**Git**、**Node.js 24** 和 **pnpm 12.29.0**（在当前 `framework/` 目录执行）：

```sh
pnpm install --frozen-lockfile
pnpm start
```

打开 [http://127.0.0.1:4310/inbox](http://127.0.0.1:4310/inbox)，搜索 `REQ-CHECKOUT`：
1. 在「复测」中打开 **BUG-201**，核对候选编号，完成一次示例复测关闭。
2. 打开 **UI-101**，填写设计走查意见并点击「退回并自动修复」。
3. 观察新候选生成后，**BUG-201** 如何自动重新变为待确认，同时旧包的结论保留在历史记录中。
4. 重启 `pnpm workbench`，确认 SQLite 持久化记录完整保留。

### 数据库与端口选项
- **继续上次记录**：构建后直接运行 `pnpm workbench`（默认数据库位于 `.agentic-os/state.sqlite`）
- **从空库开始**：首次启动前执行 `AOS_SEED_DEMO=0 pnpm workbench`（不会删除已有数据）
- **只做临时演练**：`pnpm preview`（使用临时示例库并限制真实执行，按 Ctrl+C 退出后自动清空）
- **更换端口**：`AOS_PORT=4320 pnpm workbench`（仅监听本机，请勿对公网暴露）

---

## 运行工作流与接入自己的项目

先运行环境诊断、KMP 契约检查与本地模拟修复工作流（Kotlin 验证另需 **JDK 21**）：

```sh
pnpm aos doctor
pnpm validate:kmp
pnpm aos run bug-fix --fixture examples/kmp-showcase-app/fixtures/bug-repro-bundle.json --driver mock
pnpm aos list
```

接入自有仓库步骤：
1. 复制 [`agentic.config.example.yaml`](agentic.config.example.yaml) 为本机 `agentic.config.yaml`，填写 `project.repo_root`、`project.targets` 和独立 `storage` 路径（服务端支持 `AOS_CONFIG`，CLI 支持 `--config`）。
2. 在隔离 Git 工程完成基线检查，安装并登录所选编码 CLI（**Codex CLI**、**Claude Code**、**Gemini CLI**、**Cursor Agent** 或 **Antigravity**），并用 `AOS_APPROVED_MODULES` 登记允许修改的相对模块路径。
3. 在工作台设置中切换真实驱动并开启 JVM 验证。模型会读取工程上下文、修改文件并产生费用，每次提交前请人工审查差异与测试结果。

> **当前 KMP 模块适配说明**：`v0.5.0-preview.1` 中，完整框架的 KMP 计划与执行目前默认指向 `:shared:jvmTest`；对自定义模块名（如 `:core`）的动态选择将在下一预览版补齐。

---

## 核心模块导览

| 想做的事 | 从这里开始 | 使用边界 |
| :--- | :--- | :--- |
| 多角色需求到复测协作 | [`apps/web-workbench`](apps/web-workbench) · [`apps/control-plane`](apps/control-plane) | 默认协作示例使用模拟驱动，数据库和任务调度实际运行 |
| 持久化工作流与工程记忆 | [`packages/durable-engine`](packages/durable-engine) · [`packages/context-memory`](packages/context-memory) | 本地 SQLite，角色切换仅用于视角筛选，不校验身份 |
| 接入编码 CLI 与 MCP | [`packages/cli-drivers`](packages/cli-drivers) · [`packages/platform-mcp-server`](packages/platform-mcp-server) · [`packages/mcp-connectors`](packages/mcp-connectors) | 按需安装授权；跨工具 Fallback 目前为实验机制，实测案例基于 Codex |
| KMP 检查与视觉/防作弊验证 | [`packages/verifier-engine`](packages/verifier-engine) · [`packages/stack-packs/kmp-ohos`](packages/stack-packs/kmp-ohos) · [`examples/kmp-showcase-app`](examples/kmp-showcase-app) | 静态约定、JVM 回归、平台构建和真机验证分别计数 |
| 发布守卫与 macOS 执行器 | [`packages/release-guardian`](packages/release-guardian) · [`apps/macos-runner-agent`](apps/macos-runner-agent) | 需要已登记的基线、签名和设备证据，灰度示例不执行生产发布 |
| 采集复现现场与企业接入 | [`sdks/kmp-inspector-sdk`](sdks/kmp-inspector-sdk) · [`packages/enterprise-adapter-template`](packages/enterprise-adapter-template) · [`packages/core-types`](packages/core-types) | 需按项目接入，身份、存储和业务数据自行配置 |

原生工程、工程知识、企业协作、模型路由和质量复盘入口按本机配置显示，未导入数据的空白入口不代表已完成接入。React Native 参考实现说明详见 [config/README.md](config/README.md)。

---

## 复现完整验证套件

单元测试与端到端验证需要 **JDK 21**、**Git** 及可用 Gradle 依赖缓存（iOS 模拟器检查依赖完整 Xcode）：

```sh
pnpm build
pnpm typecheck
pnpm test
npm ci --prefix tests/browser
npm run browser --prefix tests/browser
pnpm run test:ui
```

安装 **Android SDK 35** 并配置 `ANDROID_HOME` 后，可在 `examples/kmp-showcase-app` 执行共享层测试并构建调试包：

```sh
./gradlew :shared:jvmTest -PenableAndroidApp=true :androidApp:assembleDebug
```
