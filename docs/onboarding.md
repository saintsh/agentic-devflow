# Set up an existing project

[中文操作指南](#中文操作指南) · [Manual workflow](../README.md#use-your-own-project) · [Build review](build-review.md)

Automatic setup is available from v0.3 onward. The [v0.2 release](https://github.com/saintsh/agentic-devflow/releases/tag/v0.2.0-preview.1) supports the manual templates.

## Preview, save, review

Run `npm ci` in the DevFlow source directory. Use `npm link` there for a shell command, or use `node /absolute/path/to/devflow/dist/cli.js` in place of `amw`. Switch to the existing project, with its normal development dependencies installed.

```sh
amw init --auto --dry-run
amw init --auto
amw plan
```

The first command prints proposed YAML. The second writes it to a new `amw.yaml`. The third validates the saved file and displays the arguments. Review the underlying scripts, dependencies and build tools before running `amw run`. No project code runs during initialization. No dependencies are installed and no model is called.

If a workflow already exists, use `amw plan` or choose another name. Detection starts beside the file passed with `-f`. Use the same file with every command. The directory must exist.

```sh
amw init --auto --dry-run -f android/checks.yaml
amw init --auto -f android/checks.yaml
amw plan -f android/checks.yaml
```

## What gets selected

| Local evidence | Generated checks | Review before running |
| --- | --- | --- |
| `package.json` scripts | Available `build`, `typecheck` and `test` scripts in that order. The standard npm placeholder is skipped. | A script may trigger hooks or make network requests. Check for watch mode or publication steps. A build alone has no test coverage. |
| Android application plugin | Unit tests and a debug APK for the detected Gradle path, for example `:mobile:testDebugUnitTest` and `:mobile:assembleDebug`. | Adjust flavors and variants. Add [device preflight](preflight.md) separately for a compatible project. |
| Kotlin Multiplatform plugin with a default `jvm()` or `jvm { … }` declaration | The module's `jvmTest` task. | Check actual tasks and source sets. This does not test native platforms or devices. |

**Node.js.** Detection uses the local `packageManager` and npm, Yarn or pnpm lockfile names. A local `pnpm-workspace.yaml` also suggests pnpm. Conflicts stop initialization. Without a marker, npm is the stated fallback. For an unmarked workspace member, use `amw init --auto --manager pnpm` or the matching manager. This selects Node explicitly. Parent directories are not searched.

**Gradle.** DevFlow reads conventional Groovy or Kotlin build files at the root and literal top-level includes from the settings file. It recognizes explicit plugin IDs and simple `libs.plugins` aliases backed by one-line entries in `gradle/libs.versions.toml`. It uses an executable `./gradlew` when present, otherwise `gradle` on PATH. It never invokes Gradle to discover tasks.

Detection uses static patterns. Use a manual workflow for arbitrary conditions, renamed targets, convention plugins or custom module locations. Check the result against your project. Dynamic projects can start with `amw init --template android` and edit the YAML. Scans are limited to 128 included modules and 1 MiB per manifest or build script. Symlinked markers and module directories are rejected.

**Multiple targets.** Use one of the listed paths, such as `amw init --auto --target :apps:phone --dry-run`. Use `:` for a root Gradle module and `node` for Node.js. Remove `--dry-run` once the selection is right. No match or an ambiguous choice exits with code 2 without creating a file.

### Conditional Android apps

In `settings.gradle.kts`, v0.4.1 recognizes this narrow pattern for an Android application. The property and module path must be literals. The top-level block contains just one include.

```kotlin
if (providers.gradleProperty("withMobile").orNull?.toBoolean() == true) {
    include(":clients:phone")
}
```

A detected JVM target stays available by default. Preview the app separately, keeping the JVM file if one exists.

```sh
amw init --auto --target :clients:phone -f android.yaml --dry-run
amw init --auto --target :clients:phone -f android.yaml
amw plan -f android.yaml
```

Both Android tasks receive `-PwithMobile=true`. Review other effects of that property before running. An app that requires a switch always needs an explicit target, even if it is the only choice. Use a manual workflow for nested or compound conditions. Gradle can report success with `NO-SOURCE` and run zero unit tests. Check the task output and add shared or device checks as needed.

## After the first run

Open the printed report in the [Workbench](build-review.md). If a tool cannot start, check its installation, permissions and PATH before retrying. A launch error does not trigger a model repair. Bind a build with `--ticket`, `--platform`, `--build` and `--artifact` to review a particular file. Use your own packaging and regression steps when appropriate. [Retest a returned build](retest.md).

## 中文操作指南

**先生成草稿。** 在 DevFlow 源码目录执行 `npm ci`。可以在这里执行 `npm link`，也可以用 `node /绝对路径/dist/cli.js` 代替 `amw`。切换到已有工程并按原流程准备依赖。

```sh
amw init --auto --dry-run
amw init --auto
amw plan
```

第一条仅打印 YAML，第二条创建新文件，第三条检查已保存的命令和参数。初始化不会调用模型、安装依赖或运行构建。检查脚本、钩子、依赖和 Gradle Wrapper 后，再在可信环境执行 `amw run`。

| 你的工程 | 自动生成的步骤 | 需要核对的内容 |
| --- | --- | --- |
| Node.js、Web 或 API | 按顺序选择已有的 `build`、`typecheck`、`test`，跳过 npm 默认占位测试 | 没有测试脚本时自行补充。检查是否会常驻、发布或访问网络 |
| Android 应用 | 按模块路径生成 Debug 单测与 APK 构建 | 自定义渠道和变体名需调整。[设备检查](preflight.md#中文说明)需另行配置 |
| KMP 默认 JVM 目标 | 对识别到的模块运行 `jvmTest` | 仅覆盖 JVM。iOS、其他原生目标和设备验收仍需单独安排 |

- **选项目和模块。** `-f android/checks.yaml` 让工具从该文件所在目录识别工程。之后的 `plan`、`run` 也要指定同一个文件。已有文件不会覆盖。多目标工程按提示加 `--target node`、`--target :app` 或 `--target :shared`。根模块路径为 `:`。
- **选包管理器。** 只根据当前目录的 `packageManager`、锁文件名与 `pnpm-workspace.yaml` 判断，不向上搜索。线索冲突会停止。没有线索时提示默认使用 npm。子包可用 `amw init --auto --manager pnpm --dry-run` 指定，支持 npm、pnpm、yarn。
- **确认 Gradle 任务。** 识别根工程和设置文件中顶层静态引入的模块，支持直接声明的插件和默认版本目录中的简单别名。优先使用可执行的 `./gradlew`，缺失时使用本机 `gradle`。其他动态配置、目录重映射和命名 JVM 目标请人工核对。最多识别 128 个引入模块，单个配置文件不超过 1 MiB，拒绝符号链接形式的标记文件和模块目录。
- **接着提测。** 根据项目补上打包与回归检查，按[构建验收指南](build-review.md#中文操作指南)将报告关联到交付文件，再做[退回复验](retest.md#中文操作指南)。工具无法启动时先核对安装、执行权限和 PATH，这类错误不会自动请求 Codex 修复。

### 带开关的 Android 模块

v0.4.1 能识别[示例中的 Kotlin 配置](#conditional-android-apps)。`settings.gradle.kts` 顶层用 `providers.gradleProperty("withMobile").orNull?.toBoolean() == true` 判断开关，花括号中只包含一次固定路径的 `include(":clients:phone")`。嵌套条件、组合条件或动态路径仍需手写工作流。

已有 JVM 目标时，默认保留原选择。可选应用即使是唯一目标也要显式指定。将模块路径替换为项目中的名称，另存一个文件，避免覆盖现有工作流。

```sh
amw init --auto --target :clients:phone -f android.yaml --dry-run
amw init --auto --target :clients:phone -f android.yaml
amw plan -f android.yaml
```

两条 Gradle 命令均会带上 `-PwithMobile=true`。执行前检查该属性是否还会启用其他构建逻辑。单测任务显示 `NO-SOURCE` 表示没有运行测试，需要单独核实共享层和设备覆盖。
