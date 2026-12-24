# {{name}}

System prototypes for Orchestration Studio {{version}}: how these systems behave, described as JSON, simulated in your browser and tested with scenarios.

## Getting started

```sh
npm install          # installs the pinned orchestration-studio version
npm run open         # opens the interface in your browser
```

Open this directory in your AI coding assistant and describe the change you want in business terms. `AGENTS.md` (and `CLAUDE.md`, for Claude Code) tells the assistant how to work here.

## Commands

| Command | What it does |
|---|---|
| `npx orchestration-studio open` | Serve the interface on this computer and open it (what `npm run open` runs). It updates live as files change. |
| `npx orchestration-studio validate` | Check every system, scenario file and presentation file. |
| `npx orchestration-studio test` | Run every scenario's expectations, then any custom `*.test.ts` files (`--scenarios-only` skips those). |
| `npx orchestration-studio simulate <scenario> --system <name>` | Run one scenario and print its trace. |
| `npx orchestration-studio list --system <name>` | List a system's scenarios. |
| `npx orchestration-studio docs` | Show where this version's user guide, modelling guide and reference are. |

## Layout

```
systems/<name>/
  system.json        the system definition
  scenarios.json     scenarios with expected outcomes
  requirements.md    business rules in prose
  presentation.json  optional diagram groupings
  <name>.test.ts     optional custom tests (needs vitest)
```

## Privacy

The interface and the CLI run on this machine: the server listens on 127.0.0.1 only, serves only the `systems/` files listed above, and makes no outbound requests. Your AI assistant is separate: what it reads is processed under its own terms.

## Upgrading Orchestration Studio

The framework version is pinned exactly in `package.json`. To upgrade, install the new version (`latest`, or a specific version such as `1.2.0`), then run the tests:

```sh
npm install --save-dev --save-exact orchestration-studio@latest
npx orchestration-studio test
```

The changelog lists what changed in each version: https://github.com/alokjkumar/orchestration-studio/blob/main/CHANGELOG.md
