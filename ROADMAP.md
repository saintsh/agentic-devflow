# Roadmap

The table covers the standalone DevFlow CLI. The [ClientAgentOS workspace](framework/README.md) includes a separate service, original UI, task queue, verification engines and KMP example. Its device, signing and team integrations require independent configuration.

Agentic DevFlow connects code changes to repeatable checks and a reviewable record of each attempt. The CLI should stay usable without a running server, hosted account or monitoring provider.

| Stage | What a contributor can verify | State |
| --- | --- | --- |
| Local checks | Run YAML steps, request one optional repair and inspect the results. Try the [Web and API checks](examples/quickstart) or [exercise a button on an Android emulator](examples/android). | Available |
| [Existing projects](docs/onboarding.md) | Preview and generate Node.js, Android or KMP JVM checks using local project files. Select a target when several match. | Source preview |
| [Web Workbench](docs/workspace.md) | Move from the inbox to QA and design, return a sample candidate or open a completed CLI report in the task center. | Local simulation and read-only CLI results |
| Report viewer | Import a run, compare attempts and export a minimal Markdown checklist. | Source preview |
| Review exercise | Practice QA retesting, design feedback, engineering takeover and replacement builds. | In-memory simulation |
| [Build review](docs/build-review.md) | Compare one file with a run, exchange local QA and design notes and retest a replacement. | Local preview |
| [Team pilot](docs/team-pilot.md) | Package two local builds for QA and design. Compare self-reported handoff time with a similar case. | Tool available locally · human trial pending |
| [Preflight](docs/preflight.md) | Measure QA interactions and design margins together, compare the tested APK with the proposed handoff and replay the full workflow after one optional repair. | Local Android example |
| [Direct feedback retest](docs/retest.md#direct-retest) | Merge build-bound returns in memory and identify original and added checks in the Web Workbench. | Source preview |
| [Repair on measured failure](docs/retest.md#optional-repair) | Recheck a clean candidate, request one optional edit for failed measurements and compare two attempts against their artifacts. Optionally [check edited paths](docs/retest.md#review-the-changed-files). | Source preview |
| [Retest after review](docs/retest.md) | Export returns, preserve original checks, add regression coverage, reject unchanged packages and start a fresh review. | Local preview with a Git demo |
| Platform coverage | Add an iOS simulator workflow using Xcode tools and more Kotlin Multiplatform checks. Try the [standalone KMP example](framework/examples/kmp-showcase-app). The current detector covers only the default JVM test task in an existing KMP module. | Proposed |
| Verification and review | Match acceptance criteria to checks, verify independent CI evidence and attach an approved, redacted summary to a pull request. | Proposed |
| [Source packaging](CONTRIBUTING.md#prepare-a-source-preview) | Export a committed source ZIP, revision, tracked path list and checksums locally. | Local preview |
| App release | Show the commit and build awaiting human approval before invoking any project release tools. | Proposed |
| Monitoring | Compare a candidate with a baseline using an optional read-only provider. Surface insufficient samples and link regressions to reproducible checks. | Proposed |

Proposals are directions for testing. The preview does not sign off builds, publish apps or send reports to GitHub.
