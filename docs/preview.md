# Agentic DevFlow · Preview notes

**Source preview** · [Quick start](../README.md#quick-start) · [中文](../README.zh-CN.md#快速开始)

## What's included

- A local Workbench for the existing CLI report, with English and simplified Chinese controls.
- A reproducible failed check, a repair simulation using a disposable copy, and a link from the failure to the matching retry.
- A Markdown handoff with a manual review checklist and no free-text labels from the run.
- A separate, in-memory checkout exercise for QA, design and engineering. Replacing a build invalidates earlier approvals.

The [first preview](https://github.com/saintsh/agentic-devflow/releases/tag/v0.1.0-preview.1) was released as AMW. Existing `amw` commands, `amw.yaml` workflows and `.amw/runs/` reports still work. You can read the JSON reports directly without the viewer.

## Which result am I looking at?

| Input | Interpretation |
| --- | --- |
| `npm run demo` followed by `npm run workbench -- --latest-demo` | Snapshot of the latest local run in the quick-start example. |
| `npm run workbench` | Recorded simulation of the [checkout fixture](../examples/replay). No supported claim about a model or device. |
| A report opened by path, picker or drop | Local JSON, potentially modified by a user or a command. The viewer checks structure and sequence. |
| Review demo | Separate local state. Changes disappear on refresh and never update a report. |

The viewer groups steps by attempt and matches repeated checks by name and position. A retry must reach the original failure and the CLI must report success before the viewer shows a passing retry. This does not verify a workflow file or prove two commands were identical. Time is the sum of recorded step durations, excluding orchestration overhead.

Run `npm run demo:failure` to see the expected exit code of 1. Run `npm run demo:repair` to exercise a deterministic fix. The replay creates a new directory under `examples/replay/.amw/`. It exposes only Node and a test double on the child PATH. The original example remains unchanged. The real `--repair` option requires a separately authorized Codex CLI.

## Limits

The viewer reads a snapshot at open time. Reopen the file after a run finishes. No build identity, verified signatures, device identities or human approvals are inferred. There is no remote storage, deployment step, npm publication or required AI service in the quick start. Keep local URLs and raw reports private.

See [Security](../SECURITY.md), [Contributing](../CONTRIBUTING.md) and the [roadmap](../ROADMAP.md).
