# Agentic Mobile Workflow (AMW)

[![CI](https://github.com/saintsh/agentic-mobile-workflow/actions/workflows/ci.yml/badge.svg)](https://github.com/saintsh/agentic-mobile-workflow/actions/workflows/ci.yml)
[简体中文](README.zh-CN.md) · [Quick start](#quick-start) · [Android example](examples/android/README.md) · [Roadmap](ROADMAP.md) · [Apache-2.0](LICENSE)

**Run mobile checks locally. See what failed and whether the same check passed after a fix.**

AMW runs build and test commands from a YAML file. You can ask Codex to implement a task or repair one failed check. The optional Workbench shows each attempt side by side with its result and prepares a Markdown handoff for QA.

**Source preview** · macOS and Linux · Node.js 22+ · No model account or Android SDK needed for the quick start

## Quick start

From a checkout of this repository, run these commands.

```sh
npm ci
npm run demo
npm run workbench -- --latest-demo
```

Look for `AMW  PASS · Mobile deep links`. Open the local URL printed by the last command. You'll see the two checks you just ran, with their durations and exit codes. Stop the server with Ctrl+C. The CLI works independently.

### Follow a failure through a retry

Run `npm run workbench` without arguments for the example below. Select **Redirect an empty cart** in attempt 01, then **Retest** to jump to the corresponding result in attempt 02. The screenshot shows a recorded simulation with a test double.

![AMW Workbench showing the failed empty cart check, the simulated repair and the successful retest](docs/workbench.png)

| Try it | Expected result |
| --- | --- |
| `npm run demo:failure` | The empty cart check fails on purpose. The CLI exits with code 1. |
| `npm run demo:repair` | A stand-in edits a disposable copy of the [example](examples/replay). The CLI reruns every check. No AI service is called. |
| `npm run workbench -- path/to/report.json` | Opens a snapshot of the report you specify. Use the path printed by the CLI. |

## From a coding session to QA

| Common handoff question | What AMW records |
| --- | --- |
| Which commands did the developer run? | The [workflow](examples/quickstart/amw.yaml) lists the commands. Each run records the order, duration and outcome of each step. |
| Did the failing check run again? | The viewer links matching checks across attempts. A successful repair command alone cannot earn a passing retry. |
| What can I share? | **Export handoff** previews a Markdown checklist with numbered steps, statuses, durations and exit codes. It omits names, logs, paths and screenshots. |
| What needs another review after a build change? | In **Review demo**, approve the QA and design tickets, then take the engineering ticket and deliver a replacement build. Earlier approvals stay in history and the new build requires review. |

The review exercise uses sample data in memory, separate from your reports. **A passing run does not establish build identity, device coverage or human approval.** These require separate evidence.

## A bug that unit tests can miss

<img src="docs/android-counter.png" align="right" width="124" alt="The Android emulator displays 1 tap">

The [Android sample](examples/android) has a counter button. Calling the increment method twice in the click listener still lets the counter unit tests and APK build pass.

AMW installs the debug APK on a dedicated emulator, taps **Add one** once and expects **1 tap**. A double increment fails this last step. [Reproduce the interaction](examples/android/README.md) or [inspect the checks](examples/android/amw.yaml).

<br clear="right">

## Use your own app

Run `npm link` in this checkout to make `amw` available on your PATH. In a trusted app repository, `amw init` creates a starter file and refuses to overwrite existing work.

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
| `amw plan` | Validate the workflow and preview the commands. |
| `amw run` | Run checks in order, stopping on the first failure. |
| `amw run --task "Handle a failed refresh"` | Ask Codex to edit the project before running the checks. |
| `amw run --repair` | On a nonzero check exit, request one repair and restart the checks from step one. |

Use `-f path/to/amw.yaml` for a different file. Each `run` is an argument array with the executable first. Commands run from the workflow directory. Step names must be unique. Timeouts default to 600 seconds and accept 1–86400. The CLI exits with 0 for success, 1 for a failed run or 2 for input or setup errors.

### Local reports and safety

- Each run creates `.amw/runs/<run>/` beside the YAML file. Steps can save evidence in `AMW_RUN_DIR`. Use **Open report** or drop a `report.json` into the viewer. It accepts up to 1 MiB and 2,000 entries, reads no linked logs and executes no commands. Use `AMW_PORT=0 npm run workbench` for a free port.
- Checks inherit your permissions and environment. Use trusted workflows and keep credentials and release commands out of them. Review logs and screenshots before sharing.
- Only explicit `--task` or `--repair` flags invoke Codex. They can be combined and require an authenticated Codex CLI. Codex can edit files and send project context, including up to 4,000 trailing characters of failed output, to a model service. Review the diff and tests. Timeouts, cancellations and missing executables stop the run without triggering repair.

[Contributing](CONTRIBUTING.md) · [Security](SECURITY.md) · [Preview notes](docs/preview.md)
