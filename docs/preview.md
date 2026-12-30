# Agentic DevFlow v0.4.1-preview.1

v0.4.1 can generate debug checks for an [opt-in Android app](onboarding.md#conditional-android-apps). On a returned build it also [checks for missing local regressions](retest.md#local-regression-checks) before running a command or requesting an edit.

v0.4 adds [direct feedback retests](retest.md#direct-retest), [one optional repair after a measured failure](retest.md#optional-repair) and [file scope checks](retest.md#review-the-changed-files). Saved v0.3 requests remain supported.

[English quick start](../README.md#quick-start) · [中文说明](#中文说明) · [中文快速开始](../README.zh-CN.md#快速开始)

## What to try

Run `npm ci` and `npm start` for the [Web Workbench](workspace.md). Rehearse a QA return in Chinese, or load a completed CLI report as read-only tasks. The release, device and insights views are demonstrations. For an existing project, preview the [detected checks](onboarding.md) with `amw init --auto --dry-run`.

Stop the inbox with Ctrl+C. Run `npm start -- --retest-demo` and open the printed URL. The task center shows four checks for the replacement. Real local tests use simulated feedback and a known edit. No model account or emulator is needed.

| Capability | Where to start |
| --- | --- |
| Check Web links, app deep links and a local HTTP handler | [Quick-start workflow](../examples/quickstart/amw.yaml) |
| Bind a passing run to a commit, ticket, platform and artifact | [Build review](build-review.md) |
| Collect QA and design observations before handoff | [Android preflight and adapter format](preflight.md) |
| Keep required checks across a fix and reject unchanged packages | [Retest after a return](retest.md) |
| Compare two rounds of recorded handoff effort with an existing workflow | [Team pilot](team-pilot.md) |

## Compatibility and CLI behavior

The [first preview](https://github.com/saintsh/agentic-devflow/releases/tag/v0.1.0-preview.1) used the AMW name. The command remains `amw`. Keep existing YAML, `.amw/runs/` reports, `AMW_*` environment variables and integration keys. The generic offline file remains `dist/AMW-Workbench.html`. Older reports without build information stay readable. New build review requires a fresh run with artifact metadata.

- Run `node dist/cli.js --version` after installation. Use `amw --version` after linking. `amw init` defaults to Android. `amw init --template node` uses the project's existing `npm test` script.
- `amw plan` validates YAML without executing commands. Use a unique step name and an argument array with the executable first. Step timeouts default to 600 seconds and accept 1–86400. CLI exit codes are 0 for success, 1 for a failed run or file mismatch, and 2 for setup or input errors.
- `amw run --task "Handle an empty cart"` requests an edit before checks. Add `--repair` to allow one repair and a full rerun. In a gated workflow, only a complete set of measurements indicating an app failure can trigger repair. Timeouts, cancellation, setup errors and missing evidence stop the flow.
- `amw plan --retest amw-retest.json` prints private return observations and local checks. `amw run --retest amw-retest.json --build 102 --artifact path/to/file` checks your own edit. Add `--fix-feedback` on a clean checkout of the original clean revision to request a single feedback-based edit. Retest excludes `--task`. With a final gate, [`--repair`](retest.md#optional-repair) can also request one measured repair on a clean checkout.
- The viewer reads one snapshot at a time. Reopen it after a run finishes. The limit is 1 MiB and 2,000 entries. It never opens linked logs. Set `AMW_PORT=0` for a free local port. Offline review data lives only in the tab. Export it before closing.

## Limits and data handling

The preview targets macOS and Linux. The Android sample uses a specific emulator and single APK. Platform labels do not provide iOS, HarmonyOS or hardware coverage. Matching step names, file digests and editable local reports cannot authenticate reviewers, prove device execution or authorize a release. Reported durations sum the recorded steps. Team savings require comparable human measurements.

Use trusted workflows only. Codex options can send project context, returned observations or up to 4,000 trailing characters of ordinary failed output to a configured model service. Private files can contain identifiers, notes, timestamps and device screenshots. Inspect them before sharing. [Security guidance](../SECURITY.md) · [Source packaging](../CONTRIBUTING.md#prepare-a-source-preview)

## 中文说明

v0.4.1 支持为[带开关的 Android 模块](onboarding.md#带开关的-android-模块)生成调试检查。换包时，CLI 在执行命令或请求修复前[核对本地追加的回归检查](retest.md#本地回归清单)。

v0.4 支持[直接读取 QA 与设计反馈](retest.md#中文操作指南)、[按实测结果修复](retest.md#按实测结果修复)和[审查改动文件](retest.md#审查改动文件)。v0.3 的独立复验任务仍可使用。

执行 `npm ci` 和 `npm start` 打开[原版 Web 工作台](workspace.md#中文操作指南)，可模拟 QA 复测和设计走查，或只读查看已完成的 CLI 检查。发布、设备和洞察视图仅供演示。接入已有项目时，先用 `amw init --auto --dry-run` [预览建议检查项](onboarding.md#中文操作指南)。

按 Ctrl+C 停止收件箱演练。执行 `npm start -- --retest-demo`，打开终端打印的本机地址，在任务中心查看换包后的四条检查记录。示例真实执行检查，使用模拟 QA 反馈和已知修复，不调用模型或设备。

- **提测与复验。** [构建验收](build-review.md#中文操作指南)关联具体提交和交付文件。[提测前检查](preflight.md#中文说明)覆盖六项 Android 交互和显示规则。[退回复验](retest.md#中文操作指南)保留原必测项，拦截文件内容未变的换包。[团队试用](team-pilot.md#中文操作指南)单独比较人工交接时间。
- **兼容升级。** 继续使用 `amw`、`amw.yaml`、`.amw/runs/`、`AMW_*` 和原有离线文件名。执行 `node dist/cli.js --version` 核对当前版本。旧报告仍可读，缺少构建身份时需要重新运行并指定交付参数。
- **命令语义。** 步骤名不能重复，命令以参数数组表示。超时默认 600 秒，可设为 1 至 86400 秒。退出码 0 表示成功，1 表示检查失败或文件不匹配，2 表示输入或环境错误。
- **可选的 Codex 操作。** `--task` 可在检查前修改代码，`--repair` 允许一次失败后修复并从头复验。带 `gate` 的工作流只有测量完整且确认应用问题才会请求修复。退回任务默认只复验现有改动，显式加 `--fix-feedback` 才会根据意见修改一次，不能与 `--task` 组合。使用干净的 Git 工作区和末步 `gate` 时，可另加 [`--repair`](retest.md#按实测结果修复)，根据失败测量再修改一次。
- **数据与边界。** 工作台单次读取一份快照，报告上限 1 MiB 和 2,000 条记录。重新打开可查看最新结果。离线意见请在关闭前导出。代理可能将项目上下文、退回意见或普通失败输出的末尾 4,000 个字符发送到模型服务。共享前检查敏感内容。模拟结果不代表人工签收或实际节省的工时。
