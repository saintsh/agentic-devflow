# Check an APK on an emulator

This sample uses a separate Gradle project. Use a dedicated, unlocked Android emulator with an English system locale. The script installs or replaces the debug app `dev.amw.counter`, restarts it, taps a button and saves a screenshot of the screen. It leaves the app installed.

Tested with Node.js 22, JDK 17, Gradle 9.4.1, Android SDK platform 36, Build Tools 36 and an API 36 emulator. Make sure `java`, `gradle` and `adb` are on PATH and `ANDROID_HOME` points to your SDK. The first Gradle build needs dependency downloads.

From the repository root, run `npm ci`, start the emulator and find its serial with `adb devices`. Substitute that serial below.

```sh
node dist/cli.js plan -f examples/android/amw.yaml
ANDROID_SERIAL=emulator-5554 node dist/cli.js run -f examples/android/amw.yaml
```

Open `report.json` at the printed path. The same folder contains the command logs and, on success, `counter.png`. The check expects the UI to start at **0 taps** and show **1 tap** after pressing **Add one**.

## Reproduce an interaction failure

In a disposable checkout, duplicate the line `counter.increment();` inside the click listener in [MainActivity.java](app/src/main/java/dev/amw/counter/MainActivity.java). Rerun the workflow. The unit tests and APK build should still pass, and the UI check should fail. Remove the duplicate and rerun to verify the fix. To try an agent repair instead, review the [agent usage notes](../../README.md#review-before-running) and add `--repair` to the command.

## Run all six preflight checks

Use [the preflight workflow](../../docs/preflight.md) to automate the display changes, exercise both tap positions and rotation, check both system bar margins and measure the visible counter text. It saves six screenshots per completed attempt. The manual command below remains available for a single layout check.

## Check a compact landscape window

For an additional layout check, use a **disposable** API 36 emulator with visible top and bottom system bars, gesture navigation and an English locale. Configure a 640 × 240 dp landscape screen with font scale 2.0. The example below changes the selected emulator's settings. Use a fresh disposable device and remove it after this test.

```sh
export ANDROID_SERIAL=emulator-5554
adb -s "$ANDROID_SERIAL" shell wm size 480x1280
adb -s "$ANDROID_SERIAL" shell wm density 320
adb -s "$ANDROID_SERIAL" shell settings put system font_scale 2.0
adb -s "$ANDROID_SERIAL" shell wm user-rotation lock 1
AMW_CHECK_BARS=1 node dist/cli.js run -f examples/android/amw.yaml
```

Wait for the orientation change before starting the run. DevFlow saves `layout.png` and compares the title and button bounds with the visible bar frames before tapping. Negative margins, missing geometry or a different navigation edge fail this optional check. Confirm the screenshot and device configuration separately. The parser targets this emulator layout only.

## 中文说明

[六项提测前检查](../../docs/preflight.md)可以自动切换模拟器显示设置、执行两次独立点击和旋转测试，并测量上下系统栏间距和计数文字的可见像素行数。下方的手动流程仍可单独运行。

先准备一个独立、已解锁的 Android 模拟器。示例会安装或覆盖调试应用 `dev.amw.counter` 并截图。在仓库根目录执行 `npm ci`，再用 `adb devices` 查到模拟器序列号，替换上面命令中的示例编号。请确保已配置 JDK 17、Gradle 9.4.1、Android SDK 36 和 `ANDROID_HOME`。

可以在临时副本里把按钮回调中的 `counter.increment();` 重复写一次。重新运行时，单元测试和构建仍会通过，界面验收应失败。删掉多余的一行，再次运行即可验证修复。

上方横屏复验命令会改变所选模拟器的显示、旋转和字体设置。仅在全新的一次性模拟器上运行，替换序列号，测试后移除该临时设备。使用顶部状态栏和底部手势导航，等待横屏稳定再运行最后一行。检查 `layout.png` 中的标题和按钮是否避开系统栏，确认点击一次后只计一次。
