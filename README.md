# Agentic Mobile Workflow (AMW)

[![CI](https://github.com/saintsh/agentic-mobile-workflow/actions/workflows/ci.yml/badge.svg)](https://github.com/saintsh/agentic-mobile-workflow/actions/workflows/ci.yml)
[![License](https://img.shields.io/badge/license-Apache--2.0-2456ae)](LICENSE)
[简体中文](README.zh-CN.md)

**Give a coding agent a mobile task and check the result on a device.** AMW runs a sequence of commands you define in YAML. You can ask Codex to implement a change or repair a failed check once. The check results determine whether the run passes.

<img src="docs/android-counter.png" align="right" width="148" alt="Android emulator after a successful tap, showing 1 tap">

## See a tap that a unit test can miss

The [Android example](examples/android) checks a small counter. Suppose its button calls the increment method twice. The counter's unit tests still pass. Gradle still produces an APK.

AMW installs the APK on an emulator, finds **Add one**, taps it and checks for **1 tap**. A double increment fails the workflow. With `--repair`, AMW can ask Codex to fix the bug and run all three checks again.

[Run the Android example](examples/android/README.md) · [Inspect its checks](examples/android/amw.yaml)

<br clear="right">

## Try the CLI without an Android SDK

Use Node.js 22 or newer on macOS or Linux. This source preview runs locally. The quickstart checks a mobile deep-link handler and needs no agent account.

```sh
git clone https://github.com/saintsh/agentic-mobile-workflow.git
cd agentic-mobile-workflow
npm ci
npm run amw -- plan -f examples/quickstart/amw.yaml
npm run demo
```

The last command should print `AMW  PASS · Mobile deep links`. Open the printed report path to see the status, duration, exit code and log for each check. Each run gets its own directory under `.amw/runs/` beside the workflow.

## Use your own app

After building AMW, run `npm link` from this checkout if you want an `amw` command on your PATH. Then change to your Android repository and run `amw init`. It creates an editable starter and refuses to overwrite an existing file.

```yaml
name: Android debug
steps:
  - name: Unit tests
    run: ["./gradlew", ":app:testDebugUnitTest"]
  - name: Build APK
    run: ["./gradlew", ":app:assembleDebug"]
    timeout: 600
```

| Command | Behavior |
| --- | --- |
| `amw plan` | Validate the whole file and print commands without executing them. |
| `amw run` | Run checks in order. Stop on the first failure. |
| `amw run --task "Handle a failed refresh"` | Ask Codex to edit the project, then run the checks. |
| `amw run --repair` | On a nonzero check exit, allow one Codex repair and restart from step one. |

Combine `--task` and `--repair` to use both. Agent commands need an authenticated Codex CLI on PATH and a trusted Git checkout. Timeouts, cancellations and missing executables stop the run without repair.

Each `run` is an argument array with the executable first. AMW spawns it directly from the workflow directory. Step names must be unique. Timeouts are in seconds, default to 600 and range from 1 to 86400. Steps can write screenshots and other files to `AMW_RUN_DIR`. The CLI exits with 0 for success, 1 for a failed run and 2 for input or setup errors.

## Review before running

- Only execute trusted workflows. Checks run with your user permissions and inherited environment. Keep signing and production credentials out of the environment.
- AMW only invokes Codex with explicit agent flags. It requests workspace write access and sends task text or failure details including up to 4,000 trailing output characters. Codex may read project files and use your configured service. Review the resulting diff, including any changes to tests.
- Use repeatable checks. A retry can execute each command twice. Keep publishing and deployment outside the workflow. Run directories may contain sensitive logs or screenshots. Review files before sharing them.

## Project status

This preview covers local checks, an Android example and a Codex CLI adapter. CI tests the adapter with a stand-in executable, builds the sample and runs its unit tests. The emulator check runs separately. iOS templates, approval steps and production monitoring are [planned](ROADMAP.md).

[Contributing](CONTRIBUTING.md) · [Security](SECURITY.md) · [Apache License 2.0](LICENSE)
