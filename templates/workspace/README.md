# {{name}}

System prototypes for [Orchestration Studio](https://www.npmjs.com/package/orchestration-studio) {{version}}.

## Getting started

```sh
npm install          # installs the pinned orchestration-studio version
npm run open         # opens the workflow interface in your browser
```

The interface reads `systems/<name>/{system,scenarios,presentation}.json` and updates live as those files change. Simulation runs entirely in your browser. Nothing is uploaded, and no other file in this directory is served.

## Commands

| Command | What it does |
|---|---|
| `npx orchestration-studio open` | Serve the interface on 127.0.0.1 and open it. |
| `npx orchestration-studio validate` | Check every system, scenario file and presentation file. |
| `npx orchestration-studio test` | Run every scenario's expectations, then any custom `*.test.ts` files (`--scenarios-only` skips those). |
| `npx orchestration-studio simulate <scenario> --system <name>` | Run one scenario and print its trace. |
| `npx orchestration-studio list --system <name>` | List a system's scenarios. |
| `npx orchestration-studio docs` | Show where the modelling guide and reference for this version are. |

## Layout

```
systems/<name>/
  system.json        the system definition
  scenarios.json     scenarios with expected outcomes
  requirements.md    business rules in prose
  presentation.json  optional diagram groupings
  <name>.test.ts     optional custom tests (needs vitest)
```

## Upgrading Orchestration Studio

The framework version is pinned exactly in `package.json`. To upgrade, run `npm install -D --save-exact orchestration-studio@<version>`, then `npx orchestration-studio test`.
