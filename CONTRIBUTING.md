# Contributing to Agentic DevFlow

Use Node.js 22 or newer on macOS or Linux. Run `npm ci`, then `npm test` and `npm run demo`. The CLI tests use a stand-in executable for Codex. They need no model credentials.

For runner changes, include a small failing case and the expected report. For Android changes, follow the [emulator guide](examples/android/README.md). State which checks you ran and which devices you used. Distinguish emulator results from hardware measurements.

Keep examples self-contained. Exclude personal paths, secrets, private app code and identifying screenshots. Report sensitive issues [privately](SECURITY.md).

## Workbench changes

The viewer is written in native JavaScript modules. It has no runtime dependencies. Use `npm run workbench` to open the recorded simulation, or `npm run workbench -- --latest-demo` after running the quick start.

- Keep report parsing, the UI and the review simulation separate. Extend `tests/workbench.test.mjs` for new states or report fields.
- Browser tests have a separate lockfile. After the root `npm ci`, run the following from the repository root. The browser install step may require OS packages on Linux.

```sh
npm ci --prefix tests/browser
npm run browser --prefix tests/browser
npm test --prefix tests/browser
```

Use the included synthetic sample for screenshots. Check English and Chinese, narrow and wide displays, and the exported Markdown. Browser tests never require a real agent or device.
