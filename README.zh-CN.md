<div align="center">

# Agentic DevFlow

**从“AI 辅助写代码”走向“AI Native App 交付”——让产品、设计、研发和 QA 共同驱动 AI 贯穿多端研发全生命周期的开源工作台。**

[![CI](https://github.com/saintsh/agentic-devflow/actions/workflows/ci.yml/badge.svg)](https://github.com/saintsh/agentic-devflow/actions/workflows/ci.yml)
[![Release](https://img.shields.io/badge/release-v0.5.0--preview.1-6366f1)](https://github.com/saintsh/agentic-devflow/releases/tag/v0.5.0-preview.1)
[![License](https://img.shields.io/badge/license-Apache--2.0-blue)](LICENSE)
[![Node](https://img.shields.io/badge/Node.js-22%2B%20%7C%2024-339933)](docs/preview.md#中文说明)

[English](README.md) · [解决什么深层痛点](#为什么需要-agentic-devflow) · [AI Native 提效全景](#一条需求里ai-native-提效真正发生在哪里) · [核心场景](#核心-ai-native-工作流) · [快速开始](#选择入口与快速开始) · [能力成熟度](#能力成熟度与边界) · [完整框架 (`framework/`)](framework/README.zh-CN.md)

</div>

![ClientAgentOS 多角色中文 Web 工作台收件箱，展示角色视角切换、Agent 并发状态与需求待办](docs/workspace.png)

> *原版中文 Web 工作台（`ClientAgentOS`，本地演示数据）：支持全员 / 产品 PM / UI 设计 / QA 测试 / 研发 L2 视角切换、并发 Agent 槽位状态与单需求全流程待办。*

---

## 为什么需要 Agentic DevFlow？

即便团队里每个研发都用上了 Codex 或 Claude Code，**App 的整体交付速度往往并没有成倍提升**。因为写代码只占移动研发周期的一小段；当 AI 把敲代码变便宜之后，真正卡住团队的，是下面 **5 个更深层的结构性痛点**：

| 移动端研发的深层痛点 | 为什么单点 AI 编码工具解决不了 | Agentic DevFlow 的 AI Native 解法 |
| :--- | :--- | :--- |
| **1. 研发成了团队新的“人肉 AI 传话筒”** | 只有研发在终端里驱动 AI。产品补边界、设计调圆角/字体/间距、QA 提常规 Bug，全都要找研发转述给 AI 再打包，研发依然深陷低风险琐事 | **多角色直驱 AI（低风险零研发介入 Zero-Dev-Touch）：** 产品、设计、QA 直接从需求、走查打点和缺陷单触发 AI 闭环，让研发聚焦架构与 P0 复杂问题 |
| **2. 一次性聊天框接不住长周期异步工程** | 一个 App 需求跨越几分钟（编译/测试）、几小时（走查/测试）到几天（灰度发布）。聊天窗关掉就断上下文，无法异步排队与跨角色接力 | **持久化工作流引擎 + 异步多 Agent 协作台（SQLite）：** 把需求澄清、编码、走查、测试、发布串在同一条可断点恢复的状态机里，支持多 Agent 并发推进 |
| **3. 个人“手搓 Prompt”无法沉淀为团队级可复用交付** | 单个 AI 虽然能看图、改单个点，但需求标准、设计规范、多端字号/主题环境、运行现场与历史经验全散落在个人聊天记录里——每次协作都要从零解释，个人技巧无法变成团队产能 | **结构化交付上下文 + 工程知识沉淀：** 把 PRD/Figma 验收契约、Design Token 规范、Inspector 运行现场与已确认的历史经验统一结构化，让个人临时对话升级为全团队可并行、可复用的 AI 交付流水线 |
| **4. Android / iOS / HarmonyOS 多端割裂与重复劳动** | 多端各自开发与验收，极易出现业务逻辑口径不一、样式各跑各的、一端修了另一端遗漏 | **一份验收契约 + KMP 共享层 + 三端统一工作台：** 用共享业务层（`commonMain`）与平台契约收敛多端研发，在统一工作台按平台矩阵走查与分端验收 |
| **5. AI 产码暴增后的“不敢放权”两难** | AI 改代码越快，人工 Review 越容易疲劳；但盲目放权自动合并，又担心改坏支付/鉴权或引发包体积、冷启动、掉帧与隐私合规事故 | **执行与验收解耦 + L1–L5 风险分级自治：** AI 永远不能自己判定通过；低风险 UI/常规 Bug 在确定性护栏内自动流转，高危路径自动升级研发 L2，发版前用硬指标闸门兜底 |

---

## 一条需求里，AI Native 提效真正发生在哪里？

当团队用上 AI 写代码后，如果需求澄清、UI 样式微调、常规缺陷和 P0 故障依然**全部串行压在客户端研发身上**，研发仍然是全流程的瓶颈。

以本地工作台开箱自带的一条三端真实形态需求 **`REQ-CHECKOUT`（三端结算页优惠券叠加与防重提交）** 为例，对比两种协作模式：

| 同一需求下的 4 类工作 | 研发个人用 AI 编码（现状） | Agentic DevFlow（按风险并发分流） | 带来的 AI Native 提效 |
| :--- | :--- | :--- | :--- |
| **需求边界与验收定义** | 研发通读 PRD/Figma，反复找产品确认边界后再手写提示词 | AI 自动拆解结构化待澄清项，产品确认即锁定可执行验收契约 | **需求即契约**，大幅减少研发翻译与返工 |
| **设计走查微调（`UI-101`）** | 设计师群里发截图 → 研发排队改圆角/大字体溢出 → 重新打包 | 设计师在走查页打点直驱 AI 修改 + 规范/差分校验 → 出新预览 | **低风险 Zero-Dev-Touch**，样式微调不再打扰研发 |
| **常规可复现缺陷（`BUG-201`）** | QA 贴步骤 → 研发复现、喂给 AI、自测再提测 | 携带运行现场直驱 AI 复现修复与回归 → 直接流转回 QA 复测 | **常规 Bug 自闭环**，显著压缩跨角色等待 |
| **高危核心故障（`BUG-202` P0）** | 与几十条琐事混在一起，研发精力被持续打断 | 命中风控闸门（支付鉴权超时），自动附完整诊断**升级研发 L2 接管** | **人做高价值决策**，研发专注架构与 P0 攻坚 |

> 运行 `cd framework && pnpm start`，3 分钟内即可在本机亲手操作这条 `REQ-CHECKOUT`（含 `UI-101`、`BUG-201`、`BUG-202`）。

---

## 核心 AI Native 工作流

### 1. 设计师在截图上点一下，AI 直接改界面并出预览（Zero-Dev-Touch）
> **设计师标注：**“卡片圆角改成 `12dp`，标题超过两行需要省略号截断。”

`走查图打点（绑定平台 / 主题 / 字号）` → `AI 修改 UI 代码` → `Design Token 与溢出截断校验` → `像素差异热力图` → `生成新候选预览`

设计标注本身就成为研发任务入口，不再靠群里甩截图找研发排队微调。对应实现：[`runUIWalkthroughFixWorkflow`](framework/packages/durable-engine/src/workflows.ts) 与 [`runDualEngineVisualCritique`](framework/packages/verifier-engine/src/visual-critic.ts)。

![视觉走查页面，支持卷帘对比、平台主题字号切换、图上打点与一键退回自动修复](docs/walkthrough.png)

> *视觉走查视图（演示数据）：支持卷帘/热力图对比、平台/主题/大字体矩阵、图上标注定位与一键「退回并自动修复」。*

### 2. QA 提 Bug → AI 自动复现修复，高危问题自动升级研发 L2
> **QA 反馈：**“切换优惠券后，上一次的网络错误提示没有消失。”

`QA 提单 + Inspector 现场包` → `先写失败复现测试（🔴）` → `AI 根因修复（🟢）` → `独立护栏审校` → `交回 QA 复测 或 升级研发 L2`

常规可复现缺陷在 QA 与 AI 之间直接闭环（接入 [`kmp-inspector-sdk`](framework/sdks/kmp-inspector-sdk) 可自动携带机型、字号、操作轨迹、状态快照与脱敏 HAR）；遇到高危或受阻问题则附完整诊断材料自动升级研发接管。对应实现：[`runBug2VerifiedPRWorkflow`](framework/packages/durable-engine/src/workflows.ts)。

![缺陷与测试页面，展示待 QA 复测缺陷以及自动升级研发 L2 的 P0 缺陷](docs/qa.png)

> *缺陷与测试视图（演示数据）：`BUG-201` 直接流转回 QA 复测，高危 `BUG-202`（P0 支付鉴权超时）自动升级研发 L2 接管。*

### 3. 产品说一句话 → 验收契约 → 多端交付
> **产品输入：**“结算页增加优惠券功能，抵扣金额不能超过商品总价，提交过程中禁止重复点击。”

`PRD + Figma 输入` → `结构化待澄清项` → `可执行验收契约` → `隔离 KMP 编码` → `产出候选包交付走查与复测`

产品经理围绕清晰的业务边界与可验候选版本推进需求，而不是跨工具追进度。对应实现：[`runSpec2KmpFeatureWorkflow`](framework/packages/durable-engine/src/workflows.ts)。

### 4. 让团队“敢把交付交给 AI”的底层工程底座
- **Bring Your Own Coding CLI（[`cli-drivers`](framework/packages/cli-drivers)）**：内置 **Codex CLI**、**Claude Code**、**Gemini CLI**、**Cursor Agent** 与 **Antigravity (`agy`)** 五种无头驱动，不绑定厂商、直接复用本机订阅登录态（支持 `single-cli`、按阶段 `triad` 以及实验性可用性 `fallback_chain`）。
- **L1–L5 风险分级自治与发布闸门（[`autonomy.ts`](framework/packages/durable-engine/src/autonomy.ts) · [`release-guardian`](framework/packages/release-guardian)）**：按任务风险、证据完整度和连续失败记录动态收紧闸门；发版前校验包体积、冷启动 P90、掉帧、敏感权限与 SDK 白名单，生产发布授权强制保留人工审批。
- **确定性交付护栏（[`verifier-engine`](framework/packages/verifier-engine) · [`context-memory`](framework/packages/context-memory)）**：所有 AI 修改均在隔离 Git Worktree 执行；内置防偷懒与越界审校（[`anti-hack.ts`](framework/packages/verifier-engine/src/anti-hack.ts)）、换包自动重开复测与 SHA-256 指纹核验，并可将已确认缺陷沉淀为工程回归记忆。

---

## 选择入口与快速开始

本仓库提供**两套可独立运行的入口**，数据分开保存。两者默认均监听 `4310` 端口，请错开启动或指定其他端口。

| 入口 | 目录与版本 | 数据目录 | 适用场景 | 环境要求 |
| :--- | :--- | :--- | :--- | :--- |
| **入口 A：完整 AI Native 工作台** *（推荐体验全景）* | [`framework/`](framework/README.zh-CN.md)（`0.1.0-alpha.0`） | `.agentic-os/state.sqlite` | 原版多角色中文工作台、SQLite 持久化队列、三大 AI 工作流、多 CLI 驱动、MCP 服务与 KMP 示例 | macOS / Linux、Git、**Node.js 24**、**pnpm 12.29.0** *（Kotlin 测试另需 JDK 21）* |
| **入口 B：轻量级独立 CLI** *（零服务端接入已有项目）* | 仓库根目录（`0.4.1-preview.1`） | `.amw/runs/` | 按 YAML 跑本地检查、`amw init --auto` 接入 Node/Android/KMP、`--repair`/`--fix-file`、核包指纹与离线验收页 | macOS / Linux、Git、**Node.js 22+** |

### 入口 A：启动完整 ClientAgentOS 工作台（`framework/`）

无需模型账号或 Android SDK，3 分钟体验多角色持久化协作闭环：

```sh
cd framework
pnpm install --frozen-lockfile
pnpm start
```

打开 [http://127.0.0.1:4310/inbox](http://127.0.0.1:4310/inbox)，搜索 `REQ-CHECKOUT`：
1. 查看同一需求下的三条分流路径：**BUG-201**（QA 复测）、**UI-101**（设计走查）、**BUG-202**（P0 自动升级研发 L2）。
2. 先在 **BUG-201** 完成示例复测关闭，再到 **UI-101** 点击「退回并自动修复」提交设计走查意见。
3. 观察新候选生成后，**BUG-201** 如何自动重新进入待复测、旧结论保留在历史中；重启 `pnpm workbench` 验证 SQLite 持久化（`AOS_SEED_DEMO=0` 从空库开始；`pnpm preview` 使用临时库；`AOS_PORT=4320` 换端口）。

在本地运行真实的 Kotlin / Gradle 隔离工作树工作流（需 JDK 21）：

```sh
pnpm validate:kmp
pnpm aos run bug-fix --fixture examples/kmp-showcase-app/fixtures/bug-repro-bundle.json --driver mock
pnpm aos list
```

> 接入自有仓库、配置真实 CLI 驱动与白名单模块（`AOS_APPROVED_MODULES`）详见 **[framework/README.zh-CN.md](framework/README.zh-CN.md)**。

### 入口 B：用独立 DevFlow CLI 接入已有项目（仓库根目录）

在仓库根目录快速体验轻量内存演练与临时 Git 换包复验：

```sh
npm ci
npm start                  # 内存演练收件箱（按 Ctrl+C 停止）
npm start -- --retest-demo # 在临时 Git 工程真实执行检查并演示 #101 -> #102 换包
```

接入你自己的 Node.js、Android 或 KMP 仓库（`amw init --auto` 只读本地配置，不执行项目脚本）：

```sh
npm link                   # 也可用 `node /绝对路径/dist/cli.js` 替代 `amw`
cd /path/to/your-project
amw init --auto --dry-run
amw init --auto
amw plan
amw run
```

在收到 QA / 设计退回后，按实测失败触发受控的 Codex 自动修复与全量复跑：

```sh
amw plan --report first/report.json --feedback qa.json --feedback design.json
amw run -f retest.yaml --repair --fix-file src/target.ts
```

<details>
<summary><strong>更多 CLI 用法：离线核包页、内置演练命令、Android 模拟器预检与旧仓库兼容</strong></summary>

#### 其他内置演练命令（仓库根目录执行 `npm ci` 后）
| 想验证什么 | 运行命令 | 预期结果 |
| :--- | :--- | :--- |
| Web 路由与 API 检查 | `npm run demo` | 本地验证网页/App 深链与 API 200/404 |
| 在报告阅读器中查看结果 | `npm run workbench -- --latest-demo` | 查看每步退出码与耗时 |
| 复现一次失败 | `npm run demo:failure` | 空购物车检查按预期返回退出码 1 |
| 观察自动复验（不调模型） | `npm run demo:repair` | 测试替身修改临时副本并从头复跑全部检查 |
| 查看已录制的修复演示 | `npm run workbench` | 从首次失败跳转到第二轮复验（[预览](docs/workbench.zh-CN.png)） |
| 生成离线换包报告 | `npm run demo:retest` | 生成独立离线报告阅读器（[预览](docs/retest.zh-CN.png)） |

#### 离线构建验收（QA 与设计无需安装 Node.js）
```sh
node dist/cli.js run -f examples/quickstart/amw.yaml \
  --ticket LINKS-42 --platform web --build 101 --artifact links.mjs
npm run workbench:offline   # 生成 dist/AMW-Workbench.html，与选定报告私下交付即可核包并导出意见
```
详见 [构建验收与反馈交换指南](docs/build-review.md#中文操作指南) 与 [换包复验指南](docs/retest.md#中文操作指南)。

#### Android 模拟器预检
需准备已解锁、英文、手势导航的专用 API 36 模拟器（[环境说明](examples/android/README.md#中文说明)）：
```sh
ANDROID_SERIAL=emulator-5554 npm run preflight:android -- \
  --ticket TAP-43 --platform android --build 203 \
  --artifact app/build/outputs/apk/debug/app-debug.apk
```
详见 [Android 预检说明](docs/preflight.md#中文说明) 与 [团队试点工时对照指南](docs/team-pilot.md#中文操作指南)。

#### 已有 `amw` 仓库兼容
原有 `amw` 命令、`amw.yaml`、环境变量和历史报告继续兼容。如需更新已有 HTTPS `origin`：
```sh
git remote set-url origin https://github.com/saintsh/agentic-devflow.git
```

</details>

---

## 架构与代码导览

```mermaid
flowchart LR
  Roles["产品 · 设计 · QA · 研发"] --> WB["多角色 Web 工作台 &amp; 独立 CLI"]
  WB --> CP["控制面 &amp; 持久化工作流引擎 (SQLite)"]
  CP --> Drivers["CLI 驱动层 (Codex · Claude · Gemini · Cursor · Agy)"]
  Drivers --> Sandbox["隔离 Git Worktree 沙箱"]
  Sandbox --> Verify["独立验证器 (测试 · 视觉双引擎 · 设备门禁 · Anti-Hack)"]
  Verify -->|"验证失败：反馈结构化诊断"| Drivers
  Verify -->|"验证通过：评估 L1-L5 自治"| Candidate["候选版本 &amp; 发布守卫"]
  Candidate -->|"复测、L2 升级或人工发布审批"| Roles
```

| 路径 | 职责 |
| :--- | :--- |
| `framework/apps/web-workbench` | 原版多角色中文 Web 工作台（`ClientAgentOS`） |
| `framework/apps/control-plane` | 本地 HTTP/SSE 控制面、需求受理、Inspector 接入与异步任务调度 |
| `framework/packages/durable-engine` | SQLite 持久化三大工作流（`Spec2KmpFeature`、`UIWalkthroughFix`、`Bug2VerifiedPR`）与 L1–L5 自治策略 |
| `framework/packages/verifier-engine` | Git 隔离沙箱、视觉双引擎、Anti-Reward-Hacking 审校、KMP/Gradle 验证器 |
| `framework/packages/cli-drivers` | Codex、Claude Code、Gemini CLI、Cursor Agent、Antigravity 与 Mock 驱动封装 |
| `framework/packages/context-memory` | 工程知识记忆库、模型调度记录与已确认缺陷检索 |
| `framework/packages/release-guardian` | 发布指标闸门（包体积、冷启动 P90、掉帧、敏感权限、SDK 白名单）与灰度策略 |
| `framework/packages/platform-mcp-server` & `mcp-connectors` | 作用域隔离的 MCP 服务与 Figma/GitHub 连接器 |
| `framework/sdks/kmp-inspector-sdk` | KMP 复现现场采集 SDK（设备/字号/操作序列/HAR/UI 节点定位/崩溃栈） |
| `framework/examples/kmp-showcase-app` | 可独立运行的 KMP + Android 示例工程 |
| `src/` & `workbench/` | 独立 DevFlow CLI（`amw`）、YAML 执行器、Node/Android/KMP 自动探测与离线报告 |

---

## 能力成熟度与边界

| 能力 | 当前状态 | 客观评估 |
| :--- | :---: | :--- |
| 持久化多角色工作台与候选版本流转 | 🟢 已验证 | SQLite 持久化、角色待办、L2 升级与换包自动重开复测已端到端验证（CI 通过 526 项框架测试 + 9 组工作台交互） |
| 隔离工作树验证与防作弊护栏 | 🟢 已验证 | 已在隔离 Git 工作树跑通真实 Kotlin/Gradle 先红后绿验证与 Diff 审校 |
| 视觉像素差分、Design Token 与文本截断校验 | 🟢 已验证 | 确定性对比算法与规则已在测试套件中验证 |
| 产品 / 设计 / QA 在真实业务上直驱 AI 交付 | 🟡 预览版 | 完整工作流已开源，默认演练使用合成数据与模拟修改，接入业务仓库需本地配置 |
| 多 CLI 驱动适配与实验性 Fallback | 🟡 预览版 | 5 种 CLI 封装与切换单测已实现；真实案例基于 Codex，跨工具切换收益尚未实测 |
| 工程知识记忆、L1–L5 自治与发布闸门 | 🟡 预览版 | 策略引擎已实现；企业认证、签名发布、设备集群与线上监控需自行对接 |
| 完整框架零配置适配自定义 KMP 模块名 | ⚪ 下一阶段 | 根目录 CLI 已能识别改名模块（如 `:core`），`framework/` 目前默认指向 `:shared:jvmTest` |
| 真人团队端到端净省时实测 | ⚪ 待验证 | 已开源配对计时工具（[`docs/team-pilot.md`](docs/team-pilot.md#中文操作指南)），真人试用数据待补齐 |

### 安全与使用边界
- **默认演练 vs 真实执行**：开箱体验使用合成数据与模拟驱动，不消耗模型额度、也不执行真实发版。接入业务仓库启用真实模型前，请先配置 `agentic.config.yaml`、授权所选 CLI、登记允许修改的模块白名单（`AOS_APPROVED_MODULES` 或 `--fix-file`），并在提交前人工审查代码差异。
- **权限与隐私**：工作流命令继承当前用户权限与环境变量；请勿将凭据、签名密钥或生产发布命令放入自动修复步骤。`.amw/runs/` 与 `.agentic-os/` 可能包含敏感日志与截图，详见 [SECURITY.md](SECURITY.md#workbench-boundaries) 与 [framework/SECURITY.md](framework/SECURITY.md)。
- **两套数据独立**：根目录 CLI 产出的 `.amw/` 记录不会自动升级为工作台 `.agentic-os/state.sqlite` 的签收结论。

---

<div align="center">

[参与贡献](CONTRIBUTING.md) · [路线图](ROADMAP.md) · [预览版说明](docs/preview.md#中文说明) · [安全与数据边界](SECURITY.md) · [已有项目接入指南](docs/onboarding.md#中文操作指南)

</div>
