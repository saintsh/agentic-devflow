# ClientAgentOS · Agentic DevFlow 移动端研发框架

[English](README.md) · [原版工作台](apps/web-workbench/src/App.tsx) · [配置模板](agentic.config.example.yaml) · [数据和权限](SECURITY.md) · [适配器](config/README.md)

在一条需求里跟进开发、设计走查和 QA 复测。换包会重新核对当前候选版本，旧包的结论保留在历史记录。服务端使用 SQLite、持久化任务队列和独立验证器。示例使用合成数据，默认采用模拟执行。

## 第一次启动

在 macOS 或 Linux 上准备 Git、Node.js 24 和 pnpm 12.29.0。以下命令从包含本文件的 `framework/` 目录执行。首次安装需要 npm 依赖源或缓存。包管理器版本可用 `pnpm --version` 核对。

```sh
pnpm install --frozen-lockfile
pnpm start
```

打开终端打印的 [收件箱](http://127.0.0.1:4310/inbox)。已构建过可直接执行 `pnpm workbench`。端口占用时使用 `AOS_PORT=4320 pnpm workbench`，停止服务按 Ctrl+C。根目录的 DevFlow CLI 预览也使用 4310，两个服务请分配不同端口。

1. 搜索 `REQ-CHECKOUT`。在「复测」里打开 BUG-201，核对候选编号，完成一次示例复测。
2. 打开 UI-101，填写设计走查意见并退回。观察新候选生成后，旧包的 QA 结论如何重新变为待确认。
3. 重启 `pnpm workbench`，再打开同一需求，查看当前版本、待办和历史。模拟通过不会授权真实发布。

**想从空库开始**　首次启动前设置 `AOS_SEED_DEMO=0`。默认数据库位于 `.agentic-os/state.sqlite`。关闭示例播种不会删除已有数据。请为不同项目分别配置数据库和产物目录。

**只做临时演练**　完成构建后执行 `pnpm preview`。它使用临时库及示例配置，限制真实执行。按 Ctrl+C 退出后清空临时库。工作台服务仅监听本机。请勿对公网开放端口。

## 接入自己的项目

复制 `agentic.config.example.yaml` 为本机的 `agentic.config.yaml`，填写 `project.repo_root`、`project.targets` 和 `storage`。路径相对服务启动目录解析。也可用 `AOS_CONFIG` 为工作台指定配置路径。框架 CLI 使用 `--config`。仓库不提供业务项目、签名密钥、设备和团队账号。

```sh
pnpm aos doctor
pnpm validate:kmp
pnpm aos run bug-fix --fixture examples/kmp-showcase-app/fixtures/bug-repro-bundle.json --driver mock
pnpm aos list
```

`simulated: true` 表明该次修复使用测试替身。要启用真实执行，请先在隔离的 Git 工程完成基线检查，配置并授权所选 CLI，用 `AOS_APPROVED_MODULES` 登记允许修改的相对模块路径，然后在工作台设置中选择驱动并启用 JVM 验证。模型可能读取工程上下文、修改文件并产生费用。每次提交前请审查差异与测试结果。

| 想做的事 | 从这里开始 | 使用边界 |
| --- | --- | --- |
| 需求到复测 | [工作台](apps/web-workbench) · [服务端](apps/control-plane) | 默认协作示例使用模拟驱动，数据库和任务调度实际运行 |
| 调度、恢复与上下文复用 | [工作流引擎](packages/durable-engine) · [记忆](packages/context-memory) | 本地 SQLite，角色视角不校验身份 |
| 接入编码工具 | [CLI 驱动](packages/cli-drivers) · [MCP](packages/platform-mcp-server) · [连接器](packages/mcp-connectors) | 按需安装授权，离线基准不代表模型实测 |
| 检查 KMP 项目 | [三端约定](packages/stack-packs/kmp-ohos) · [示例](examples/kmp-showcase-app) | 静态约定、JVM 回归、平台构建和真机验证分别计数 |
| 平台验证与发布准入 | [验证器](packages/verifier-engine) · [发布守卫](packages/release-guardian) · [执行器](apps/macos-runner-agent) | 需要已登记的基线、签名和设备证据，灰度示例不执行生产发布 |
| 采集复现信息与接入团队 | [Inspector 源码](sdks/kmp-inspector-sdk) · [企业适配器模板](packages/enterprise-adapter-template) · [数据结构](packages/core-types) | 需按项目接入，身份、存储和业务数据自行配置 |

原生工程、工程知识、企业协作、模型路由和质量复盘入口按本机配置显示。没有导入旧项目数据，空白入口不代表已完成接入。React Native 参考实现限定工程结构，详见[配置说明](config/README.md)。

## 验证

单元测试与端到端验证需要 JDK 21、Git 和可用的 Gradle 依赖源或缓存。请先完成 `pnpm build`。测试会在临时 Git 工程中执行真实的 Kotlin 失败复现、补丁和回归，补丁由测试替身提供。部分平台检查依赖完整 Xcode。

```sh
pnpm typecheck
pnpm test
npm ci --prefix tests/browser
npm run browser --prefix tests/browser
pnpm run test:ui
```

安装 Android SDK 35 并设置 `ANDROID_HOME` 后，可在 `examples/kmp-showcase-app` 执行以下命令。它只执行共享模块测试并生成调试包。

```sh
./gradlew :shared:jvmTest -PenableAndroidApp=true :androidApp:assembleDebug
```

已有 DevFlow CLI 用户可在相同示例目录运行 `amw init --auto --dry-run` 查看 JVM 计划，或用 `amw init --auto --target :androidApp --dry-run` 查看 Android 调试命令。两个入口独立存储记录，根目录 `.amw` 的结果不会自动变成工作台签收。
