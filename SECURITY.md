# Security

Please use [private vulnerability reporting](https://github.com/saintsh/agentic-devflow/security/advisories/new) to share a minimal reproduction, the affected commit and the environment. Remove credentials, identifiers and raw device logs. Avoid posting sensitive reports in public issues.

An Agentic DevFlow workflow runs local programs with your permissions. Review the workflow, dependencies and scripts before execution. Use a disposable checkout. For device checks, use a dedicated emulator. Keep credentials out of the environment. Codex options can modify files and send project context to a configured model service. Review diffs before accepting changes. Run reports and screenshots are local working files and can be changed by programs in that workspace.

## Workbench boundaries

`npm start` opens the Web Workbench on 127.0.0.1. Use a trusted computer and an isolated browser profile. Anyone with access to this local port can read the selected data. The demonstration shares in-memory state between tabs and resets on server restart. Browser storage can retain drafts, preferences and history. Use synthetic inputs, keep the port private, stop the server and clear site data after use.

With `--report`, `--retest-demo` or `--latest-demo`, the Web Workbench serves selected fields from one completed CLI snapshot. These can include workflow and step names, a ticket, build number and artifact digest. Write requests are rejected. Neither the demonstration nor a passing check grants release approval.

### Report viewer and feedback

Treat a [retest request](docs/retest.md) as private, editable input. It contains the prior build identity, workflow and check labels, and the returned notes. A reviewer can include sensitive text or instructions in a note. Inspect the file, local workflow and Git checkout first. `amw plan --retest` prints the notes to the terminal. Only `--fix-feedback` puts those notes in the Codex prompt. A prompt is no isolation boundary. Review code, test changes, agent logs and screenshots before sharing.

Direct retests read one explicitly selected report and one or two feedback files into memory. `plan` prints private returned notes. Keep them out of shared terminal logs. `run` reads the inputs again. Check that they have not changed since previewing. Only trusted local YAML supplies commands.

Optional [`--fix-file` checks](docs/retest.md#review-the-changed-files) inspect Git changes after Codex runs. Selected paths enter the prompt. A scope match is a local observation and does not grant approval. The agent may still read or write other files. Git-ignored paths, external files and changes hidden from Git can escape detection. Inspect the checkout and use a disposable environment. Keep the numbered file review JSON files private. They may include repository paths, revision IDs and hashes.

The new report retains the prior build identity, returning roles, original check positions and a digest of the request. The optional two-file offline export embeds return text. The digest can detect an accidentally swapped input and provides no authentication. Keep the original report and feedback separately.

Preflight adapters run as trusted local commands. Keep measurements free of secrets. The Workbench shows their details, including in pilot packs and private offline snapshots. With `--repair`, failed gate IDs and details enter the repair request. An agent with workspace access may also read other local files. Review changes to the application, adapters and tests before relying on a retry.

The separate `npm run workbench` viewer serves static files on 127.0.0.1. A report supplied at startup is read once, filtered and served under a randomized local URL. Do not share that URL, proxy the server or make it reachable from an untrusted network. Stop it with Ctrl+C when done. There is no team authentication.

The browser reads selected files locally without uploading them. The viewer ignores log references, screenshots and extra properties. Workflow and step names can still contain sensitive information and will appear on screen. Treat the data as untrusted. The default Markdown export uses step numbers and skips user-provided names, identifiers and paths. Review the contents before copying or sharing.

Starting a [build review](docs/build-review.md) on the local server stores the workflow name, build metadata, aliases and decisions in IndexedDB. Other pages served from the same origin (including the port) in that browser profile can access these records. A random URL path does not isolate browser storage. Use a trusted machine and a separate browser profile. Clear the local history for the ticket when finished. Delete downloaded files separately.

The offline HTML contains executable JavaScript. Only use a copy from a trusted source. The default viewer includes the built-in sample. Passing a report path writes a separate HTML file under `.amw/` with filtered measurements and labels. Both keep review data in memory for the lifetime of that page. Export feedback before closing or reloading it.

Feedback JSON contains plaintext build information, names, timestamps and notes. Exchange it only with intended recipients. Reports and feedback are editable. A matching file digest alone cannot establish a trusted build, device execution or reviewer authorization. Keep release decisions in your existing approval process.

The optional [team pilot](docs/team-pilot.md) embeds two filtered reports in `Review.html`. They include workflow and step names. `Summary.html` contains both build identities. Neither page embeds the app files. Inspect generated pages and share them only through trusted channels. Feedback may include self-reported minutes. Pilot drafts include decisions, aliases, times and notes. Keep them private and delete them when no longer needed. The CSV contains fixed categories and measurements, which may still be sensitive in a small team.

The review demo is an educational exercise. It does not authenticate roles or create release approvals. For more detail see [the preview notes](docs/preview.md).
