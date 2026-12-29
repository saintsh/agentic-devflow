# Security

Please use [private vulnerability reporting](https://github.com/saintsh/agentic-devflow/security/advisories/new) to share a minimal reproduction, the affected commit and the environment. Remove credentials, identifiers and raw device logs. Avoid posting sensitive reports in public issues.

An Agentic DevFlow workflow runs local programs with your permissions. Review the workflow, dependencies and scripts before execution. Use a disposable checkout. For device checks, use a dedicated emulator. Keep credentials out of the environment. Codex options can modify files and send project context to a configured model service. Review diffs before accepting changes. Run reports and screenshots are local working files and can be changed by programs in that workspace.

## Workbench boundaries

The optional Workbench serves static files on 127.0.0.1. A report supplied at startup is read once, filtered and served under a randomized local URL. Do not share that URL, proxy the server or make it reachable from an untrusted network. Stop it with Ctrl+C when done. There is no team authentication.

Files opened in the browser stay in the page. The viewer ignores log references, screenshots and extra properties. Workflow and step names can still contain sensitive information and will appear on screen. Treat the data as untrusted. The default Markdown export uses step numbers and skips user-provided names, identifiers and paths. Review the contents before copying or sharing.

The review demo is an educational exercise. It does not authenticate roles or create release approvals. For more detail see [the preview notes](docs/preview.md).
