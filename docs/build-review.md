# Review a build with QA and design

[中文操作指南](#中文操作指南) · [No-SDK walkthrough](../README.md#try-build-review-without-an-android-sdk) · [Data handling](../SECURITY.md#workbench-boundaries)

A passing report tells you which commands succeeded. A reviewer still needs to check the file and exercise the app. This local workflow keeps those results separate.

When a reviewer requests a fix, [export a retest request](retest.md) to preserve the checks on the replacement. [退回后生成复验任务](retest.md#中文操作指南)。

## 1. Produce one report for the team

Use a Git checkout with a commit. Run `npm ci` and follow the [Android setup guide](../examples/android/README.md). Replace the serial with that of a dedicated, unlocked emulator. The example installs a debug app, taps its button and checks the result.

```sh
ANDROID_SERIAL=emulator-5554 node dist/cli.js run -f examples/android/amw.yaml \
  --ticket TAP-42 --platform android --build 101 \
  --artifact app/build/outputs/apk/debug/app-debug.apk
```

- Supply all four build flags together. Ticket and build IDs start with a Latin letter or digit and allow up to 64 letters, digits, dots, hyphens and underscores. Platform labels are `android`, `ios`, `harmonyos` and `web`. Labels do not run platform checks.
- During `run`, relative artifact paths start at the YAML directory. Build the file in your workflow. A leftover file at that path can also match, so use a clean output location.
- Only after all checks pass does DevFlow inspect the file. It records a run ID, the Git revision, local change flag, byte count and SHA-256. A missing, empty, changing or symbolic-link file fails inspection. A changed Git HEAD fails the run. Uncommitted changes at either snapshot trigger a warning. Ignore generated outputs in Git.
- Save the exact package and the printed `report.json` together before rebuilding. Share them privately after checking for sensitive information. Repeating a run creates a new ID, even with the same file.

## 2. Check the file and exchange feedback

| Who | How to open Workbench | Where the notes live |
| --- | --- | --- |
| Coordinator | Run `npm run workbench` in the DevFlow checkout. | Browser storage on this origin, across reloads. |
| Reviewer without Node.js | Ask the developer to run `npm run workbench:offline` and send `dist/AMW-Workbench.html` through a trusted channel. Open it locally in Chromium. | Memory in this tab. Export before refreshing or closing. |

Choose **Open report → Build review** on each machine using the same report. **Compare file** reads up to 128 MiB locally. A detected mismatch blocks recording a decision on that open report. For larger files or unavailable browser hashing, stream the file with the CLI. Both paths here are relative to your shell. Replace the example report path with the one printed above.

```sh
node dist/cli.js verify-artifact --report path/to/report.json \
  --artifact examples/android/app/build/outputs/apk/debug/app-debug.apk
```

Exit codes are `0` for matching bytes, `1` for a mismatch and `2` for invalid input or a read error. Matching bytes cannot prove who built the package or which file was installed.

1. Choose **Start local review**. Exercise the app. Select QA or Design, enter an alias and record a pass or a return. A return needs a reason. Include the action, expected result and actual behavior.
2. **Export feedback** downloads the current round's decisions. Exchange this JSON privately. It includes the build identity, aliases, notes and timestamps. The anonymous Markdown handoff omits these details.
3. The coordinator opens the same report, starts a local review and chooses **Import feedback** for each file. A duplicate has no effect. A conflict or different run cancels the whole import. One return requests changes. Both roles must pass to show a local pass.

## 3. Replace and retest

After the fix, repeat step 1 with `--build 102`. Keep the workflow name, platform and ticket unchanged. The replacement must have a later start time, a new ID, a different build number and different file bytes. Open its report in the same browser and choose **Replace and retest**. Check the new file. Both roles are pending. Earlier decisions remain in read-only history, and old feedback cannot change the new build.

Local server history is specific to the browser profile and origin, including the port. Keep the same port across sessions. The coordinator should export each round before replacing it. **Clear local history** removes this workflow, ticket and platform's rounds from this browser only. A new browser has no prior history. Feedback is editable and identities are self-reported. Use your team's established release approvals.

The optional handoff time field records minutes spent checking the package identity and exchanging feedback. Leave it blank if unknown. [Compare two rounds with a baseline](team-pilot.md).

---

## 中文操作指南

**研发提测**　在已有提交的 Git 仓库中执行 `npm ci`，按 [Android 示例](../examples/android/README.md#中文说明) 准备独立模拟器。将本文第一条命令中的 `emulator-5554` 换成模拟器序列号。四个提测参数一起使用，`run` 的安装包相对路径以 YAML 所在目录为起点。平台参数仅作标记，检查内容由 YAML 决定。

所有检查通过后，CLI 记录本轮 ID、Git 提交、工作区状态、包大小和 SHA-256。缺包、空文件、检查时文件变化或 Git 提交切换都会导致失败。工作区有未提交变更时需另外核对源码。请让工作流生成本轮的包，避免读到上次的输出。重新构建前，保留本次打印的 `report.json` 和对应的安装包，经检查后通过团队私密渠道交接。

**交付离线工作台**　研发执行 `npm run workbench:offline`，通过可信渠道提供 `dist/AMW-Workbench.html`。QA 和设计可以用 Chromium 浏览器直接打开。离线版仅在当前页面暂存记录，刷新或关闭前请导出。汇总人建议运行 `npm run workbench`，用同一浏览器和端口保留多轮历史。

**QA 与设计分别验收**　选择「打开报告 → 构建验收」，打开研发提供的**同一份**报告。点击「核对安装包」在本机比较文件。已发现不匹配时，当前页面暂停记录结论。超过 128 MiB 或浏览器无法读取时，使用上面的 `verify-artifact` 命令，两个路径都相对于终端当前目录。退出码 `0` 表示内容一致，`1` 表示不一致，`2` 表示输入或读取错误。

点击「开始本机验收」，在设备上实际操作后选择角色、填写代号并记录结论。退回需说明原因，例如「从 0 开始点一次 Add one，预期 1 tap，实际 2 taps」。点击「导出反馈」，私下交给汇总人。反馈 JSON 含构建信息、代号、时间和原文，分享前请检查。匿名 Markdown 交接摘要不含这些信息。

**汇总与复验**　汇总人打开同一份报告并开始本机验收，逐个「导入反馈」。每个角色每轮只记录一次，重复导入相同意见不会重复写入。不同报告或同角色意见冲突时整份拒绝。任一方退回就需修复，两方均通过才显示「本机通过」。

修复后保持工作流名称、需求号和平台一致，改用 `--build 102` 重新生成内容不同的包。新报告的时间要更晚，运行 ID、构建号和文件指纹都要更新。在原浏览器里打开新报告，点击「换包并重新验收」。QA 与设计都回到待验收，旧反馈只在历史中保留。

**保存范围**　换包前请导出当轮反馈。用 `npm run workbench` 启动时，验收记录保存在当前浏览器配置的同一来源下，端口变化会切换存储范围。「清除此需求的本机记录」仅清除该工作流、需求和平台的本地历史，下载文件需单独处理。文件一致性、人员身份、设备实测和正式签收需要分别核验。
