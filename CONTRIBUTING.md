# Contributing

This repository is the Orchestration Studio **framework**: the engine, the browser interface, the CLI and the example systems. To *use* Orchestration Studio, you don't need it; see the README's quickstart. This file is for working on the framework itself.

`CLAUDE.md` holds the working rules for AI coding assistants developing the framework, and applies to human contributors too: hard constraints, where changes go, and how tests are organised.

## Setup

Node.js 20.11 or newer.

```sh
npm ci                                            # install exact versions from package-lock.json
npm test                                          # framework, system scenario and interface logic tests
npm run typecheck                                 # TypeScript, for engine/tests/scripts and for web/
npm run dev                                       # the interface on this repo's systems/ (http://localhost:5173)
npm run simulate -- --list                        # list scenarios of the default system
npm run simulate -- <scenario> [--system <dir>]   # run a scenario and print its trace (--json for the raw result)
npm run cli -- <command>                          # the orchestration-studio CLI, from source
npm run build                                     # build the package into dist/
npm pack                                          # build and pack orchestration-studio-<version>.tgz
npm run test:acceptance                           # pack, install into a temporary workspace and test end to end
```

`npm run simulate` exits with 0 when the result meets the scenario's expectations, 1 when it doesn't, and 2 for usage, file or validation errors. The default system is `systems/transaction-processing`.

## Project structure

```
engine/            the simulation engine; knows nothing about any particular system
  index.ts         public API ("orchestration-studio")
  schema.ts        Zod schemas, the supported vocabulary, validateSystem(), validateScenarioFile()
  types.ts         definition, trace and result types
  simulator.ts     simulate(), resume(), checkExpectations()
testing/index.ts   "orchestration-studio/testing": loadSystemDir() for optional custom system tests
cli/               the orchestration-studio command (Node only)
  main.ts          argument parsing, version delegation
  commands/        init, open, validate, test, simulate/list
  workspace/       workspace resolution, allowlisted file scan, watcher, local server, file API, Vite dev plugin
web/               the interface (React, Vite, React Flow, dagre); no business logic
  src/lib/         pure, unit-tested logic: discovery, graph, layout, execution overlay, run configuration,
                   reconciliation, session, presentation, collapse, swimlanes, view state, workspace source
  src/components/  React components
templates/         workspace scaffolding (workspace/), the starter system (starter/), baseline digests
docs/              user guide, modelling guide and reference (shipped, version-stamped, in dist/docs)
systems/           example systems; also the source of the packaged example templates
tests/             framework tests (inline systems and frozen fixtures) and the generic system scenario test
scripts/           simulate.ts, build-package.ts, audit-package.ts, baseline.ts, acceptance scripts
```

`CLAUDE.md` describes the architecture and the two kinds of test in detail.

## Branch naming

Every change is made on a branch cut from `main`. The prefix says what kind of change it is:

| Prefix | Use for | Examples |
|---|---|---|
| `feature/` | Changes to the framework: the engine, the interface (`web/`), the CLI, framework tests, tooling and configuration | `feature/presenter-mode`, `feature/workflow-interface` |
| `system/` | New or modified example systems: anything under `systems/<name>/` (definition, scenarios, requirements, presentation, system tests) | `system/transaction-processing-fraud-limits` |
| `fix/` | Bug fixes, in the framework or in a system | `fix/swimlane-label-overlap` |
| `experiment/` | Technical experiments that may be thrown away | `experiment/elk-layout` |
| `docs/` | Documentation only | `docs/pre-release-audit` |

After the prefix, use a short, lower-case, hyphenated description. For a `system/` branch, start with the system's directory name.

If a change spans categories, use the prefix of its main purpose, and keep framework and system changes in separate branches where practical. A `system/` branch should not need framework changes. If it does, the framework change goes first, on its own `feature/` branch.

## Commits, merges and tags

- Before merging, run `npm test`, `npm run typecheck` and `npm run simulate` for the scenarios you changed. Also run `npm run build` if `web/`, `cli/`, `testing/`, `templates/` or `docs/` changed, and `npm run test:acceptance` if packaging, the CLI or the workspace file API changed (`ACCEPTANCE_DOCKER=1` adds Linux containers when Docker is running).
- A change to the definition vocabulary or format needs a docs change (`docs/reference.md`, and `docs/modelling-guide.md` where relevant) and a `CHANGELOG.md` entry in the same branch.
- **Review the documentation before every merge.** Check each document against the branch's changes (`git diff main...<branch>`): the README, `docs/` (user guide, modelling guide, reference), `CHANGELOG.md`, the workspace templates, the systems' `requirements.md`, and the contributor docs. Update any that no longer match. Then record the review as the branch's last commit, with a `Docs-Reviewed:` trailer saying what was checked and what was updated (or why nothing needed to be):
  ```sh
  git commit --allow-empty -m "Review documentation for <branch>" -m "Docs-Reviewed: <summary>"
  ```
  A Claude Code hook (`.claude/hooks/require-docs-review.mjs`, registered in `.claude/settings.json`) blocks any `git merge` that Claude Code runs when the branch has no such commit, or when files changed after it.
- Merge into `main` with `git merge --no-ff`, using the message `Merge <branch>: <summary>`.
- `experiment/` branches are not merged into `main` as they are. If an experiment succeeds, redo it properly on a `feature/` or `fix/` branch.
- Nothing is pushed to a remote unless that is explicitly requested.

## Releases

1. Update the version in `package.json` (and `package-lock.json`) and move the `CHANGELOG.md` "Unreleased" entries under the new version.
2. Run the full check: `npm test`, `npm run typecheck`, `npm run build`, `npm run test:acceptance`. Record the platforms and Node versions it passed on, and keep the README's "Compatibility" section in step.
3. `npm pack`, then review `npm pack --dry-run`: only `dist/`, `README.md`, `CHANGELOG.md`, `LICENSE` and `package.json`. `scripts/audit-package.ts` (run by the acceptance test) enforces this, checks that no machine paths or private system data are shipped, and checks the README's and docs' relative links.
4. Merge, then tag the release commit `v<version>` (annotated).
5. `package.json` stays `"private": true`, and nothing is published to npm, until a release is explicitly approved. `BACKLOG.md` ("Before publishing to npm") lists what changes at first publication.

## The customer-onboarding example (workshop baseline)

`systems/customer-onboarding` is also used as the starting point of a hands-on workshop, so on `main` it must stay the approved baseline.

- Workshop extensions (for example email verification, retries, asynchronous continuation) are done on `system/customer-onboarding-<topic>` branches.
- Those branches are **not merged into `main`** unless that is explicitly approved. They are workshop outcomes, not changes to the baseline.
- Changing the baseline itself on `main` also needs explicit approval. Its `requirements.md` records the approved product decisions.
- The baseline is also the packaged `customer-onboarding` template. `templates/workshop-baseline.json` records digests of its files. The package build and audit refuse anything else, so a workshop branch can't be packaged as the baseline. After an approved baseline change, run `npm run baseline:record` and commit the manifest with the change. (`npm test` and `npm run dev` are unaffected, so workshop branches still test normally.)
