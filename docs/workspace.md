# Web Workbench

[Quick start](../README.md#quick-start) · [中文操作指南](#中文操作指南)

From the source checkout or extracted archive, install with `npm ci`. The first `npm start` installs Web dependencies using the lockfile in `apps/web-workbench` and builds the Chinese ClientAgentOS interface. Subsequent starts rebuild it. The CLI works without the Web install. Use Ctrl+C to stop the current mode before starting another.

| Command | Entry and behavior |
| --- | --- |
| `npm start` | Open the inbox with synthetic cases. Switch roles, confirm a draft, return an item and check that a replacement needs fresh decisions. |
| `npm start -- --port 4311` | Same rehearsal on a different loopback port if 4310 is occupied. |
| `npm start -- --retest-demo` | Create a fresh sample project, run checks for #101 and #102, then serve that exact read-only result. Search for `本轮新增`. |
| `npm run demo` then `npm start -- --latest-demo` | Run real local Web and API tests. Follow the printed URL into the task center. |
| `npm start -- --report path/to/report.json` | Inspect one completed CLI run. Reopen after a rerun. The server rejects writes and incomplete reports. |
| `npm run workbench -- --latest-demo` | Open the separate bilingual report viewer. Use that viewer for step comparisons, Markdown exports and [build review](build-review.md). |

**Limits.** Rehearsal state is shared by local tabs until the process stops. Drafts and preferences may persist in the browser. Use sample text only. A role switch does not verify identity. The demo has no live driver, mobile project, device, team store or deployment credentials. Some settings and actions require those integrations and are unavailable. Release and insights examples are synthetic even when a CLI report is open. Only the imported task data reflects that run. The server serves no step logs. Keep the local port private and follow the [data handling guidance](../SECURITY.md#workbench-boundaries).

## 中文操作指南

在源码目录执行 `npm ci`。首次 `npm start` 按 `apps/web-workbench` 下的锁文件安装前端依赖并构建中文工作台。仅使用 CLI 时无需安装前端。切换模式前按 Ctrl+C 停止当前服务。

| 想做的事 | 操作 |
| --- | --- |
| 演练交接 | `npm start` 后打开收件箱。按[快速开始](../README.zh-CN.md#快速开始)依次操作 BUG-201 和 UI-101。端口占用时使用 `npm start -- --port 4311`。 |
| 查看换包复验 | 执行 `npm start -- --retest-demo`，在临时工程里检查 #101 和 #102。只读加载刚生成的报告，搜索「本轮新增」。 |
| 核对真实检查 | 执行 `npm run demo`，再执行 `npm start -- --latest-demo`。按终端地址打开任务中心，查看步骤、耗时和状态。 |
| 查看指定报告 | `npm start -- --report path/to/report.json` 只读加载一个已结束的运行。重跑后需重新启动。 |
| 交付复验材料 | 使用独立的双语报告阅读器 `npm run workbench -- --latest-demo`，查看两次尝试、导出清单或执行[构建验收](build-review.md#中文操作指南)。 |

**边界。** 演练数据由本机标签页共享，重启服务后重置。浏览器可能保留草稿和偏好，请只输入示例内容。角色切换不验证身份。真实驱动、移动工程、设备、团队存储和生产发布均未接入，依赖这些能力的部分设置和操作不可用。加载 CLI 报告后，只有导入的任务数据来自该次运行，发布和洞察页仍使用合成样例。服务不提供步骤日志。请勿转发本机端口，使用后按需清除浏览器站点数据。
