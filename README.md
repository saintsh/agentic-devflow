# Agentic DevFlow

[![CI](https://github.com/saintsh/agentic-devflow/actions/workflows/ci.yml/badge.svg)](https://github.com/saintsh/agentic-devflow/actions/workflows/ci.yml)
[简体中文](README.zh-CN.md) · [Quick start](#quick-start) · [Use your own project](#use-your-own-project) · [Preview notes](docs/preview.md) · [Apache-2.0](LICENSE)

**Run your project's checks after a fix and show QA which build passed.**

Agentic DevFlow runs local checks from YAML, can ask Codex for one repair and repeats the original checks. Try the handoff in the Web Workbench, then run checks on your own project with the CLI.

**v0.4.0-dev.1** · Development checkout for macOS and Linux · Node.js 22+ and Git · [Published preview](https://github.com/saintsh/agentic-devflow/releases/tag/v0.3.0-preview.1)

## Quick start

From the source directory, start the Web Workbench.

```sh
npm ci
npm start
```

Open [the inbox](http://127.0.0.1:4310/inbox) or the address printed in the terminal. The first start installs the optional Web dependencies. The interface is in Chinese and retains the **ClientAgentOS** name.

1. Open **BUG-201**. Choose **复测通过并关闭** and confirm with **确认关闭**.
2. In the inbox, open **UI-101**, choose **退回并自动修复** and enter a design comment.
3. Return to the inbox. **BUG-201** needs a fresh QA decision because the simulated candidate changed.

![Web Workbench inbox with role filters and sample QA and design items](docs/workspace.png)

The rehearsal uses synthetic data and in-memory state. It runs no model, device or deployment. Press Ctrl+C to stop. For real results, run `npm run demo` followed by `npm start -- --latest-demo` to inspect the steps as read-only tasks. [Modes, data handling and limits](docs/workspace.md)

### Retest a replacement build with the CLI

Run the [retest demo](examples/retest/demo.mjs) to try real checks with scripted feedback in the separate report viewer.

```sh
npm run demo:retest
```

Run the command printed next to `Tasks` to compare original and added checks in the Web Workbench. For the separate offline report viewer, open the printed `Workbench.html` path in Chromium. The demo uses a disposable Git project.

1. **Build #101** passes the syntax and full-cart checks. Simulated QA finds that an empty cart goes to checkout.
2. **Build #102** includes a known fix and a new regression test. DevFlow runs both original checks, the new test and a file identity check.
3. Select **Empty cart regression** to inspect the result, then **Build review** to see what still needs a human decision.

[Report viewer showing the simulated QA return, the replacement build and the passing empty-cart regression](docs/retest.png)

### Retest directly from QA or design feedback

With the [linked CLI](docs/onboarding.md), run `amw plan --report first/report.json --feedback qa.json --feedback design.json` from a project with an `amw.yaml`. One feedback file is enough if it includes a return. Review the private notes, original steps and additional checks before [running the replacement](docs/retest.md#direct-retest). This option is available in the development checkout.

For a [measured retest](docs/retest.md#optional-repair), add `--repair` to `run` on a clean checkout with a final gate. A confirmed failure can trigger one Codex edit and a full rerun. The [Android example](docs/preflight.md) checks that fixing button overlap also preserves readable counter text.

### Try another workflow

After `npm ci`, choose the path that fits your project.

| Goal | Command | What to look for |
| --- | --- | --- |
| Check [Web and API behavior](examples/quickstart) | `npm run demo` | Web and app links resolve to the same product. The API returns product data or HTTP 404. Both tests run locally. |
| Inspect that run in the report viewer | `npm run workbench -- --latest-demo` | Open the printed local URL. Stop the server with Ctrl+C. |
| See a predictable failure | `npm run demo:failure` | The empty-cart check deliberately exits with code 1. |
| Watch an automatic retry | `npm run demo:repair` | A stand-in edits a disposable copy. The CLI reruns all checks. No model is used. |
| Explore the [recorded retry](docs/workbench.png) | `npm run workbench` | Select the failed check, then **Retest** to jump to its second attempt. |

## From a code change to a reviewed build

| Team question | What DevFlow does |
| --- | --- |
| Did the fix pass the failing test? | Links the failure to the matching retry. A repair command alone cannot produce a passing retest. |
| Can QA reproduce the handoff? | Exports a Markdown checklist with numbered steps, timings and exit codes. It omits names, logs, paths and screenshots. |
| Is this the file we tested? | [Build review](docs/build-review.md) records Git state, ticket, platform, build number and file digest. Reviewers can compare their file locally. |
| What did QA or design send back? | [Retest requests](docs/retest.md) include returned observations and the original check list. The CLI checks for missing steps and rejects a replacement with identical bytes. |
| How much time does handoff take? | [Team pilot](docs/team-pilot.md) compares recorded hands-on minutes across two rounds with a comparable baseline. Waiting and setup are separate. |

### Try build review without an Android SDK

In a Git checkout with a commit, use the example source file as the artifact.

```sh
node dist/cli.js run -f examples/quickstart/amw.yaml \
  --ticket LINKS-42 --platform web --build 101 --artifact links.mjs
npm run workbench -- --latest-demo
```

In **Build review → Compare file**, select `examples/quickstart/links.mjs`. Start a local review, record a return and choose **Export retest request**. On the replacement, QA and design review again. The file digest checks bytes. Human identity, device coverage and release approval still need independent confirmation.

Reviewers can work offline without Node.js. Generate `dist/AMW-Workbench.html` with `npm run workbench:offline`. Send the viewer and selected report privately. Offline decisions live only in the tab, so export them before closing it. [Review and exchange feedback](docs/build-review.md).

### Android preflight

A counter can respond to taps while its button overlaps the navigation bar. The [Android workflow](docs/preflight.md) exercises center and lower-edge taps, rotation and two system bar margins. It compares the installed APK with the proposed handoff file.

Follow the [Android setup](examples/android/README.md) first. Replace the serial with a dedicated, unlocked API 36 emulator using English and gesture navigation. The example replaces the sample app and temporarily changes display settings.

```sh
ANDROID_SERIAL=emulator-5554 npm run preflight:android -- \
  --ticket TAP-43 --platform android --build 203 \
  --artifact app/build/outputs/apk/debug/app-debug.apk
```

## Use your own project

After `npm ci`, run `npm link` in this checkout to put `amw` on your PATH. In an existing project, preview the checks first. Detection reads local manifests without running scripts or installing dependencies.

```sh
amw --version
amw init --auto --dry-run
amw init --auto
amw plan
```

Review the YAML and the scripts it calls, then run the checks in a trusted checkout with its dependencies installed.

```sh
amw run
```

[Automatic setup](docs/onboarding.md) recognizes Node.js scripts, Android application modules and the default Kotlin Multiplatform JVM test task. Multiple targets require a choice such as `--target :app`. Existing files are never overwritten.

The [published v0.2 preview](https://github.com/saintsh/agentic-devflow/releases/tag/v0.2.0-preview.1) uses manual templates. They still work in this checkout. Use `amw init --template node` for `npm test` or `amw init` for the Android starter. You can also write your own `amw.yaml`.

```yaml
name: Check and build
steps:
  - name: Tests
    run: ["npm", "test"]
  - name: Build
    run: ["npm", "run", "build"]
```

Use `-f path/to/amw.yaml` to select another file. Commands and build artifact paths are relative to its directory. [CLI options, compatibility and limits](docs/preview.md).

## Review before running

- Commands inherit local permissions and environment variables. Inspect workflows, scripts and dependencies. Keep credentials and release commands separate.
- The default run stops at the first failed step. `--task`, `--repair` and `--fix-feedback` can invoke Codex, edit files and send project context to a model service. Inspect all input and review the resulting diff.
- Run files live in `.amw/runs/` next to the YAML. Reports, screenshots, feedback and offline pages can contain private information. [Data handling](SECURITY.md#workbench-boundaries).

## Existing checkouts

The former AMW command `amw`, configuration `amw.yaml`, environment variables and existing reports remain compatible. If your HTTPS remote is named `origin`, update it in place.

```sh
git remote set-url origin https://github.com/saintsh/agentic-devflow.git
```

[Contributing](CONTRIBUTING.md) · [Security](SECURITY.md) · [Roadmap](ROADMAP.md) · [Preview notes](docs/preview.md)
