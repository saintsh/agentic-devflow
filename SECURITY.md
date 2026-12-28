# Security

Please use [private vulnerability reporting](https://github.com/saintsh/agentic-mobile-workflow/security/advisories/new) to share a minimal reproduction, the affected commit and the environment. Remove credentials, identifiers and raw device logs. Avoid posting sensitive reports in public issues.

An AMW workflow runs local programs with your permissions. Review the workflow, dependencies and scripts before execution. Use a disposable checkout and a dedicated emulator. Keep credentials out of the environment. Codex options can modify files and send project context to a configured model service. Review diffs before accepting changes. Run reports and screenshots are local working files and can be changed by programs in that workspace.
