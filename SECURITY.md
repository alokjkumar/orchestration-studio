# Security

## Reporting a vulnerability

Please report security issues privately rather than in a public issue: <!-- TODO before publication: a security contact (email, or GitHub private vulnerability reporting) -->. Include the version (`npx orchestration-studio --version`), your platform, and steps to reproduce. You'll get an acknowledgement, and a fix or an explanation, as soon as practical.

## Security model

Orchestration Studio is a local tool. It is designed so that opening a workspace is safe even if the workspace came from someone else.

- **Local server.** `orchestration-studio open` listens on 127.0.0.1 only. It rejects requests whose `Host` or `Origin` is not that local address (which protects against DNS rebinding and cross-site requests), and accepts only read requests.
- **Read-only, allowlisted files.** The server never writes. It serves only the built interface and `systems/<name>/{system,scenarios,presentation}.json`. No route takes a path, and symbolic links are not followed.
- **No code from data.** Definitions and scenarios are data. The engine has no `eval`, no expressions and no dynamic code loading. References are restricted to declared identifiers, and prototype-polluting keys (`__proto__`, `prototype`, `constructor`) are rejected.
- **No network.** The framework sends no telemetry and makes no outbound requests.
- **Workspace code.** The only workspace code that ever runs is custom `systems/<name>/*.test.ts` files, and only when you run `orchestration-studio test` (never with `--scenarios-only`, and never from `open` or `validate`). Review tests you didn't write before running `test`.
- **AI assistants** are outside this model. An assistant working in a workspace reads and edits its files and runs commands under its own permissions and terms.

## Supported versions

Security fixes are made for the latest release.
