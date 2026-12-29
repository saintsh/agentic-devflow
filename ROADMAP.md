# Roadmap

AMW connects a mobile change to repeatable checks. The CLI should stay usable without a running server, hosted account or monitoring provider.

| Stage | What a contributor can verify | State |
| --- | --- | --- |
| Local checks | Plan and run YAML steps, request one optional repair, inspect the exit codes and exercise an Android button on an emulator. | Available |
| Local Workbench | Import a run, compare attempts and export a minimal Markdown checklist. | Source preview |
| Review exercise | Practice QA retesting, design feedback, engineering takeover and replacement builds. | In-memory simulation |
| Build identity | Associate reports with a source revision, target platform and build identifier. Test a real return, rebuild and renewed review. | Proposed |
| Platform coverage | Add an iOS simulator workflow using Xcode tools and a self-contained Kotlin Multiplatform example. | Proposed |
| Verification and review | Match acceptance criteria to checks, verify independent CI evidence and attach an approved, redacted summary to a pull request. | Proposed |
| Release | Show the commit and build awaiting human approval before invoking any project release tools. | Proposed |
| Monitoring | Compare a candidate with a baseline using an optional read-only provider. Surface insufficient samples and link regressions to reproducible checks. | Proposed |

Proposals are directions for testing. The preview does not sign off builds, publish apps or send reports to GitHub.
