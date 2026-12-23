# Contributing

Orchestration Studio is worked on by Platform PMs, engineers and Claude Code. This file covers how work is organised in git. For how the code is structured, see `README.md` (reference) and `CLAUDE.md` (working rules, also read by Claude Code).

## Branch naming

Every change is made on a branch cut from `main`. The prefix says what kind of change it is:

| Prefix | Use for | Examples |
|---|---|---|
| `feature/` | Changes to the harness: the engine, the workflow interface (`web/`), the CLI, framework tests, tooling and configuration | `feature/presenter-mode`, `feature/workflow-interface` |
| `system/` | New or modified system prototypes: anything under `systems/<name>/` (definition, scenarios, requirements, presentation, system tests) | `system/customer-onboarding`, `system/customer-onboarding-email-verification` |
| `fix/` | Bug fixes, in the harness or in a system | `fix/swimlane-label-overlap` |
| `experiment/` | Technical experiments that may be thrown away | `experiment/elk-layout` |
| `docs/` | Documentation only (`README.md`, `CLAUDE.md`, `CONTRIBUTING.md`, `BACKLOG.md`, requirements wording) | `docs/branch-naming` |

After the prefix, use a short, lower-case, hyphenated description. For a `system/` branch, start with the system's directory name (`system/transaction-processing-fraud-limits`).

If a change spans categories, use the prefix of its main purpose, and keep harness and system changes in separate branches where practical. A `system/` branch should not need harness changes. If it does, the harness change goes first, on its own `feature/` branch.

Branches created before this convention (e.g. `feature/test/update-transaction-flow`) keep their names.

## Commits, merges and tags

- Before merging, run `npm test`, `npm run typecheck` and `npm run simulate` for the scenarios you changed. Also run `npm run build` if `web/`, `cli/`, `testing/`, `templates/` or `docs/` changed, and `npm run test:acceptance` if packaging, the CLI or the workspace file API changed (`ACCEPTANCE_DOCKER=1` adds Linux containers when Docker is running).
- `npm pack` produces the distributable tarball. `package.json` stays `"private": true`, and nothing is published to npm or GitHub, until a release is explicitly approved.
- Merge into `main` with `git merge --no-ff`, using the message `Merge <branch>: <summary>`.
- A verified milestone baseline gets an annotated tag (`vX.Y.Z`), but only when one is requested.
- `experiment/` branches are not merged into `main` as they are. If an experiment succeeds, redo it properly on a `feature/` or `fix/` branch.
- Nothing is pushed to a remote unless that is explicitly requested.

## Workshop baseline: Customer Onboarding Platform

`systems/customer-onboarding` on `main` is the **starting point for workshop participants**, so it must stay the approved baseline.

- Workshop work (e.g. email verification, retries, asynchronous continuation) is done on `system/customer-onboarding-<topic>` branches.
- Those branches are **not merged into `main`** unless that is explicitly approved. They are workshop outcomes, not changes to the baseline.
- Changing the baseline itself on `main` also needs explicit approval. Its `requirements.md` records the approved product decisions.
- The baseline is also the packaged `customer-onboarding` template. `templates/workshop-baseline.json` records digests of its definition files. The package build and audit refuse anything else, so a workshop branch can't be packaged as the baseline. After an approved baseline change, run `npm run baseline:record` and commit the manifest with the change. (`npm test` and `npm run dev` are unaffected, so workshop branches still test normally.)
