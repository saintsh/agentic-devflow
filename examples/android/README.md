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

## 中文说明

先准备一个独立、已解锁的 Android 模拟器。示例会安装或覆盖调试应用 `dev.amw.counter` 并截图。在仓库根目录执行 `npm ci`，再用 `adb devices` 查到模拟器序列号，替换上面命令中的示例编号。请确保已配置 JDK 17、Gradle 9.4.1、Android SDK 36 和 `ANDROID_HOME`。

可以在临时副本里把按钮回调中的 `counter.increment();` 重复写一次。重新运行时，单元测试和构建仍会通过，界面验收应失败。删掉多余的一行，再次运行即可验证修复。
