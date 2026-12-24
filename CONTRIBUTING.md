# Contributing

This repository is the Orchestration Studio **framework**: the engine, the browser interface, the CLI and the example systems. To *use* Orchestration Studio, you don't need it; see the README's quickstart. This file is for working on the framework itself.

`CLAUDE.md` holds the working rules for AI coding assistants developing the framework, and applies to human contributors too: hard constraints, where changes go, and how tests are organised.

## Setup

Node.js 22.12 or newer (the 22, 24 and 26 release lines are tested in CI).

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
npm run test:acceptance                           # pack, audit, install into a temporary workspace and test end to end
npm run release:check -- --stage pre-tag          # the release gates (RELEASING.md)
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
scripts/           simulate.ts, build-package.ts, audit-package.ts, third-party.ts, baseline.ts, acceptance,
                   release-check.ts, check-pr-description.mjs
.github/           CI and release workflows, pull request and issue templates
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
| `release/` | Preparing a release: version, changelog, release tooling | `release/1.0.0-preparation` |

After the prefix, use a short, lower-case, hyphenated description. For a `system/` branch, start with the system's directory name.

If a change spans categories, use the prefix of its main purpose, and keep framework and system changes in separate branches where practical. A `system/` branch should not need framework changes. If it does, the framework change goes first, on its own `feature/` branch.

## Reporting issues

- **Bugs and suggestions:** open an issue at https://github.com/alokjkumar/orchestration-studio/issues, using its template. Include the version (`npx orchestration-studio --version`), your platform, and a minimal definition if you can. Leave out anything confidential.
- **Security problems:** report them privately, never in a public issue (see `SECURITY.md`).

## Pull requests

Every change reaches `main` through a pull request, including the maintainer's own.

1. Fork the repository (or, with write access, push a branch), and cut a branch from `main` with the right prefix (above).
2. Make the change. Keep it focused: no unrelated refactoring. Changes to the engine (`engine/`), the definition vocabulary or format, the interface (`web/`), dependencies or the workshop baseline need the maintainer's agreement first, so open an issue to discuss them.
3. Run the checks:
   - `npm test`, `npm run typecheck`, and `npm run simulate` for the scenarios you changed;
   - also `npm run build` if `web/`, `cli/`, `testing/`, `templates/` or `docs/` changed;
   - also `npm run test:acceptance` if packaging, the CLI or the workspace file API changed. `ACCEPTANCE_DOCKER=1` adds Linux containers when Docker is running.
4. Review the documentation (see "Documentation review" below).
5. Open the pull request and fill in its template, including **Documentation impact**.
6. CI must pass. It runs the tests, the typecheck, the build and the package acceptance test on Linux and Windows with Node.js 22, 24 and 26, and on macOS with Node.js 24, and checks that the description records the documentation impact. (Free macOS runners are often short, so pull requests run one macOS job, which must pass. After merging, the "CI (macOS)" workflow runs all three Node.js versions on `main` without holding anything up. A job that never got a runner is re-run automatically, up to twice.) The maintainer reviews the change and its documentation, then merges with a merge commit.

`experiment/` branches are not merged into `main` as they are. If an experiment succeeds, redo it properly on a `feature/` or `fix/` branch.

A change to the definition vocabulary or format needs a docs change (`docs/reference.md`, and `docs/modelling-guide.md` where relevant) and a `CHANGELOG.md` entry in the same pull request. Any other user-visible change needs a `CHANGELOG.md` entry.

### Documentation review

Before raising a pull request, check each document against the branch's changes (`git diff main...HEAD` and the branch's commits). That means the README, `docs/` (user guide, modelling guide, reference), `CHANGELOG.md`, the workspace templates, the systems' `requirements.md`, and the contributor docs (this file, `RELEASING.md`, `CLAUDE.md`, `BACKLOG.md`, `SECURITY.md`). Update any that no longer match.

Updating a document isn't required; a considered answer is. "No documentation change needed, because …" is a valid outcome. Record it:

- **In the pull request**, in its "Documentation impact" section: the documents updated, or "No documentation change needed:" and the reason. A CI check (`docs-impact`) fails until the section is filled in.
- **Optionally, as a commit**, which is how AI-assisted work records it, as the branch's last commit with a `Docs-Reviewed:` trailer:
  ```sh
  git commit --allow-empty -m "Review documentation for <branch>" -m "Docs-Reviewed: <what was checked; what was updated, or why nothing needed to be>"
  ```

What is enforced automatically, and what isn't:
- **Automatic:**
  - CI;
  - the `docs-impact` check that the section is filled in;
  - `tests/docs-consistency.test.ts`, which checks that the reference names every node type, operator, function and error code, that the user guide names every CLI command and option, and that the docs state the supported Node.js range;
  - the package audit's link and version checks.
- **Maintainer judgement:** whether the documentation is accurate, and whether a "no change needed" reason holds. A filled-in section or a trailer shows the question was answered, not that the answer is right.

**For Claude Code.** A hook (`.claude/hooks/require-docs-review.mjs`, registered in `.claude/settings.json`) applies the `Docs-Reviewed:` commit to commands that Claude Code runs:
- `gh pr create` and `gh pr ready` (and a GitHub MCP tool that creates a pull request) need a current review;
- `git push` of a reviewed branch is denied when files changed after the review;
- `git merge` of an unreviewed or stale branch is denied.

A review is stale as soon as any file changes after it, so a branch changed after review needs a new review commit. The hook uses local git only, and it sees only Claude Code's own commands. It is a convenience, not an enforcement boundary.

### Merging, and the main branch

`main` is protected by a repository ruleset: changes go through a pull request, the `CI passed` and `Documentation impact recorded` checks are required, force pushes and deletion are blocked, and only merge commits are allowed (the `Merge <branch>: <summary>` convention). No approving review is required, so the sole maintainer can merge their own pull requests once CI passes. Pull requests from outside contributors are reviewed by the maintainer (requested automatically through `.github/CODEOWNERS`), and their CI runs only after the maintainer approves them.

## Testing a package that isn't published

To try a build in a workspace before it is published, pack it and point `init` at the file:

```sh
npm pack                                    # orchestration-studio-<version>.tgz
PKG="$PWD/orchestration-studio-<version>.tgz"
cd /somewhere/else
npx --yes --package "$PKG" orchestration-studio init my-systems --package-spec "file:$PKG"
cd my-systems && npm install && npm run open
```

## Releases

See `RELEASING.md`. In short: a `release/<version>` pull request updates the version and the changelog. The `pre-tag` release check and CI must pass before it merges. The merge commit on `main` is tagged, and publication to npm needs the maintainer's explicit approval.

## The customer-onboarding example (workshop baseline)

`systems/customer-onboarding` is also used as the starting point of a hands-on workshop, so on `main` it must stay the approved baseline.

- Workshop extensions (for example email verification, retries, asynchronous continuation) are done on `system/customer-onboarding-<topic>` branches.
- Those branches are **not merged into `main`** unless that is explicitly approved. They are workshop outcomes, not changes to the baseline.
- Changing the baseline itself on `main` also needs explicit approval. Its `requirements.md` records the approved product decisions.
- The baseline is also the packaged `customer-onboarding` template. `templates/workshop-baseline.json` records digests of its files. The package build and audit refuse anything else, so a workshop branch can't be packaged as the baseline. After an approved baseline change, run `npm run baseline:record` and commit the manifest with the change. (`npm test` and `npm run dev` are unaffected, so workshop branches still test normally.)
