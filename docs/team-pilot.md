# Compare two rounds of QA and design handoff

[中文操作指南](#中文操作指南) · [Build review](build-review.md) · [Data handling](../SECURITY.md#workbench-boundaries)

Measure one initial review that requested changes and one replacement that both roles accepted. Pick a comparable case handled with your existing Codex workflow. Agree on platform, scope, roles, checks and what to time before starting. Retain incomplete or unsuccessful trials in your records. Selecting only successful pairs can overstate savings.

## Collect actual effort

Start with [build review](build-review.md). On the first round, reviewers can use the standard Workbench and export individual feedback JSON files immediately. After the fix, use a new build number, new package and later report. Preserve the original report and package. Avoid repeating a review merely to fill in the worksheet.

From a DevFlow checkout, substitute the two report paths in chronological order.

```sh
npm ci
npm run pilot -- first/report.json retest/report.json
```

The command requires passing, build-bound reports for the same workflow, ticket and platform. It creates a fresh directory under `.amw/pilots/`. Open the generated pages locally in Chromium. Keep the packages separate. Only distribute trusted files through your private review channel.

| File | Who uses it | What it contains |
| --- | --- | --- |
| `Review.html` | QA and design separately | The two filtered reports, including workflow and step names. No app bytes or linked logs. |
| `Summary.html` | Coordinator | Build identities and a blank comparison. No names or times are prefilled. |

**Reviewers** can choose either build. Check the corresponding file, exercise the app, select the role and record the outcome. For a return include expected and actual behavior. Enter only active handoff minutes. Use zero for a measured zero and leave unknowns blank. If you already sent feedback on the first build, review the replacement and export its feedback only. If both decisions are in this tab, use **Export both rounds**.

**Coordinator** imports the individual or paired files in any order. The summary matches the build identity and role. A conflict rejects the entire batch. If a reviewer omitted minutes, use their actual records. Save a private draft before refreshing. Importing the draft resumes the comparison. Confirm comparable scope again after editing.

## Read the result

| Count in person-minutes for each round | Keep separate |
| --- | --- |
| Developer prepares the handoff and reconciles feedback, including clarifying retest scope. | Coding, fixing, running automated checks and the actual QA or design inspection. |
| QA and design each verify which file they received and exchange feedback. | Elapsed waiting time. Concurrent waits count once. |
| Add the three roles' active time, even if they worked concurrently. | Additional one-time DevFlow setup. Enter this separately to see first-use net savings. |

The page requires four decisions, the return and successful retest, all 16 active-time entries and a human confirmation. The difference is baseline effort minus DevFlow effort. A negative value means extra work. The first-use net also deducts additional setup. A zero baseline has no percentage. The CSV exports numbers and fixed categories, omitting report names, aliases and comments. Data stays in this tab until exported. Drafts and feedback contain private text.

A single pair measures handoff effort only. This tool cannot verify reviewer identities, timestamps or the accuracy of entries. It cannot establish general productivity gains. Keep your existing approval process.

## 中文操作指南

**选对照**　在开始前选两条同平台、同模块、相近风险和验收范围的需求。两边都使用 Codex，一边按团队原有流程交接，一边使用 DevFlow。约定每个角色的计时口径。记录未完成、反复退回和中途转人工的情况，避免只挑成功案例。

**首轮提测**　按[构建验收指南](build-review.md#中文操作指南)保存报告和对应安装包。首轮不必等待修复包，QA 和设计可以直接用普通工作台导出本轮反馈。退回时写明复现步骤、预期和实际结果。

**生成试用包**　修复后保持工作流、需求号和平台一致，更新构建号、安装包和报告。用实际路径替换上方命令里的两个 `report.json`，旧包在前。每次生成独立目录。请先检查报告中的工作流与步骤名，再通过可信渠道提供文件，安装包单独交付。

**QA 和设计**　各自在 Chromium 浏览器里打开 `Review.html`，选择构建，核对安装包后实际操作，按自己的判断记录结论。交接用时只算核对版本、询问和反馈所花的主动时间。两轮记录在同一页时可以「导出两轮反馈」。已单独交过首次意见时，只需导出复验反馈，无需重复验收。

**研发汇总**　打开 `Summary.html`，一次选择两人导出的文件。文件顺序不限，重复反馈不重复计数。构建或意见冲突时整批拒绝。补录原流程的实测数据和研发整理材料、汇总意见及确认复验范围的时间。绿色字段从反馈带入。未测项留空，实际为零才填 0。输入单位为分钟，可保留两位小数。关闭前保存草稿，下次导入即可继续。草稿包含代号、时间和反馈原文，请私下保管。

**解读结果**　两轮均收到 QA 和设计意见、首轮至少一方退回、复验双方通过、16 项人工用时齐全且确认对照可比后，页面显示各环节的人分钟差额。原流程减去 DevFlow 即为交接节省量，负数代表额外投入。机器运行、实际测试走查和等待不计入。首次净节省还要减去额外接入成本。CSV 省略姓名、需求号和原文。单组结果仅供本次交接复盘，身份、实际用时与最终签收仍由团队另行核实。
