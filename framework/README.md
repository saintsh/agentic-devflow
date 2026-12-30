# ClientAgentOS · Mobile engineering framework

[简体中文](README.zh-CN.md) · [Configuration](agentic.config.example.yaml) · [Native adapter](config/README.md) · [Data handling](SECURITY.md)

Track requirements, changes, QA returns and design reviews against a specific candidate. The original Chinese [Web Workbench](apps/web-workbench/src/App.tsx) uses a [local control plane](apps/control-plane), [SQLite task queue](packages/durable-engine) and [verification engine](packages/verifier-engine). This workspace can run independently of the root DevFlow CLI.

## Run locally

Use Node.js 24, Git and pnpm 12.29.0 on macOS or Linux. Run from the directory containing this README.

```sh
pnpm install --frozen-lockfile
pnpm start
```

Open the [inbox](http://127.0.0.1:4310/inbox) and search for `REQ-CHECKOUT`. Close BUG-201, then return UI-101 with a review comment. A replacement candidate reopens review. The exercise uses sample data and simulated edits. The database, server and workflow transitions are real. No reviewer identities, build credentials or production approval are supplied.

After building, run `pnpm workbench` to resume your database. Choose another port with `AOS_PORT=4320 pnpm workbench`. Use `AOS_SEED_DEMO=0` with a fresh database to start empty. Use `pnpm preview` for a temporary example database that is removed on normal shutdown. Keep the port local. Stop with Ctrl+C.

## Try a workflow

```sh
pnpm validate:kmp
pnpm aos run bug-fix --fixture examples/kmp-showcase-app/fixtures/bug-repro-bundle.json --driver mock
pnpm aos list
```

Use a local copy of the [configuration](agentic.config.example.yaml) named `agentic.config.yaml` for your own repository. Set the project, target platforms, driver choices and separate storage paths. Relative paths resolve from the working directory. The server also accepts `AOS_CONFIG`. Use `--config` with the CLI. Live execution requires an authorized [CLI driver](packages/cli-drivers), approved modules, a suitable toolchain and review of the proposed changes. Optional enterprise, device and release flows require separate setup.

## Reproduce the checks

Install JDK 21 and build first. Gradle needs a cache or network access. The worktree regression test uses an isolated Git project and a mock driver to produce a patch, then runs Kotlin tests before and after the edit. A device SDK check may be skipped without Xcode.

```sh
pnpm build
pnpm typecheck
pnpm test
npm ci --prefix tests/browser
npm run browser --prefix tests/browser
pnpm run test:ui
```

The [KMP project](examples/kmp-showcase-app) includes a JVM suite and optional Android target. With Android SDK 35 and `ANDROID_HOME` configured, run `./gradlew :shared:jvmTest -PenableAndroidApp=true :androidApp:assembleDebug` from the example. Each platform needs its own build and device evidence. A passing check alone cannot approve a release.
