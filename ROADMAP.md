# Roadmap

AMW aims to connect a mobile feature request with evidence that it works, from the first change through release monitoring.

| Stage | What a contributor should be able to demonstrate |
| --- | --- |
| Source preview | Run local commands, inspect a failed step, optionally request one repair and rerun the checks. Verify an Android interaction on an emulator. |
| Next | Run the same interaction on an iOS simulator using Xcode tools. Keep run reports comparable across platforms. |
| Review | Associate acceptance criteria with checks and attach a redacted run summary to a pull request after approval. |
| Release | Require human approval before invoking a project's release tooling. Show the build and commit being approved. |
| Monitoring | Compare a candidate with a baseline using an optional read-only provider such as Caliper APM. Surface insufficient samples and link a regression to a reproducible test. |

Only the source preview is implemented. Later stages are proposals. The CLI should remain usable without a hosted AMW service or a particular monitoring provider.
