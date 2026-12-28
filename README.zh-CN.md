# Agentic Mobile Workflow（AMW）

[![CI](https://github.com/saintsh/agentic-mobile-workflow/actions/workflows/ci.yml/badge.svg)](https://github.com/saintsh/agentic-mobile-workflow/actions/workflows/ci.yml)
[English](README.md) · [Apache-2.0](LICENSE)

**让 AI 修改移动应用，再用可重复的测试验收结果。** 你在 YAML 里写下构建和验收命令，AMW 依次执行并保存日志。需要时可以让 Codex 实现需求，或尝试修复一次失败的检查。所有检查通过后，AMW 才会报告成功。

<img src="docs/android-counter.png" align="right" width="148" alt="Android 模拟器点击一次后显示 1 tap">

## 一个单元测试容易漏掉的错误

[Android 示例](examples/android)有一个计数按钮。假如按钮每次点击都调用两遍计数函数，计数器本身的单元测试仍能通过，APK 也能正常生成。

AMW 把 APK 安装到模拟器，找到 **Add one**，点击一次并检查页面是否显示 **1 tap**。如果页面显示两次，验收就会失败。加上 `--repair` 后，AMW 可以请 Codex 修复一次，再从单元测试开始重新执行。

[运行 Android 示例](examples/android/README.md) · [查看工作流](examples/android/amw.yaml)

<br clear="right">

## 先跑一个无需 Android SDK 的例子

在 macOS 或 Linux 上使用 Node.js 22 或更高版本。当前提供源码预览版。下面的示例会检查移动应用的深度链接路由，无需模型账号。

```sh
git clone https://github.com/saintsh/agentic-mobile-workflow.git
cd agentic-mobile-workflow
npm ci
npm run amw -- plan -f examples/quickstart/amw.yaml
npm run demo
```

运行成功时会看到 `AMW  PASS · Mobile deep links`。终端会打印报告路径。每次运行都在工作流文件旁的 `.amw/runs/` 下生成独立目录，包含各步骤的耗时、退出码和日志。

## 接入自己的 Android 项目

如需在终端直接使用 `amw`，可以在本仓库执行 `npm link`。进入 Android 项目根目录后，运行 `amw init` 生成下面的配置。如果已有同名文件，AMW 会保留原文件并报错。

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
|---|---|
| `amw plan` | 校验配置并预览所有命令。 |
| `amw run` | 顺序执行检查，遇到失败即停止。 |
| `amw run --task "处理下拉刷新失败"` | 让 Codex 修改代码，再执行检查。 |
| `amw run --repair` | 检查返回非零退出码时，允许 Codex 修复一次，然后从第一步复验。 |

可以同时使用 `--task` 和 `--repair`。使用前请在可信的 Git 仓库中安装并登录 Codex CLI。命令缺失、超时、用户取消都会终止运行，不触发修复。

用 `-f 文件路径` 指定其他工作流。每个步骤名必须唯一。`run` 数组第一项是可执行文件，其余为参数，工作目录是 YAML 所在目录。超时单位为秒，默认 600，范围为 1 至 86400。脚本可通过环境变量 `AMW_RUN_DIR` 保存截图等证据。退出码 0 表示成功，1 表示流程失败，2 表示参数、配置或启动环境出错。

## 执行前请检查

- 工作流命令继承当前用户的权限和环境变量。只运行可信的配置，避免在环境里放置生产凭据和签名密钥。
- 只有显式传入上述 AI 选项，AMW 才会调用 Codex。它会请求工作区写权限，传递需求或失败信息，包括最多 4,000 个字符的末尾输出。Codex 可读取项目文件并使用已配置的模型服务。请复查代码和测试的所有变更。
- 修复后会重新运行命令。把发布、部署等操作留在流程之外。日志和截图可能含敏感内容，分享前请检查。

## 当前进度

源码预览版支持本地工作流、Android 示例和 Codex CLI 适配器。CI 使用测试替身验证适配器，并检查 Android 单元测试和构建。模拟器验收需要单独运行。iOS 模板、人工审批和线上监控见[路线图](ROADMAP.md)。

[参与贡献](CONTRIBUTING.md) · [安全反馈](SECURITY.md)
