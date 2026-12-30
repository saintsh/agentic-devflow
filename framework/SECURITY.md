# Local use and reporting

- Run the workbench on a trusted machine. Keep the loopback port private. The local role selector changes the view and does not authenticate a reviewer.
- Keep project registrations, CI keys, profile files, device details and credentials outside the checkout. Separate SQLite paths and artifact directories by project. Do not publish local databases, screenshots, unreviewed reports, build outputs or model transcripts.
- Review source, dependencies, scripts and permitted modules before opting into a live CLI. Tools may read context, call external services, change files and incur costs. Tests use disposable repositories and driver fixtures. Treat all imported issues, files and feedback as untrusted input.
- Use dedicated test devices. Device tools can install packages or capture screen contents. Configure independent identities, verification and sign-off before a team rollout. A simulated approval grants no production authority.
- Report a vulnerability privately through the repository's security reporting channel when available. Omit personal data, project files, credentials and runnable attack material from public issues.
