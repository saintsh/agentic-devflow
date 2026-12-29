# Agentic DevFlow

[![CI](https://github.com/saintsh/agentic-devflow/actions/workflows/ci.yml/badge.svg)](https://github.com/saintsh/agentic-devflow/actions/workflows/ci.yml)
[简体中文](README.zh-CN.md) · [Quick start](#quick-start) · [Web & API](examples/quickstart) · [Android](examples/android/README.md) · [Roadmap](ROADMAP.md) · [Apache-2.0](LICENSE)

**The coding agent says it fixed the bug. Did the failing test pass this time?**

Agentic DevFlow runs your project's build and test commands locally. Define the checks once in YAML. If a check fails, you can ask Codex for one fix and DevFlow will rerun the workflow from the start. The Workbench links the failure to its retest and exports a Markdown checklist for your team.

**Source preview** · macOS and Linux · Node.js 22+ · No model account or device SDK needed for the quick start

Already using AMW? Keep your `amw` command, `amw.yaml` and `.amw/` reports. You can [update your Git remote](#existing-checkouts) in place.

## Quick start

From the repository root, run the [storefront example](examples/quickstart/amw.yaml). Both checks run in Node.js without a live service.

```sh
npm ci
npm run demo
npm run workbench -- --latest-demo
```

Look for `AMW  PASS · Product links and API`. Open the local URL printed by the last command to see the results, durations and exit codes. Stop the viewer with Ctrl+C. The CLI works independently.

| Check | What it verifies |
| --- | --- |
| [Product routes](examples/quickstart/links.test.mjs) | A web URL and an app deep link open the same product. Unrecognized links are ignored. |
| [Product API](examples/quickstart/products.test.mjs) | The handler returns the requested product or HTTP 404 for a missing product. |

### Follow a failure through a retry

Run `npm run workbench` without arguments for the example below. Select **Redirect an empty cart** in attempt 01, then **Retest** to jump to the corresponding result in attempt 02. The screenshot shows a recorded simulation with a test double.

![Agentic DevFlow Workbench showing the failed empty cart check, the simulated repair and the successful retest](docs/workbench.png)

| Try it | Expected result |
| --- | --- |
| `npm run demo:failure` | The empty cart check fails on purpose. The CLI exits with code 1. |
| `npm run demo:repair` | A stand-in edits a disposable copy of the [example](examples/replay). The CLI reruns every check. No AI service is called. |
| `npm run workbench -- path/to/report.json` | Opens a snapshot of the report you specify. Use the path printed by the CLI. |

## From a coding session to QA

| Common handoff question | What DevFlow records |
| --- | --- |
| Which commands did the developer run? | The [workflow](examples/quickstart/amw.yaml) lists the commands. Each run records the order, duration and outcome of each step. |
| Did the failing check run again? | The viewer links matching checks across attempts. A successful repair command alone cannot earn a passing retry. |
| What can I share? | **Export handoff** previews a Markdown checklist with numbered steps, statuses, durations and exit codes. It omits names, logs, paths and screenshots. |
| What needs another review after a build change? | In **Review demo**, approve the QA and design tickets, then take the engineering ticket and deliver a replacement build. Earlier approvals stay in history and the new build requires review. |

The review exercise uses sample data in memory, separate from your reports. **A passing run does not establish build identity, device coverage or human approval.** These require separate evidence.

## A bug that unit tests can miss

<img src="docs/android-counter.png" align="right" width="124" alt="The Android emulator displays 1 tap">

The [Android sample](examples/android) has a counter button. Calling the increment method twice in the click listener still lets the counter unit tests and APK build pass.

DevFlow installs the debug APK on a dedicated emulator, taps **Add one** once and expects **1 tap**. A double increment fails this last step. [Reproduce the interaction](examples/android/README.md) or [inspect the checks](examples/android/amw.yaml).

<br clear="right">

## Use your own project

Run `npm link` in this checkout to put `amw` on your PATH. In a trusted project, pick a starter or write your own `amw.yaml`. Initialization never overwrites an existing file.

| Starter | What it writes |
| --- | --- |
| `amw init --template node` | Run the project's `npm test` script. |
| `amw init --template android` or `amw init` | Run Gradle unit tests and assemble the debug APK. |

For example, a project with test and build scripts can run both in order.

```yaml
name: Check and build
steps:
  - name: Tests
    run: ["npm", "test"]
  - name: Build
    run: ["npm", "run", "build"]
```

| Command | Behavior |
| --- | --- |
| `amw plan` | Validate the workflow and preview the commands. |
| `amw run` | Run checks in order, stopping on the first failure. |
| `amw run --task "Handle a failed refresh"` | Ask Codex to edit the project before running the checks. |
| `amw run --repair` | On a nonzero check exit, request one repair and restart the checks from step one. |

Use `-f path/to/amw.yaml` for a different file. Each `run` is an argument array with the executable first. Commands run from the workflow directory. Step names must be unique. Timeouts default to 600 seconds and accept 1–86400. The CLI exits with 0 for success, 1 for a failed run or 2 for input or setup errors.

## Review before running

- Each run creates `.amw/runs/<run>/` beside the YAML file. Steps can save evidence in `AMW_RUN_DIR`. Use **Open report** or drop a `report.json` into the viewer. It accepts up to 1 MiB and 2,000 entries, reads no linked logs and executes no commands. Use `AMW_PORT=0 npm run workbench` for a free port.
- Checks inherit your permissions and environment. Use trusted workflows and keep credentials and release commands out of them. Review logs and screenshots before sharing.
- Only explicit `--task` or `--repair` flags invoke Codex. They can be combined and require an authenticated Codex CLI. Codex can edit files and send project context, including up to 4,000 trailing characters of failed output, to a model service. Review the diff and tests. Timeouts, cancellations and missing executables stop the run without triggering repair.

## Existing checkouts

If your HTTPS remote is named `origin`, point it to the new repository URL. Your local directory can keep its name.

```sh
git remote set-url origin https://github.com/saintsh/agentic-devflow.git
```

[Contributing](CONTRIBUTING.md) · [Security](SECURITY.md) · [Preview notes](docs/preview.md)
