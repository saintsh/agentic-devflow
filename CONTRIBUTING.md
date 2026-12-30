# Contributing to Agentic DevFlow

Use Node.js 22 or newer on macOS or Linux. Run `npm ci`, then `npm test` and `npm run demo`. The CLI tests use a stand-in executable for Codex. They need no model credentials.

For runner changes, include a small failing case and the expected report. For Android changes, follow the [emulator guide](examples/android/README.md). State which checks you ran and which devices you used. Distinguish emulator results from hardware measurements.

Keep examples self-contained. Exclude personal paths, secrets, private app code and identifying screenshots. Report sensitive issues [privately](SECURITY.md).

For [project detection](docs/onboarding.md) changes, add a temporary project in `tests/init.test.mjs`. Verify the exact commands and include a nearby case the detector should decline. Initialization must not evaluate build files or launch project code. Keep the manual templates and the default Android behavior compatible.

## Workbench changes

The Web Workbench starts at [App.tsx](apps/web-workbench/src/App.tsx). Keep its existing routes, five navigation groups, role and search state, return paths, shortcuts, layout and narrow-screen behavior. Propose visual or interaction changes separately, with before and after screenshots. Run `npm start` to check the inbox with synthetic data.

The separate report viewer is written in native JavaScript modules. It has no runtime dependencies. Use `npm run workbench` to open the recorded simulation, or `npm run workbench -- --latest-demo` after running the quick start.

- Keep report parsing, the UI and the review simulation separate. Extend `tests/workbench.test.mjs` for new states or report fields.
- Browser tests have a separate lockfile. After the root `npm ci`, run the following from the repository root. The browser install step may require OS packages on Linux.

```sh
npm ci --prefix tests/browser
npm run browser --prefix tests/browser
npm test --prefix tests/browser
npm run prestart
npm run test:workspace
```

Use the included synthetic sample for screenshots. Check both viewport sizes in the Web Workbench. Check English, Chinese and the exported Markdown in the report viewer. Browser tests never require a real agent or device.

## Prepare a source preview

Use a clean Git checkout with the candidate already committed. Run the tests above, then `npm run demo:retest` and `npm run preview:pack`. The packaging command checks the package and lockfile versions and rejects tracked edits, nonregular entries and common local output names. It writes a ZIP from the exact local HEAD, `SOURCE.json` with the revision and tracked paths, and `SHA256SUMS` under a new `.amw/previews/` directory. No tag or remote is changed.

Inspect all tracked content, the proposed public commit history and screenshots. Filename checks cannot find secrets in source text. Verify the checksums in the output directory with `shasum -a 256 -c SHA256SUMS` on macOS or `sha256sum -c SHA256SUMS` on Linux. Extract the ZIP elsewhere and rerun the README demo. The archive has no Git history. Build review of your own code requires a checkout with a commit.
