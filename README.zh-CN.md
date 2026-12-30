# Agentic DevFlow

[![CI](https://github.com/saintsh/agentic-devflow/actions/workflows/ci.yml/badge.svg)](https://github.com/saintsh/agentic-devflow/actions/workflows/ci.yml)
[English](README.md) · [快速开始](#快速开始) · [接入自己的项目](#接入自己的项目) · [预览版说明](docs/preview.md#中文说明) · [Apache-2.0](LICENSE)

> **[ClientAgentOS 完整框架入口](framework/README.zh-CN.md)**　需要原版工作台、持久化任务和 SQLite 记录时，进入 `framework/` 启动。下面的根目录命令仍用于 DevFlow CLI 和报告演练。两套工作区的数据独立保存。

**修复后，让 QA 看清失败用例有没有重跑，手里的包是不是测过的那一版。**

Agentic DevFlow 按 YAML 在本地运行检查。检查失败时，可以让 Codex 尝试修复一次，再从头复跑整套检查。先在 Web 工作台体验一次退回和换包，再用 CLI 接入已有项目。

**v0.4.1-preview.1** · macOS 和 Linux 源码预览版 · 需要 Node.js 22 及以上和 Git · [版本变化](docs/preview.md#中文说明)

## 快速开始

在仓库根目录或源码包解压后的目录执行。两种演示都无需模型账号或 Android 开发环境。

```sh
npm ci
npm start
```

打开[收件箱](http://127.0.0.1:4310/inbox)或终端打印的地址。首次启动会安装 Web 依赖。工作台沿用 **ClientAgentOS** 名称和中文界面。

1. 打开 **BUG-201**，点击「复测通过并关闭」，再点「确认关闭」。
2. 回收件箱打开 **UI-101**，点击「退回并自动修复」，填写并提交走查意见。
3. 回到收件箱。模拟换包后，**BUG-201** 重新进入 QA 待复测，旧包的结论不会沿用。

![Web 工作台收件箱，左侧可切换工作视角，右侧列出 QA 复测与设计复验待办](docs/workspace.png)

默认演练使用合成数据，服务端状态保存在内存中。这里的自动修复和发布都是模拟操作，不调用模型、设备或发布服务。按 Ctrl+C 停止。要看真实检查结果，依次执行 `npm run demo` 和 `npm start -- --latest-demo`，在任务中心只读查看。[运行模式与限制](docs/workspace.md#中文操作指南)

### 在任务中心查看换包复验

按 Ctrl+C 停止收件箱演练，执行下面的命令，打开终端打印的地址。端口占用时在命令末尾加 `--port 0`。

```sh
npm start -- --retest-demo
```

[示例](examples/retest/demo.mjs)在临时 Git 工程里真实执行检查，使用模拟 QA 反馈和预设修复。任务中心展示 **#101 换成 #102** 的四条只读记录。

1. 两条「原清单」记录显示语法检查和有商品时的结算测试已重跑。
2. 搜索「本轮新增」，只会看到 **Empty cart regression**。这项回归测试覆盖了 QA 退回的空购物车问题。
3. 清空搜索，最后一项核对交付文件。换包后 QA 与设计仍需重新确认。

如需离线演练，运行 `npm run demo:retest` 也可生成[独立报告阅读器](docs/retest.zh-CN.png)。

### 收到 QA 或设计反馈，直接复验

[接入 CLI](docs/onboarding.md#中文操作指南) 后，在含 `amw.yaml` 的项目目录执行 `amw plan --report first/report.json --feedback qa.json --feedback design.json`。只收到一份退回意见时，保留对应的一个 `--feedback` 即可。核对私密意见、原清单和新增项后，[执行换包复验](docs/retest.md#中文操作指南)。如果团队把追加检查写在 `retest.yaml`，预览和执行都加上 `-f retest.yaml`。

如果工作流最后一步有 `gate`，可以在干净的 Git 工作区给 `run` 加上 [`--repair`](docs/retest.md#按实测结果修复)。确认应用问题后，Codex 尝试修复一次，再从头复跑。加上 [`--fix-file`](docs/retest.md#审查改动文件) 后，如果模型改动了指定范围以外的文件，复跑前就会停止。[Android 示例](docs/preflight.md#中文说明)同时检查按钮遮挡和计数文字大小，防止用缩小文字来挤出空间。

### 继续体验其他工作流

执行过 `npm ci` 后，可按需要选择以下命令。

| 想验证什么 | 运行命令 | 预期结果 |
| --- | --- | --- |
| [Web 路由和 API](examples/quickstart) | `npm run demo` | 网页链接和 App 深链指向同一商品，API 返回商品信息或 HTTP 404。两项测试均在本地执行。 |
| 在报告阅读器中查看结果 | `npm run workbench -- --latest-demo` | 打开打印的本机地址，查看耗时和退出码。按 Ctrl+C 停止服务。 |
| 复现一次失败 | `npm run demo:failure` | 空购物车检查按预期失败，CLI 返回退出码 1。 |
| 观察自动复验 | `npm run demo:repair` | 测试替身修改临时副本，CLI 重新执行全部检查，不调用模型。 |
| 查看[已录制的修复演示](docs/workbench.zh-CN.png) | `npm run workbench` | 选择首次失败的检查，点击「复验」，跳转到同一条检查的第二轮结果。 |

## 日常使用 Codex，哪些环节还可以提效

| 团队常问的问题 | DevFlow 提供的帮助 |
| --- | --- |
| Bug 修了，原失败用例跑过了吗？ | 关联首次失败与下一轮复验。必须重新执行检查并通过，才能显示复验通过。 |
| 每次提测都要手工整理清单吗？ | 导出包含步骤编号、状态、耗时和退出码的 Markdown 交接清单，省去抄写日志。默认省略名称、路径、原始日志和截图。 |
| QA 和设计拿到的是同一个版本吗？ | [构建验收](docs/build-review.md#中文操作指南)记录 Git 状态、需求号、平台、构建号和文件指纹。验收人可以在本地核对文件。 |
| 退回后还需要重抄问题吗？ | [复验任务](docs/retest.md#中文操作指南)提取退回原因和原检查范围，检查漏项，阻止只改编号、文件未变的换包。 |
| 实际省了多少时间？ | [团队试用](docs/team-pilot.md#中文操作指南)对比两轮交接和同类基线的实际人分钟，单列等待和一次性接入成本。 |

### 不装 Android SDK 也能试一次构建验收

在已有提交的 Git 仓库中，使用示例源文件练习核对。

```sh
node dist/cli.js run -f examples/quickstart/amw.yaml \
  --ticket LINKS-42 --platform web --build 101 --artifact links.mjs
npm run workbench -- --latest-demo
```

进入「构建验收 → 核对安装包」，选择 `examples/quickstart/links.mjs`。开始本机验收，记录一次退回，再选择「导出复验任务」。换包后两方重新验收。文件指纹仅能比对内容，人员身份、设备覆盖和发布审批仍需独立核实。

**QA 和设计无需安装 Node.js。** 研发用 `npm run workbench:offline` 生成 `dist/AMW-Workbench.html`，将页面和经过检查的报告私下交付。离线页仅在当前标签页保留意见，关闭前请导出。[构建验收与反馈交换指南](docs/build-review.md#中文操作指南)

### 提测前跑一轮 Android 检查

按钮能正常点击，也可能与底部导航栏重叠。[Android 工作流](docs/preflight.md#中文说明)会检查中心点击、下沿点击、旋转保留计数、标题和按钮的系统栏间距，以及计数文字的可见大小，再对照设备上实际安装的 APK 核对待交付文件。

先按 [Android 环境说明](examples/android/README.md#中文说明)准备已解锁、英文、手势导航的专用 API 36 模拟器，替换下面的序列号。示例会覆盖调试应用，临时调整屏幕和字体。

```sh
ANDROID_SERIAL=emulator-5554 npm run preflight:android -- \
  --ticket TAP-43 --platform android --build 203 \
  --artifact app/build/outputs/apk/debug/app-debug.apk
```

## 接入自己的项目

在 DevFlow 源码目录执行 `npm ci`。可用 `node /绝对路径/devflow/dist/cli.js` 替换下方的 `amw`，或在源码目录执行 `npm link` 启用 `amw` 命令。进入自己的项目后，已有 `amw.yaml` 就直接运行 `amw plan`。新接入的项目先预览自动识别的检查项。识别时只读本地配置，不运行脚本，也不安装依赖。

```sh
amw --version
amw init --auto --dry-run
amw init --auto
amw plan
```

确认 YAML、脚本和依赖都可信，再在已装好项目依赖的环境执行。

```sh
amw run
```

[自动接入](docs/onboarding.md#中文操作指南)识别 Node.js 脚本、Android 应用模块和 Kotlin Multiplatform 默认 JVM 测试任务。多目标工程按提示选择。[带开关的 Android 模块](docs/onboarding.md#带开关的-android-模块)需要显式指定 `--target`。已有文件不会被覆盖。

仍可手动选择模板。`amw init --template node` 生成 `npm test`，`amw init` 仍生成 Android 模板。也可以自己编写 `amw.yaml`。

```yaml
name: Check and build
steps:
  - name: Tests
    run: ["npm", "test"]
  - name: Build
    run: ["npm", "run", "build"]
```

用 `-f path/to/amw.yaml` 指定其他工作流。命令执行目录和构建文件相对路径都以 YAML 所在目录为准。[命令选项、兼容性和限制](docs/preview.md#中文说明)

## 执行前请检查

- 命令继承当前用户权限和环境变量。运行前检查工作流、脚本及依赖，将凭据和发布操作留在工作流之外。
- 默认遇到第一个失败步骤就停止。`--task`、`--repair`、`--fix-feedback` 可调用 Codex 修改文件，并向模型服务发送项目上下文。请检查输入和代码变更。
- 报告存放在 YAML 旁的 `.amw/runs/`。报告、截图、反馈和离线页面可能含敏感信息。[数据处理说明](SECURITY.md#workbench-boundaries)

## 已有仓库

原有的 `amw` 命令、`amw.yaml`、环境变量和历史报告继续兼容。如果使用名为 `origin` 的 HTTPS 远端，可更新仓库地址。

```sh
git remote set-url origin https://github.com/saintsh/agentic-devflow.git
```

[参与贡献](CONTRIBUTING.md) · [安全反馈](SECURITY.md) · [路线图](ROADMAP.md) · [预览版说明](docs/preview.md#中文说明)
