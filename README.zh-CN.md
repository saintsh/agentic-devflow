# Agentic DevFlow

[![CI](https://github.com/saintsh/agentic-devflow/actions/workflows/ci.yml/badge.svg)](https://github.com/saintsh/agentic-devflow/actions/workflows/ci.yml)
[English](README.md) · [快速开始](#快速开始) · [Web 与 API](examples/quickstart) · [Android](examples/android/README.md) · [路线图](ROADMAP.md) · [Apache-2.0](LICENSE)

**AI 改完代码，之前失败的那条用例，这次真的跑过了吗？**

Agentic DevFlow 按照 YAML 中的步骤，在本地执行项目的构建和测试命令。检查失败时，可以让 Codex 尝试修复一次，随后 DevFlow 会从头复跑整套检查。工作台把失败步骤和复验结果关联起来，还能导出 Markdown 复测清单，方便团队交接。

**源码预览版** · macOS 和 Linux · Node.js 22 及以上 · 快速体验无需模型账号或设备 SDK

已经在用 AMW？原有的 `amw` 命令、`amw.yaml` 配置和 `.amw/` 历史报告可以继续使用。已有仓库可[更新 Git 远端地址](#已有仓库)。

## 快速开始

在仓库根目录运行[商品页示例](examples/quickstart/amw.yaml)。两项检查都在 Node.js 中运行，无需启动后端服务。

```sh
npm ci
npm run demo
npm run workbench -- --latest-demo
```

看到 `AMW  PASS · Product links and API` 后，打开最后一条命令打印的本机地址，即可查看两项检查的结果、耗时和退出码。按 Ctrl+C 停止工作台。只使用 CLI 时可以省略最后一步。

| 检查 | 验证内容 |
| --- | --- |
| [商品页路由](examples/quickstart/links.test.mjs) | 网页链接和 App 深链是否指向同一件商品，能否忽略无法识别的链接。 |
| [商品 API](examples/quickstart/products.test.mjs) | 查询已有商品时是否返回正确数据，商品不存在时是否返回 HTTP 404。 |

### 看一次失败如何被修复和复验

单独运行 `npm run workbench` 可以打开下图中的模拟示例。选择第一轮的 **Redirect an empty cart**，点击右侧「复验」，跳到第二轮的同一条检查。图中的修复由测试替身完成。

![Agentic DevFlow 工作台展示空购物车跳转检查失败、模拟修复和第二轮复验通过](docs/workbench.zh-CN.png)

| 运行命令 | 你会看到什么 |
| --- | --- |
| `npm run demo:failure` | 空购物车跳转检查按预期失败，CLI 退出码为 1。 |
| `npm run demo:repair` | 测试替身修改[示例](examples/replay)的临时副本，CLI 从第一步重跑检查。不会调用 AI 服务。 |
| `npm run workbench -- path/to/report.json` | 把路径替换成 CLI 刚打印的报告路径，查看该次执行的快照。 |

## 从代码修复到团队复测

| 交接场景 | 日常容易反复做的事 | DevFlow 提供的帮助 |
| --- | --- | --- |
| 开发自测 | 每次都要重新交代跑哪些命令 | 把命令和顺序写进[工作流](examples/quickstart/amw.yaml)，每次保留逐步耗时和结果。 |
| 修复 Bug | 翻两轮日志，确认原来的失败用例有没有重跑 | 在两轮之间定位同一条检查。修复命令执行成功后，还要跑完检查才能显示「复验通过」。 |
| 提测交接 | 手动整理测试范围、失败项和待确认内容 | 「导出交接摘要」提供步骤编号、状态、耗时、退出码和复测清单，不包含名称、路径、原始日志和截图。 |
| 设计走查和 QA 换包 | 追问上次验的是哪个包、谁要重新确认 | 在「协作演示」里先通过 QA 和设计的复验，再由研发接管问题并交付新构建。旧结论留在历史中，新版重新进入待办。 |

协作演示只使用内存中的示例数据，与真实运行报告分开。**本地检查通过后，仍需另行核对安装包版本、设备记录和人员签收。**

## 一个单元测试容易漏掉的错误

<img src="docs/android-counter.png" align="right" width="124" alt="Android 模拟器点击一次后显示 1 tap">

[Android 示例](examples/android)有一个计数按钮。如果一次点击调用了两遍计数函数，计数器的单元测试仍然能通过，APK 也能正常生成。

DevFlow 把调试包安装到专用模拟器，点击一次 **Add one**，检查界面是否显示 **1 tap**。重复计数会在最后一步被发现。[运行模拟器示例](examples/android/README.md) · [查看检查命令](examples/android/amw.yaml)

<br clear="right">

## 接入自己的项目

在本仓库运行 `npm link` 即可在终端使用 `amw`。进入可信项目后，可以按需选择模板，也可以自己编写 `amw.yaml`。初始化命令会保留已有文件。

| 初始化命令 | 生成的检查步骤 |
| --- | --- |
| `amw init --template node` | 执行项目的 `npm test` 脚本。 |
| `amw init --template android` 或 `amw init` | 执行 Gradle 单元测试，构建调试 APK。 |

如果项目定义了测试和构建脚本，可以按以下顺序执行。

```yaml
name: Check and build
steps:
  - name: Tests
    run: ["npm", "test"]
  - name: Build
    run: ["npm", "run", "build"]
```

| 命令 | 作用 |
| --- | --- |
| `amw plan` | 校验配置并预览命令。 |
| `amw run` | 依次执行检查，遇到失败即停止。 |
| `amw run --task "处理下拉刷新失败"` | 让 Codex 修改项目，再执行检查。 |
| `amw run --repair` | 当检查返回非零退出码时，允许 Codex 修复一次，再从第一步复验。 |

用 `-f 文件路径` 指定其他工作流。每个步骤名必须唯一。`run` 数组第一项是可执行文件，其余为参数，工作目录是 YAML 所在目录。超时默认 600 秒，范围为 1 至 86400 秒。退出码 0 表示成功，1 表示流程失败，2 表示参数、配置或启动环境出错。

## 执行前请检查

- 报告保存在工作流文件旁的 `.amw/runs/<run>/` 中。步骤可通过 `AMW_RUN_DIR` 保存截图等材料。点「打开报告」或拖入 `report.json`，工作台接受不超过 1 MiB、最多 2,000 条记录的文件，仅读取报告内容。端口被占用时可运行 `AMW_PORT=0 npm run workbench`。
- 工作流命令继承当前用户的权限和环境变量。请使用可信配置，将生产凭据、签名密钥和发布操作留在工作流之外。分享前复查日志和截图。
- 只有显式指定 `--task` 或 `--repair` 才会调用 Codex，两者可以组合。请先安装并登录 Codex CLI。它可修改文件，也可能向模型服务发送项目上下文和失败输出的末尾 4,000 个字符。请复查代码与测试变更。超时、用户取消和命令缺失均不会触发修复。

## 已有仓库

如果之前通过 HTTPS 克隆了本仓库，且远端名称是 `origin`，可以用下面的命令更新地址。本地目录名可以保留。

```sh
git remote set-url origin https://github.com/saintsh/agentic-devflow.git
```

[参与贡献](CONTRIBUTING.md) · [安全反馈](SECURITY.md) · [预览版说明](docs/preview.md)
