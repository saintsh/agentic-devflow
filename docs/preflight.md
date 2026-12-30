# Preflight checks · 提测前检查

[中文说明](#中文说明) · [Android workflow](../examples/android/preflight.yaml) · [Android adapter](../examples/android/preflight.mjs)

## Reproduce the Android check

From a trusted Git checkout run `npm ci`. Follow the [Android setup](../examples/android/README.md). Use a dedicated, unlocked API 36 emulator with English, gesture navigation and visible horizontal system bars. Choose its serial from `adb devices`. Keep the emulator idle while this runs.

```sh
node dist/cli.js plan -f examples/android/preflight.yaml
ANDROID_SERIAL=emulator-5554 npm run preflight:android -- \
  --ticket TAP-43 --platform android --build 203 \
  --artifact app/build/outputs/apk/debug/app-debug.apk
```

The adapter installs or replaces `dev.amw.counter` from the Gradle output and leaves it installed. It temporarily changes size, density, font scale and rotation, then attempts to restore them. Discard the test device or inspect its settings if interrupted. The example targets one single-APK app in a 640 × 240 dp landscape window at 200% font. Other apps, split APKs, devices or locales require a suitable adapter.

| Check | Pass condition | 通过条件 |
| --- | --- | --- |
| `qa.tap` | One center tap changes 0 to 1 | 点按钮中心，计数从 0 变为 1 |
| `qa.edge` | Relaunch, tap 16 px above the bottom, expect 0 to 1 | 重启后点距按钮下沿 16 px 的位置，计数从 0 变为 1 |
| `qa.rotation` | The count survives portrait and return to landscape | 横屏转竖屏再转回，计数不变 |
| `design.title` | Title top ≥ status bar bottom | 标题上沿不侵入状态栏 |
| `design.button` | Button bottom ≤ navigation bar top | 按钮下沿不侵入导航栏 |
| `design.counter_text` | At least 95 rows of light counter text in landscape, both initially and after rotation | 初始横屏和旋转返回后，浅色计数文字均占至少 95 行像素 |

This sample uses a fixed 1280 × 480 frame at 320 dpi. On the reference API 36 emulator, the 52 sp counter fills 105 and 104 pixel rows. A compact 26 sp version fits between the bars but fills only 66 and 65. The example allows roughly 10% variation. For each state, it reads an extra raw RGBA/RGBX frame and counts rows with at least four near-white pixels (all RGB channels ≥ 220) inside the counter's UI bounds. Unsupported frames or no measurable text stop the run. Calibrate for your own font, colors and device. This heuristic cannot certify accessibility or infer the actual font size.

Open the printed `report.json` in Workbench or run `npm run workbench:offline -- path/to/report.json`. This writes a separate, private HTML snapshot in `.amw/`. It includes measurements and labels. Screenshots and logs stay beside the run. The regular offline demo still works without a report path. Passing these rules does not grant human approval or establish visual quality across devices.

## Connect your test runner

Add `gate` only to the last step. DevFlow still stops on an earlier failure. Have the final program collect all independent observations in one attempt.

```yaml
name: Checkout preflight
steps:
  - name: Build and test
    run: ["./gradlew", "testDebugUnitTest", "assembleDebug"]
  - name: Confirm checkout
    run: [node, check-checkout.mjs]
    gate: [qa.pay, design.footer]
```

Write a regular UTF-8 JSON file at `$AMW_GATE_DIR/result.json`, up to 64 KiB. Give each declared ID one result. Declare 1–32 distinct IDs matching `^(qa|design)\.[a-z][a-z0-9_-]{0,47}$`. Use a nonempty, single-line `detail` of at most 240 UTF-16 code units. Keep secrets and instructions out of measurements.

```json
{
  "format": "amw.gate.v1",
  "checks": [
    { "id": "qa.pay", "status": "passed", "detail": "One tap opened payment" },
    { "id": "design.footer", "status": "failed", "detail": "Bottom margin -8 px, minimum 0" }
  ]
}
```

This example exits 1 without build metadata. For [build review](build-review.md), include top-level `sha256` with the actual tested file's 64 lowercase hex digits. `AMW_GATE_ARTIFACT` names the proposed handoff file. Obtain the digest independently from what you tested. The Android example reads the installed base APK before and after interaction. DevFlow compares the proposed file twice, during collection and build recording. A mismatch blocks handoff.

| Adapter exit | Meaning | Result |
| --- | --- | --- |
| 0 | All declared checks passed | Continue to any artifact inspection |
| 1 | One or more declared checks failed, full evidence available | Stop or request the single optional repair |
| Other, timeout or cancellation | Execution unavailable | Stop and inspect the setup |
| Any inconsistent or missing measurement | Evidence unavailable | Stop and inspect the adapter |

No agent runs by default. For a gated workflow, `--repair` requests at most one repair for a measured app failure. Only failed IDs and measurements are included as failure data. The agent can still read project files. Check its diff and test integrity. A successful repair command restarts **every step**. Output directories `gate-1/` and `gate-2/` keep attempts separate. Unavailable devices, incomplete evidence, earlier build failures and artifact errors cannot trigger repair in this mode. Ungated workflows retain the ordinary repair behavior.

## 中文说明

先在可信 Git 工作副本执行 `npm ci`，按[环境说明](../examples/android/README.md)准备 Android SDK、JDK 17、Gradle 和独立的 API 36 模拟器。解锁，切换到英文和手势导航，保证上下系统栏可见。用 `adb devices` 查到序列号，替换本文开头命令中的示例值。

工作流依次执行单元测试、构建和设备检查。设备检查会安装或覆盖 `dev.amw.counter`，将横屏设为 640 × 240 dp，字体放大到 200%。脚本会尝试恢复分辨率、密度、字号和旋转，保留调试应用。若意外中断，请检查设置或弃用这台临时模拟器。示例只覆盖表中的六项规则，其他应用、语言、分包安装和设备需适配脚本。人工验收仍由团队完成。

**如何判断文字过小**。在固定的 1280 × 480、320 dpi 环境中，52 sp 的计数文字在初始横屏和旋转返回后分别占 105、104 行。缩至 26 sp 后按钮仍可见，但文字只占 66、65 行。示例保留约 10% 的浮动空间，将下限定为 95 行。脚本额外读取两帧 RGBA 或 RGBX 原始画面，在计数控件边界内统计含至少 4 个近白像素的行数，RGB 各通道均须达到 220。画面格式不支持或无法定位浅色文字时，停止运行。此方法不能推断精确字号或代替无障碍评审，换字体、配色或设备需重新校准。

**接入自己的项目**时，在 YAML 最后一步声明 `gate`。参考上方示例，让测试程序一次收齐各项结果，写入 `$AMW_GATE_DIR/result.json`。文件上限 64 KiB，声明 1 至 32 个互不重复的 `qa.` 或 `design.` 检查 ID，每个 ID 恰好返回一次。`detail` 为非空单行，最多 240 个 UTF-16 码元，避免敏感信息。

- 全部通过返回 0，结果齐全但存在缺陷返回 1。环境异常请返回其他退出码。漏项、矛盾、命令异常和构建失败都阻止交付。
- 绑定构建时，在结果顶层写入实际测试文件的 `sha256`，即 64 位小写十六进制摘要。`AMW_GATE_ARTIFACT` 指向准备交付的文件。示例直接读取设备上安装的 APK 做独立比对。指纹不一致时不会生成构建记录。
- 默认不调用模型。加上 `--repair` 后，只有结果完整且确认存在应用缺陷才请求一次修复。失败信息只包含未通过的检查项和测量值。代理仍有权限读取项目文件，请复核代码和测试改动。修复命令成功后从第一步重跑。
- 每轮六张截图和测量结果分别保存在报告旁的 `gate-1/`、`gate-2/`。执行 `npm run workbench:offline -- 报告路径/report.json` 会在 `.amw/` 下生成独立 HTML，保留名称和测量信息。分享前检查内容，截图和日志需单独处理。
