# Retest a returned build · 退回修复与换包复验

[中文操作指南](#中文操作指南) · [Build review](build-review.md) · [Preflight](preflight.md) · [Security](../SECURITY.md)

## Try it with Node.js 22+ and Git

```sh
npm ci
npm run demo:retest
```

Open the printed `Workbench.html`. In a disposable Git project, #101 passes syntax and full-cart tests. A simulated QA check catches an empty cart opening checkout. The demo applies a known edit and adds the missing regression test to #102. The two original checks and the new one run through the CLI. Both human decisions start empty. The demo uses no model, device or reviewer account.

## 1. Export the current returns

Start with a [passing, build-bound report](build-review.md). In **Build review**, merge the current decisions and select **Export retest request**. Alternatively, in a DevFlow source checkout, pass the report and one or two single-build feedback files to the command below. It prints the path of a newly generated `amw-retest.json` under `.amw/retests/`.

```sh
npm run retest -- first/report.json qa.json design.json
```

The two routes produce the same request for the same input. You need at least one return. No need to wait for a pass from the other role. Conflicts and mismatched build identities stop the export. If another return arrives later, merge it and export again. Keep complete feedback for your team. A request carries the original build identity, workflow, checks, gate IDs and returned notes. Names, timing fields and pass comments are omitted. Review the free text for sensitive details.

## 2. Inspect the scope and run the replacement

Use a trusted local workflow. Replace the example paths below with your own. The Android example assumes a return from [the original counter workflow](../examples/android/amw.yaml) and a later fix. Its [extended workflow](../examples/android/retest.yaml) retains the original tap test and adds the five [preflight checks](preflight.md). It installs the sample app and temporarily changes a disposable API 36 emulator's display settings. Follow the [Android setup](../examples/android/README.md).

```sh
node dist/cli.js plan -f examples/android/retest.yaml --retest amw-retest.json
ANDROID_SERIAL=emulator-5554 node dist/cli.js run -f examples/android/retest.yaml \
  --retest amw-retest.json --build 102 --artifact app/build/outputs/apk/debug/app-debug.apk
```

- `plan` prints private observations and the local commands. All executable commands come from local YAML. Inspect the scripts as well. DevFlow compares the workflow name, the original check names in order and mandatory gate IDs. Additional checks are allowed. Matching labels cannot establish identical commands or behavior.
- `run` inherits ticket and platform. The request path is relative to the terminal. The artifact path is relative to the YAML. A failed step, wrong ticket, reused build number or unchanged artifact blocks handoff. A different file still needs review.
- For a developer-authored fix, use the command as shown. For **one optional Codex edit** add `--fix-feedback` to `run` on a clean checkout of the original clean revision. Use a trusted task after inspecting it. Only returned roles and notes are supplied as feedback data. Codex can read workspace files and send context to its service. Review the diff, then rebuild from a reviewed commit for a clean handoff. Do not combine `--retest` with `--task` or `--repair`.

## 3. Hand back the result

```sh
npm run workbench:offline -- next/report.json
npm run workbench:offline -- next/report.json amw-retest.json
```

The first command prints the path to a filtered snapshot with the old and new build numbers and returning roles. The second embeds the original **private** notes after checking the request digest and build identity. Use the same request file. Editing text or reordering JSON keys may invalidate the match. The default Markdown handoff omits the notes. A new report or a matching digest cannot authenticate the participants or grant sign-off.

If the previous review is in this browser, verify that it matches the request before switching builds. If a newer return has changed the set of roles, reconcile the original feedback and export again. A fresh tab with no local history cannot know about feedback it never received.

## 中文操作指南

在仓库根目录执行 `npm ci` 和 `npm run demo:retest`，打开打印的 `Workbench.html`。示例在临时 Git 项目里演练空购物车问题。首包通过原检查，模拟 QA 发现漏测，脚本应用已知修复并补上一项回归检查。示例无需 Android SDK 或模型账号。

1. **导出任务。** 在已绑定构建的「构建验收」中合并当前反馈，点击「导出复验任务」。也可运行 `npm run retest -- first/report.json qa.json design.json`，使用一份或两份单包反馈。至少一方退回即可生成，重复的同一份意见仅算一次。不同包或同一角色的冲突结论会被拒绝。后续又有退回时，合并后重新导出。
2. **检查需求和范围。** 使用 `node dist/cli.js plan -f examples/android/retest.yaml --retest amw-retest.json`。这会在终端打印私密意见和本地命令，不执行工作流。保留原工作流名称、检查名称和顺序，以及原必测 ID。允许追加回归检查。名称不能证明测试逻辑等价，请复核脚本。
3. **完成修复并换包。** 参考上方 Android 命令。示例保留原点击检查，再补充五项交互和布局检查，需要[专用模拟器](preflight.md#中文说明)。任务文件相对终端当前目录，安装包相对 YAML 目录。需求和平台自动沿用。换新编号却沿用原文件、检查失败或选错需求都会阻止交付。
4. **按需使用 Codex。** 默认只复验自己的改动。在退回时对应的干净 Git 提交上，可给 `run` 追加 `--fix-feedback` 请求一次修改。原构建和当前副本均需无未提交改动。该模式不能组合 `--task` 或 `--repair`。先检查意见中的业务信息和外部指令，再复核代理改动。正式交付前建议从已审查的干净提交重新构建。
5. **复核原问题。** `npm run workbench:offline -- next/report.json` 生成不含原退回意见的离线页。在命令末尾附加原始 `amw-retest.json`，会比对任务摘要和上一包身份，匹配后在页面里附上私密意见。请避免改动原文件或调整 JSON 字段顺序。新包的 QA 与设计均重新待验，旧结论只留在历史。没有旧记录的浏览器无法判断是否还有未收到的反馈。

复验任务包含原构建信息、检查范围和退回意见，不带通过意见、代号或工时字段。自由文本可能包含敏感内容，请检查后再分享。报告与任务文件都可被编辑，不能代替正式签收。
