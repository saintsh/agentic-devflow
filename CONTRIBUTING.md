# Contributing to AMW

Use Node.js 22 or newer on macOS or Linux. Run `npm ci`, then `npm test` and `npm run demo`. The CLI tests use a stand-in executable for Codex. They need no model credentials.

For runner changes, include a small failing case and the expected report. For Android changes, follow the [emulator guide](examples/android/README.md). State which checks you ran and which devices you used. Distinguish emulator results from hardware measurements.

Keep examples self-contained. Exclude personal paths, secrets, private app code and identifying screenshots. Report sensitive issues [privately](SECURITY.md).
