# Retest a returned build · 退回修复与换包复验

[中文操作指南](#中文操作指南) · [Build review](build-review.md) · [Preflight](preflight.md) · [Security](../SECURITY.md)

## Try it with Node.js 22+ and Git

```sh
npm ci
npm start -- --retest-demo
```

Open the printed local address to see four tasks for #102. To generate a separate offline exercise, use `npm run demo:retest`. In a disposable Git project, #101 passes syntax and full-cart tests. A simulated QA check catches an empty cart opening checkout. The demo applies a known edit and adds the missing regression test to #102. The two original checks and the new one run through the CLI. Both human decisions start empty. The demo uses no model, device or reviewer account.

## Direct retest

With the v0.4 CLI, use a passing [build report](build-review.md) and one or two feedback exports from that build. Run these commands in the project with the trusted `amw.yaml`. Replace the paths and build number with your own. Use `-f` on both commands if the replacement workflow is different.

```sh
amw plan --report first/report.json --feedback qa.json --feedback design.json

# After reviewing the observations and fixing the app
amw run --report first/report.json --feedback qa.json --feedback design.json \
  --build 102 --artifact path/to/app.apk
```

- `plan` prints **private** observations plus `[original]` and `[added]` checks. It runs no checks. The CLI matches step names and order, so inspect the underlying scripts when they change.
- A single `--feedback` works for either role or a combined export. Use files up to 16 KiB each and a report up to 1 MiB. At least one role must return the build. Conflicting decisions, mismatched builds and missing checks stop the operation before the workflow starts.
- Each command reads the selected files again. If feedback or the workflow changes, preview again. Report and feedback paths are relative to the shell. The artifact is relative to the workflow. Retest inputs merge in memory. Commands come only from the local workflow.
- `run` inherits the ticket and platform. Use a new build number and changed artifact. To request one Codex edit, see the clean revision rules below for `--fix-feedback`. This is opt-in.
- Open the replacement report with `npm start -- --report path/to/report.json` from the DevFlow checkout. Search the task center for `本轮新增` to find additional checks. Earlier reports without scope information stay readable. Both roles need fresh review.

### Local regression checks

When a return needs extra coverage, keep the expanded workflow beside the initial one as `retest.yaml`, with the same workflow name. Review the file and use it explicitly on both commands.

```sh
amw plan -f retest.yaml --report first/report.json --feedback qa.json
amw run -f retest.yaml --report first/report.json --feedback qa.json --build 102 --artifact path/to/app.apk
```

Starting in v0.4.1, both direct feedback and saved requests check that local file on each invocation. A selected workflow with the same name must preserve the ordered steps and final gate IDs. Missing checks stop the command with exit code 2 before printing feedback, starting checks or calling Codex. Only the selected file supplies commands.

A valid file with a different workflow name has no effect. If present, `retest.yaml` must be a regular, readable workflow up to 1 MiB without a symlink. Fix or rename an invalid file before retrying. Without this file, only the returned build's checklist is enforced. This check cannot detect a deleted reference file or prove that a script still tests the same behavior. Review changes in Git. Ordinary runs without retest input are unchanged.

### Optional repair

The v0.4 CLI accepts these options with either input format. Review `plan`, your scripts and the selected device first. Model calls may send project context to Codex and modify local files. Keep logs and feedback private.

| Options on `run` | When Codex edits | Conditions |
| --- | --- | --- |
| None | Never | Check your own candidate |
| `--fix-feedback` | Once before checks, using returned roles and notes | Clean checkout of the original clean revision |
| `--repair` | At most once after a measured failure, using failed checks only | Start clean with a final `gate`. A newer commit is fine |
| Both | Up to one edit at each stage | Both conditions above |

For example, if you already have a committed candidate, run the following from your trusted project. Replace the workflow, build number, paths and disposable emulator serial.

```sh
ANDROID_SERIAL=emulator-5554 amw run -f retest.yaml \
  --report first/report.json --feedback qa.json --feedback design.json \
  --build 103 --artifact app/build/outputs/apk/debug/app-debug.apk --repair
```

The gate must measure the selected artifact. Earlier failures, unavailable evidence or a package mismatch stop the run before repair. After a successful edit, **all steps run again**. A second failure ends the run. A passing retest requires different bytes from both the returned file and the failed attempt. Compare `gate-1/` and `gate-2/` next to the report. Inspect the diff, including test integrity, and rebuild the reviewed commit without either option. QA and design still decide on the new file. A changed digest alone cannot prove a code fix.

### Review the changed files

If you know where the fix belongs, add `--fix-file` for each permitted file. Preview the same selection on `plan` and `run`. Supply each path relative to the workflow directory. This example assumes a clean checkout of the clean returned revision, a trusted Android workflow and a disposable emulator. Inspect the private notes and scripts before running the second command.

```sh
file=app/src/main/java/dev/amw/counter/MainActivity.java
amw plan -f retest.yaml --report first/report.json --feedback qa.json --fix-file "$file"
ANDROID_SERIAL=emulator-5554 amw run -f retest.yaml \
  --report first/report.json --feedback qa.json \
  --build 104 --artifact app/build/outputs/apk/debug/app-debug.apk \
  --fix-feedback --repair --fix-file "$file"
```

- Select tracked regular files by exact name. The workflow, directories and symlinks are excluded. `run` needs at least one of `--fix-feedback` and `--repair`. The selection is optional and never inferred from feedback.
- After each successful Codex process, DevFlow checks Git status across the repository. Only unstaged content changes to selected files may continue. An unchanged edit, different HEAD, staged change, deletion, unexpected file or mode change stops the run before checks resume. DevFlow rechecks the snapshot before a further repair and before recording the build.
- Inspect `git status --short`, `git diff HEAD` and each private `N-file-review.json` beside the report. The inventories are cumulative from the starting commit. They include paths, Git status and digests of matching changes. The report carries only `matched` or `blocked` for the scope check.
- This check runs **after** the edit. It cannot restrict reads, network activity or writes, and does not cover ignored files or paths outside the repository. A stop leaves edits in place. Use a disposable checkout. Review the actual diff and commit separately before a clean rebuild.

## Retest with a saved request

For v0.3 or a portable review request, use the following steps. Keep `--retest` separate from `--report` and `--feedback`.

### 1. Export the current returns

Start with a [passing, build-bound report](build-review.md). In **Build review**, merge the current decisions and select **Export retest request**. Alternatively, in a DevFlow source checkout, pass the report and one or two single-build feedback files to the command below. It prints the path of a newly generated `amw-retest.json` under `.amw/retests/`.

```sh
npm run retest -- first/report.json qa.json design.json
```

The two routes produce the same request for the same input. You need at least one return. No need to wait for a pass from the other role. Conflicts and mismatched build identities stop the export. If another return arrives later, merge it and export again. Keep complete feedback for your team. A request carries the original build identity, workflow, checks, gate IDs and returned notes. Names, timing fields and pass comments are omitted. Review the free text for sensitive details.

### 2. Inspect the scope and run the replacement

Use a trusted local workflow. Replace the example paths below with your own. The Android example assumes a return from [the original counter workflow](../examples/android/amw.yaml) and a later fix. Its [extended workflow](../examples/android/retest.yaml) retains the original tap test and adds the six [preflight checks](preflight.md). It installs the sample app and temporarily changes a disposable API 36 emulator's display settings. Follow the [Android setup](../examples/android/README.md).

```sh
node dist/cli.js plan -f examples/android/retest.yaml --retest amw-retest.json
ANDROID_SERIAL=emulator-5554 node dist/cli.js run -f examples/android/retest.yaml \
  --retest amw-retest.json --build 102 --artifact app/build/outputs/apk/debug/app-debug.apk
```

- `plan` prints private observations and the local commands. All executable commands come from local YAML. Inspect the scripts as well. DevFlow compares the workflow name, the original check names in order and mandatory gate IDs. Additional checks are allowed. Matching labels cannot establish identical commands or behavior.
- `run` inherits ticket and platform. The request path is relative to the terminal. The artifact path is relative to the YAML. A failed step, wrong ticket, reused build number or unchanged artifact blocks handoff. A different file still needs review.
- For a developer-authored fix, use the command as shown. For **one optional Codex edit** add `--fix-feedback` to `run` on a clean checkout of the original clean revision. Use a trusted task after inspecting it. Only returned roles and notes are supplied as feedback data. Codex can read workspace files and send context to its service. Review the diff, then rebuild from a reviewed commit for a clean handoff. Retest excludes `--task`. See [optional repair](#optional-repair) for a gated rerun.

### 3. Hand back the result

```sh
npm run workbench:offline -- next/report.json
npm run workbench:offline -- next/report.json amw-retest.json
```

The first command prints the path to a filtered snapshot with the old and new build numbers and returning roles. The second embeds the original **private** notes after checking the request digest and build identity. Use the same request file. Editing text or reordering JSON keys may invalidate the match. The default Markdown handoff omits the notes. A new report or a matching digest cannot authenticate the participants or grant sign-off.

If the previous review is in this browser, verify that it matches the request before switching builds. If a newer return has changed the set of roles, reconcile the original feedback and export again. A fresh tab with no local history cannot know about feedback it never received.

## 中文操作指南

在仓库根目录执行 `npm ci` 和 `npm start -- --retest-demo`。打开本机地址，在任务中心查看换包 #102 的四个步骤。示例在临时 Git 工程里运行真实检查，使用模拟 QA 意见和已知修复，无需 Android SDK 或模型账号。另可运行 `npm run demo:retest` 生成独立离线报告。

### 直接复验

在含 `amw.yaml` 的工程目录里，指定首包的通过报告和对应的构建验收反馈。下方路径仅为示例。

```sh
amw plan --report first/report.json --feedback qa.json --feedback design.json

# 看过意见、确认范围并完成修复后
amw run --report first/report.json --feedback qa.json --feedback design.json \
  --build 102 --artifact path/to/app.apk
```

- 只收到一份退回反馈时，两条命令都保留对应的一个 `--feedback`。单文件也可以包含两方意见。报告上限 1 MiB，单份反馈上限 16 KiB。至少一方退回才可复验。意见冲突、包身份不符、原检查丢失或顺序变化都会阻止执行。
- `plan` 打印私密意见和检查范围，`[original]` 表示原清单，`[added]` 表示本轮新增。两条命令独立读取文件，在内存合并，输入变化后请重新预览。文件路径相对终端目录，安装包路径相对 YAML 目录。命令只来自本地工作流。
- `run` 沿用需求与平台，要求新包号及不同的文件内容。需要额外检查时，两条命令都加上 `-f` 指定扩展后的工作流。默认不调用模型。可选的 `--fix-feedback` 仍要求原包和当前检出均为同一干净提交。
- 在 DevFlow 源码根目录运行 `npm start -- --report 新报告路径`。任务中心可搜索「本轮新增」，查看退回角色、原包号和分角色检查通过数。旧报告未记录范围时不推断。检查通过仍需人工复验。

### 本地回归清单

把新增检查和原步骤一起保存到同目录的 `retest.yaml`，保留相同的工作流名称。预览和执行时都显式选择这个文件，参见[命令示例](#local-regression-checks)。

从 v0.4.1 起，直接读取反馈和使用独立复验任务都会在每次调用时核对该文件。如果所选工作流同名，就要保留本地回归清单的步骤顺序和末步检查 ID。漏项时退出码为 2，停止在打印反馈、启动检查或调用 Codex 之前。命令只取自用户选中的文件。

不同名称的有效工作流互不影响。目录中的 `retest.yaml` 需为可读的普通工作流文件，最大 1 MiB，不能是符号链接。损坏的文件需修复或改名。文件不存在时只核对退回记录中的检查。删除清单或改变同名脚本的实际行为仍需通过 Git 差异评审发现。普通运行不受影响。

### 按实测结果修复

v0.4 对直接反馈和独立任务都支持下列选项。先核对 `plan`、本地脚本和所选设备。模型调用可能发送项目上下文、修改本地文件。请妥善保管意见和日志。

| `run` 选项 | Codex 何时修改 | 运行条件 |
| --- | --- | --- |
| 无 | 不调用模型 | 复验已有改动 |
| `--fix-feedback` | 检查前根据退回角色和意见修改一次 | 首包来自干净提交，当前检出同一提交且工作区干净 |
| `--repair` | 检查发现可复现的测量失败后，最多修改一次，提示中只列失败项 | 从干净工作区启动，末步声明 `gate`，可使用已提交的新候选版本 |
| 两项同时使用 | 每个阶段至多一次，合计最多两次 | 同时满足上述条件 |

已有候选提交时可参考[上方命令](#optional-repair)，换成自己的路径、包号和专用模拟器序列号。前置步骤失败、测量不完整、测试文件与交付文件不符时，停止执行。修复成功后**从第一步完整重跑**，再次失败即停止。交付文件必须同时区别于退回包和本次测量失败的文件。可在报告旁对照 `gate-1/`、`gate-2/` 中的两轮证据。

先检查代码差异及测试完整性。确认改动后，在干净提交上去掉两个选项重新构建，交给 QA 和设计重新验收。文件摘要变化只能说明字节不同，仍需复核实际行为。

### 审查改动文件

明确修复位置时，可在 `plan` 和 `run` 中重复指定 `--fix-file`，每次指定一个相对工作流目录的文件。参见[上方完整命令](#review-the-changed-files)。示例只允许计数器的 `MainActivity.java` 发生内容变化。执行前要核对反馈、脚本和模拟器编号。

- 选择 Git 已跟踪的普通文件，逐个给出准确名称。不能选择工作流本身、目录或符号链接。复验的 `run` 需同时使用 `--fix-feedback`、`--repair` 或两者。默认不启用范围检查，反馈不能指定允许修改的路径。
- 每次 Codex 成功退出后，检查整个 Git 仓库。只允许选中文件的未暂存内容变化。没有新改动、切换提交、暂存、删除、修改权限或出现其他变更，均在后续检查开始前停止。再次修复前和生成构建记录前，还会核对文件是否又发生变化。
- 查看 `git status --short`、`git diff HEAD` 和报告旁的 `N-file-review.json`。每个清单都相对初始提交，含路径、Git 状态和符合条件的变更文件摘要。报告的范围检查仅保留 `matched` 或 `blocked`。
- 检查发生在修改之后。它不能限制读写或网络访问，也看不到被 Git 忽略的文件和仓库外的变更。停止时保留现场，不自动回滚。建议使用一次性工作副本，复核差异并单独提交，再从干净版本重建。

### 使用独立复验任务

v0.3 和需要单独交接任务文件的场景可沿用以下步骤。`--retest` 与直接复验参数互斥。

1. **导出任务。** 在已绑定构建的「构建验收」中合并当前反馈，点击「导出复验任务」。也可运行 `npm run retest -- first/report.json qa.json design.json`，使用一份或两份单包反馈。至少一方退回即可生成，重复的同一份意见仅算一次。不同包或同一角色的冲突结论会被拒绝。后续又有退回时，合并后重新导出。
2. **检查需求和范围。** 使用 `node dist/cli.js plan -f examples/android/retest.yaml --retest amw-retest.json`。这会在终端打印私密意见和本地命令，不执行工作流。保留原工作流名称、检查名称和顺序，以及原必测 ID。允许追加回归检查。名称不能证明测试逻辑等价，请复核脚本。
3. **完成修复并换包。** 参考上方 Android 命令。示例保留原点击检查，再补充六项交互和显示检查，需要[专用模拟器](preflight.md#中文说明)。任务文件相对终端当前目录，安装包相对 YAML 目录。需求和平台自动沿用。换新编号却沿用原文件、检查失败或选错需求都会阻止交付。
4. **按需使用 Codex。** 默认只复验自己的改动。在退回时对应的干净 Git 提交上，可给 `run` 追加 `--fix-feedback` 请求一次修改。原构建和当前副本均需无未提交改动。复验不能与 `--task` 组合。可按[实测结果修复](#按实测结果修复)。先检查意见中的业务信息和外部指令，再复核代理改动。正式交付前建议从已审查的干净提交重新构建。
5. **复核原问题。** `npm run workbench:offline -- next/report.json` 生成不含原退回意见的离线页。在命令末尾附加原始 `amw-retest.json`，会比对任务摘要和上一包身份，匹配后在页面里附上私密意见。请避免改动原文件或调整 JSON 字段顺序。新包的 QA 与设计均重新待验，旧结论只留在历史。没有旧记录的浏览器无法判断是否还有未收到的反馈。

复验任务包含原构建信息、检查范围和退回意见，不带通过意见、代号或工时字段。自由文本可能包含敏感内容，请检查后再分享。报告与任务文件都可被编辑，不能代替正式签收。
