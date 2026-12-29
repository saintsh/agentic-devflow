# Agentic Mobile Workflow（AMW）

[![CI](https://github.com/saintsh/agentic-mobile-workflow/actions/workflows/ci.yml/badge.svg)](https://github.com/saintsh/agentic-mobile-workflow/actions/workflows/ci.yml)
[English](README.md) · [快速开始](#快速开始) · [Android 示例](examples/android/README.md) · [路线图](ROADMAP.md) · [Apache-2.0](LICENSE)

**Codex 改完代码，之前失败的那条用例，这次真的跑过了吗？**

AMW 是面向移动端团队的开源研发工作流框架。把构建和测试命令写进 YAML，CLI 就能依次执行、记录结果，按需让 Codex 实现需求或尝试一次修复。工作台把失败步骤和复验结果关联起来，还能生成交给 QA 的 Markdown 摘要。

**源码预览版** · macOS 和 Linux · Node.js 22 及以上 · 快速体验无需模型账号或 Android SDK

## 快速开始

在仓库根目录依次运行以下命令。

```sh
npm ci
npm run demo
npm run workbench -- --latest-demo
```

看到 `AMW  PASS · Mobile deep links` 后，打开最后一条命令打印的本机地址。你会看到刚才运行的两项深度链接检查、耗时和退出码。按 Ctrl+C 停止工作台。只使用 CLI 时可以省略最后一步。

### 看一次失败如何被修复和复验

单独运行 `npm run workbench` 可以打开下图中的模拟示例。选择第一轮的 **Redirect an empty cart**，点击右侧「复验」，跳到第二轮的同一条检查。图中的修复由测试替身完成。

![AMW 工作台展示空购物车跳转检查失败、模拟修复和第二轮复验通过](docs/workbench.zh-CN.png)

| 运行命令 | 你会看到什么 |
| --- | --- |
| `npm run demo:failure` | 空购物车跳转检查按预期失败，CLI 退出码为 1。 |
| `npm run demo:repair` | 测试替身修改[示例](examples/replay)的临时副本，CLI 从第一步重跑检查。不会调用 AI 服务。 |
| `npm run workbench -- path/to/report.json` | 把路径替换成 CLI 刚打印的报告路径，查看该次执行的快照。 |

## 已经用 Codex 写代码，AMW 还能帮团队省哪些时间？

| 交接场景 | 日常容易反复做的事 | AMW 提供的帮助 |
| --- | --- | --- |
| 开发自测 | 每次都要重新交代跑哪些命令 | 把命令和顺序写进[工作流](examples/quickstart/amw.yaml)，每次保留逐步耗时和结果。 |
| 修复 Bug | 翻两轮日志，确认原来的失败用例有没有重跑 | 在两轮之间定位同一条检查。修复命令执行成功后，还要跑完检查才能显示「复验通过」。 |
| 提测交接 | 手动整理测试范围、失败项和待确认内容 | 「导出交接摘要」提供步骤编号、状态、耗时、退出码和复测清单，不包含名称、路径、原始日志和截图。 |
| 设计走查和 QA 换包 | 追问上次验的是哪个包、谁要重新确认 | 在「协作演示」里先通过 QA 和设计的复验，再由研发接管问题并交付新构建。旧结论留在历史中，新版重新进入待办。 |

协作演示只使用内存中的示例数据，与真实运行报告分开。**本地检查通过后，仍需另行核对安装包版本、设备记录和人员签收。**

## 一个单元测试容易漏掉的错误

<img src="docs/android-counter.png" align="right" width="124" alt="Android 模拟器点击一次后显示 1 tap">

[Android 示例](examples/android)有一个计数按钮。如果一次点击调用了两遍计数函数，计数器的单元测试仍然能通过，APK 也能正常生成。

AMW 把调试包安装到专用模拟器，点击一次 **Add one**，检查界面是否显示 **1 tap**。重复计数会在最后一步被发现。[运行模拟器示例](examples/android/README.md) · [查看检查命令](examples/android/amw.yaml)

<br clear="right">

## 接入自己的 App

在本仓库运行 `npm link` 即可在终端使用 `amw`。进入可信的 App 仓库，运行 `amw init` 生成配置。已有同名文件时命令会停止，保留原文件。

```yaml
name: Android debug
steps:
  - name: Unit tests
    run: ["./gradlew", ":app:testDebugUnitTest"]
  - name: Build APK
    run: ["./gradlew", ":app:assembleDebug"]
    timeout: 600
```

| 命令 | 作用 |
| --- | --- |
| `amw plan` | 校验配置并预览命令。 |
| `amw run` | 依次执行检查，遇到失败即停止。 |
| `amw run --task "处理下拉刷新失败"` | 让 Codex 修改项目，再执行检查。 |
| `amw run --repair` | 当检查返回非零退出码时，允许 Codex 修复一次，再从第一步复验。 |

用 `-f 文件路径` 指定其他工作流。每个步骤名必须唯一。`run` 数组第一项是可执行文件，其余为参数，工作目录是 YAML 所在目录。超时默认 600 秒，范围为 1 至 86400 秒。退出码 0 表示成功，1 表示流程失败，2 表示参数、配置或启动环境出错。

### 本地报告与安全

- 报告保存在工作流文件旁的 `.amw/runs/<run>/` 中。步骤可通过 `AMW_RUN_DIR` 保存截图等材料。点「打开报告」或拖入 `report.json`，工作台接受不超过 1 MiB、最多 2,000 条记录的文件，仅读取报告内容。端口被占用时可运行 `AMW_PORT=0 npm run workbench`。
- 工作流命令继承当前用户的权限和环境变量。请使用可信配置，将生产凭据、签名密钥和发布操作留在工作流之外。分享前复查日志和截图。
- 只有显式指定 `--task` 或 `--repair` 才会调用 Codex，两者可以组合。请先安装并登录 Codex CLI。它可修改文件，也可能向模型服务发送项目上下文和失败输出的末尾 4,000 个字符。请复查代码与测试变更。超时、用户取消和命令缺失均不会触发修复。

[参与贡献](CONTRIBUTING.md) · [安全反馈](SECURITY.md) · [预览版说明](docs/preview.md)
