# CLAUDE.md

Guidance for Claude Code when working in this repository.

## What this is

Orchestration Studio is an AI-native environment for designing, simulating and communicating system behaviour. Product managers describe system changes in natural language, and an AI assistant turns them into edits to **declarative JSON system definitions**, which a **generic simulation engine** executes. A browser **workflow interface** (`web/`) draws each system as a diagram and runs the engine live, with Workspace/Presenter modes, collapsible business-level **subprocesses** (optional `presentation.json`) and **component swimlanes**. It ships as an installable package (`orchestration-studio`) with a CLI (`cli/`) that opens **user-owned workspaces** outside this repo. `CONTRIBUTING.md` covers setup, branches and releases for human contributors.

This repository is the **framework**. This file holds the framework-development rules. How to model systems is in `docs/modelling-guide.md` (imported below), and the format reference is in `docs/reference.md`. Both are shipped with the package, and an installed workspace's `AGENTS.md` imports them (its `CLAUDE.md` imports `AGENTS.md`). The user-facing `docs/user-guide.md` ships too.

## Commands

```sh
npm test                 # vitest: framework, system scenario and web/ logic tests
npm run typecheck        # tsc for engine/tests/scripts, then for web/
npm run simulate -- <scenario> [--system <dir>] [--json] | --list
npm run dev              # workflow interface at http://localhost:5173 (live-reloads systems/)
npm run build            # the package into dist/: interface, engine, testing, CLI, types, templates, docs
npm run cli -- <command> # the orchestration-studio CLI from source (init, open, validate, test, simulate, list, docs)
npm run test:acceptance  # pack, audit, install into a separate temporary workspace, test end to end (slow; needs npm)
npm run release:check -- --stage pre-tag|publish   # release gates (RELEASING.md); never publishes
```

Run `npm test`, `npm run typecheck` and `npm run simulate` before reporting work as done. Also run `npm run build` if `web/`, `cli/`, `testing/`, `templates/` or `docs/` changed, and `npm run test:acceptance` if packaging, the CLI or the workspace file API changed.

**Edits to `systems/` show up live** in a running `npm run dev`: no restart and no frontend change. That includes new system directories, new inputs, operations, components, scenarios and `presentation.json` groupings. A PM can watch the diagram and results update as you edit a definition, so keep each file write valid JSON where practical. A briefly invalid file is shown as "out of date" rather than breaking the app.

## Architecture

```
system.json ──validateSystem()──► SystemDefinition ──simulate(def, scenario)──► SimulationResult
scenarios.json ──validateScenarioFile()──► scenarios ─────────┘             └─► checkExpectations()
```

- `engine/schema.ts` holds the Zod schemas and the **supported vocabulary**: `NODE_TYPES`, `OPERATORS`, `FUNCTIONS`, `INPUT_TYPES`, `REFERENCE_SCOPES` and `ERROR_CODES`. It also runs the semantic validation (service contracts, match exhaustiveness, retry policies, computations) and the warnings (unreachable nodes and branches, retries on every status).
- `engine/types.ts` holds inferred definition types, plus the trace and result types. The trace is the contract for the future UI.
- `engine/simulator.ts` holds `simulate()` and `resume()` (both pure, deterministic), `checkExpectations()` and `isNodeVisit()`. Per-run context (state, latest responses and event payloads, per-operation invocation counters) is created inside each `simulate()` call, so nothing carries over between runs. A suspended run's context travels only in its plain-JSON checkpoint, which `resume()` checks for staleness and consistency before continuing.
- `systems/<name>/` holds one directory per example system: `system.json`, `scenarios.json`, `requirements.md` and, optionally, `presentation.json` (business-level subprocess groupings, display only) and `<name>.test.ts` (that system's business invariants). The directory is self-contained and can be copied or renamed as a unit.
- `engine/index.ts` is the package's public API (`import … from "orchestration-studio"`); `testing/index.ts` is `orchestration-studio/testing` (`loadSystemDir()` for optional custom system tests). In this repo, `vitest.config.ts` and tsconfig `paths` alias both names to source, so system tests import exactly what a workspace imports.
- `cli/` is the `orchestration-studio` command (Node only). With `scripts/` and `testing/`, it is the only non-test code that does file I/O.
  - `cli/workspace/scan.ts` reads **only** `systems/<dir>/{system,scenarios,presentation}.json`. It never follows symlinks, and it reports unreadable files rather than dropping them.
  - `watch.ts` turns the scan into ordered snapshots `(epoch, seq)`.
  - `api.ts` is the read-only file API (`/api/workspace`, `/api/files`, `/api/events` as SSE). It does Host, Origin and method checks, and no route takes a path.
  - `server.ts` serves `dist/web` from memory on 127.0.0.1.
  - `vite-plugin.ts` serves the same API from `npm run dev`.
  - `commands/` holds `init`, `open`, `validate`, `test` and `simulate`/`list`. `validate` and `test` reuse `web/src/lib/discovery.ts`, so the CLI reports exactly what the interface shows.
- `scripts/simulate.ts` is the repo's `npm run simulate` wrapper around `cli/commands/simulate.ts`. `scripts/build-package.ts` assembles `dist/templates` and `dist/docs`, and fails if `systems/customer-onboarding` differs from the approved digests in `templates/workshop-baseline.json` (`scripts/baseline.ts`; no git or local `main` needed). Re-record them with `npm run baseline:record` only when a baseline change is explicitly approved. `scripts/audit-package.ts` and `scripts/acceptance.ts` (with the self-contained, platform-independent `scripts/acceptance-workspace.mjs`) verify the packed tarball. `scripts/third-party.ts` computes the packages bundled into the interface, whose licences `build-package.ts` completes in `dist/web/THIRD-PARTY-LICENSES.md` and the audit checks. `scripts/release-check.ts` holds the release gates (`RELEASING.md`).
- `templates/` holds workspace scaffolding (`workspace/`) and the starter system (`starter/`, tested in place by its `starter.test.ts`). The example templates are **not** duplicated: they are copied from `systems/` at build time.
- `docs/` holds the shipped `user-guide.md`, `modelling-guide.md` and `reference.md`. Keep them in step with the engine and the interface. A change to the vocabulary or format needs a docs change and a `CHANGELOG.md` entry in the same branch. User-facing docs stay general-purpose: no workshop-specific instructions.
- `web/` is the workflow interface (React, Vite, React Flow, dagre). It **contains no business logic**: it calls `validateSystem`, `validateScenarioFile`, `simulate`, `resume`, `checkExpectations`, `isNodeVisit` and `nodeTransitions` from the engine and only maps their output to the screen.
  - `web/src/lib/` holds pure, unit-tested modules:
    - `discovery` turns raw files into system entries;
    - `graph` and `layout` build the diagram;
    - `execution` maps a trace to nodes and edges, and provides the three call counts. These are never mixed:
      - operation-level `invocation` (run-wide; selects sequence entries);
      - node-level runs;
      - the runs of the service nodes behind a call stub or subprocess call;
    - `runConfig`, `reconcile` and `session` hold temporary edits and keep them consistent with live definition changes. `session` also holds a **continuation** (a run resumed with injected events), which any definition, scenario-file or configuration change discards with a notice;
    - `presentation` validates `presentation.json` against the definition; `collapse` turns the graph into its presented form (collapsed subprocesses, merged exits) and lifts the execution overlay onto it; `swimlanes` places nodes by owning component and service calls as stubs in the target's lane;
    - `selection` decides which system is shown: the user's choice (or, with none, the first system, which then stays selected) is kept while other systems change, and only a removed selection falls back, with a notice;
    - `viewState` holds per-mode view preferences (never simulation state).
    - `exportFile` holds the export rules: which mode's view preferences an export uses, file names, the capture resolution, and a minimal one-page PDF writer around a JPEG. `components/ExportMenu.tsx` renders the diagram again off screen in the light theme and captures it with `html-to-image`; files are downloaded in the browser, never sent anywhere.
    - `theme` holds the colour-theme preference (Auto / Light / Dark). Auto follows the browser through CSS `light-dark()` tokens in `styles.css`; an explicit choice sets `data-theme` on `<html>` and is kept in the browser's localStorage, never in the workspace.
  - `web/src/lib/sources.ts` connects to the workspace file API (`EventSource("/api/events")`) and is the only code that talks to the network. `workspaceSource.ts` holds its pure rules:
    - a snapshot that is not newer than the one on screen is ignored;
    - the connection is "live" only after a snapshot on the current connection;
    - while it is not live, the interface marks everything as possibly out of date and does not deliver events to a suspended run.
  - `discoverSystems(files, unreadable)` lists a system with unreadable files as broken, never as deleted.
- `tests/` holds two kinds of tests that must stay separate (see "Testing").

## Hard constraints

- **Engine changes need explicit authorisation** (see "Where changes go").
- **The definition is kept separate from the engine.** The engine must never reference a specific system (no transaction, currency or ledger logic in `engine/`). Behaviour belongs in JSON.
- **No `eval`, `Function`, dynamic `import`, or any execution of code or expressions from JSON.** Conditions are `{ left, op, right }` comparisons combined with `all`/`any`/`not`. Computed values use only the fixed `FUNCTIONS` registry.
- **`simulate()` stays pure and deterministic:** no I/O, clock, randomness or global state. Each run deep-copies state, and the caller's inputs are never mutated.
- **No type coercion.** Comparisons and arithmetic follow the rules in `docs/reference.md`. Integers must be safe integers. Money is in integer minor units.
- **Safe references.** Path segments are identifiers. `__proto__`, `prototype` and `constructor` are rejected. Lookups use `Object.hasOwn`.
- **Outcome `result` values are opaque strings.** Never special-case `accepted` or `rejected` in the engine.
- **No business logic in `web/`.** The frontend never evaluates conditions, branches or outcomes itself, and never special-cases a particular system, outcome or field name. Everything system-specific comes from the definition.
- **Out of scope:**
  - backend or server, database, external integrations, real money, embedded AI;
  - async processing beyond suspend/resume at a wait node for one declared event (no wait timeouts, "any of" waits, buffered early events, correlation, or persisted suspended runs), engine-level retry policies (retry loops in definitions are supported), parallel execution, real-time simulation, event queues and virtual clocks, input- or request-dependent mock responses, persistent state across runs;
  - in the interface: sequence diagrams, current-vs-proposed comparison, editing in the diagram, persisting UI edits, nested or overlapping subprocesses.

  Flag requests that need these instead of building them.
- **Minimal dependencies:** the package's only runtime dependency is `zod`. The interface's `react`, `react-dom`, `@xyflow/react`, `@dagrejs/dagre`, `lucide-react` (icons) and `html-to-image` (diagram export) are bundled into `dist/web`, so they are devDependencies. The CLI and server use Node built-ins only. Ask before adding a dependency.
- **Local, read-only, private.**
  - The server listens on 127.0.0.1 only and never writes.
  - It serves nothing outside `dist/web` and the allowlisted system files.
  - No telemetry, no outbound requests, no upload of system data.
  - Workspace test code runs only via `orchestration-studio test` (never `--scenarios-only`, never `open`).
- **Publishing:** releases follow `RELEASING.md`, and each publication to npm needs explicit approval. `"private": true` was removed for 1.0.0; never add it back, and never publish to npm, tag or push to GitHub unless asked.
- **npm lockfile bug:** if a native-binding error (rolldown) appears after `npm install <pkg>`, regenerate the lockfile: `rm -rf node_modules package-lock.json && npm install` (npm/cli#4828).

## Where changes go

**Default: change only `systems/`.** PM requests ("add a fraud check", "time out to manual review", "support CHF") are met by editing JSON definitions, scenarios and requirements.

**Do not modify `engine/` or `web/` unless the user explicitly authorises an engine or interface change.** This applies even when an engine change looks small or convenient. If a request can't be expressed with the current vocabulary:
1. Stop before editing any engine file.
2. Explain what is missing (for example: a new function, a list in state, a retry delay).
3. Offer a definition-only workaround if one exists (for example: a cycle in the definition instead of a loop construct).
4. Ask for authorisation.

Changes to `systems/*/presentation.json`, `systems/*/scenarios.json` and to system scenario tests (`systems/<name>/<name>.test.ts`) don't need authorisation. Changes to the following do:
- framework tests, `tests/fixtures/`, `tests/helpers.ts`, `tests/system-helpers.ts`, `tests/workspace-helpers.ts`, `tests/boundaries.test.ts`, `tests/systems.test.ts`;
- `cli/`, `testing/`, `templates/`, `docs/`, `scripts/`, `web/`;
- packaging (`package.json` exports/bin/files) or project configuration.

The three example systems are also the packaged example templates, so a business edit to them changes what `init --template <name>` produces.

## Modelling systems (the usual task)

The workflow, the definition cheat sheet and the `presentation.json` rules are in the shipped modelling guide, which applies to this repo's `systems/` too. In this repo, use `npm run simulate -- <scenario> --system <name>` and `npm test` where the guide says `orchestration-studio simulate` and `orchestration-studio test`.

@docs/modelling-guide.md

Notes that apply only to this repo:
- `npm test` fails (`systems.smoke.test.ts`, "has no presentation problems") when a definition edit breaks a grouping.
- When a framework test fails after a `systems/` edit, that is a boundary leak, not a reason to change the assertion. Report it.

## Testing

There are two kinds of test. Keep them apart.

| | Framework tests | System scenario tests |
|---|---|---|
| Purpose | Engine and validation behaviour: semantics, errors, safety, trace format. | The business behaviour of one editable system. |
| Files | `tests/engine.test.ts`, `tests/validation.test.ts` | `tests/systems.test.ts` (generic, runs every `systems/*/scenarios.json`), `systems/<name>/<name>.test.ts` (that system's business invariants, kept with its definition) |
| Inputs | Inline systems (`minimalSystem()`) and frozen fixtures in `tests/fixtures/` (`loadReferenceSystem()`), via `tests/helpers.ts` | The real definitions in `systems/`, via `tests/system-helpers.ts` |
| Should break when | The engine's behaviour changes. | A system's business rules change. |

- **Frozen framework fixtures:** `tests/fixtures/reference-flow.json` (every synchronous node type), `tests/fixtures/service-interactions.json` (request payloads, a retry on one node, and a retry through a second node calling the same operation) `tests/fixtures/async-flow.json` (two wait nodes, a repeated wait for the same event, payload references) and `tests/fixtures/modelling-constructs.json` (contracts with variant and optional fields, compound conditions, match and rules decisions, a declared retry, computed values, outcome `set`). All are frozen.
- **Framework tests must never read `systems/`.** `tests/boundaries.test.ts` fails if `tests/helpers.ts` or any top-level `*.test.ts` other than `systems.test.ts` imports `system-helpers` or has a path literal pointing into `systems/`. As a result, a PM-driven edit to `systems/` can only break system scenario tests.
- **`tests/fixtures/reference-flow.json` is frozen.** It is a realistic multi-step flow that uses every node type, and framework assertions pin its exact values (balances, node ids, reasons). Don't edit it to mirror business changes. If a framework test needs something new, prefer an inline system or a new fixture file over changing this one.
- **Business changes are covered by scenarios.** Add or adjust scenarios in `systems/<name>/scenarios.json`. `tests/systems.test.ts` picks them up automatically, so a new system directory is tested with no code change. Put cross-scenario business rules (e.g. "funds are only reserved on acceptance") in `systems/<name>/<name>.test.ts`. Load the system with `loadSystemDir(import.meta.dirname)` from `orchestration-studio/testing` so the directory stays portable. Update those rules when requirements change.
- **When a framework test fails after a `systems/` edit**, that is a boundary leak, not a reason to change the assertion. Report it.
- **Package and workspace tests** (framework):
  - `tests/workspace-scan.test.ts`, `tests/workspace-server.test.ts`, `tests/cli-init.test.ts` and `tests/cli-commands.test.ts` build temporary workspaces with `tests/workspace-helpers.ts` (inline systems only; it may not locate the repo, which `boundaries.test.ts` enforces).
  - `npm run test:acceptance` packs the tarball, audits its contents (`scripts/audit-package.ts`: no framework source, no machine paths, no system data except the three public examples, complete third-party notices, package metadata, README links at the release tag) and installs it into a fresh temporary workspace outside the repo. It then runs init, install, validate, test (with custom tests), open (live add/modify/remove, security checks) and the re-init no-overwrite check there. It runs on Linux, macOS and Windows, and CI (`.github/workflows/ci.yml`) runs it on all three with Node 22, 24 and 26.
  - `tests/docs-consistency.test.ts` checks that the docs name the whole vocabulary, every CLI command and option, and the supported Node range. `tests/docs-review-hook.test.ts` tests the documentation-review hook.
- **System tests import only the public API** (`orchestration-studio`, `orchestration-studio/testing`), never relative paths out of their directory. `tests/systems.test.ts` enforces this so every system directory stays portable to a workspace.
- **Interface tests** are in `web/src/lib/*.test.ts` and run in Node (no DOM).
  - Most use the frozen fixtures (`reference-flow.json`, `service-interactions.json`) or inline systems, via `web/src/lib/test-fixtures.ts`.
  - The exception is `systems.smoke.test.ts`. It is generic over every directory in `systems/` and checks that each system's graph builds and every scenario's trace maps onto it. It also checks that `presentation.json` has no problems, cannot change any simulation result, and that every trace maps onto the collapsed and expanded presentations in both layouts. It makes no system-specific assertions, so a new system is covered automatically. If it fails after a `systems/` edit, the definition likely has a problem the interface can't draw. Report it rather than editing the test.

## Extending the engine (only with explicit authorisation)

- New operator: add it to `OPERATORS` in `schema.ts`, define its semantics in `compare()` in `simulator.ts`, document it in `docs/reference.md` (and the cheat sheet in `docs/modelling-guide.md`), and add tests. An operator that needs more than two resolved primitives (like `hasType`, which must see absent fields) is evaluated in the `decision` case of `executeNode()` instead, with validation in `ConditionSchema`.
- New function (computed value): add it to `FUNCTIONS` (with its arity) in `schema.ts`, implement it in `FUNCTION_IMPLEMENTATIONS` in `simulator.ts`, add its symbol to `FUNCTION_SYMBOLS` in `web/src/lib/graph.ts`, then document and test it. TypeScript enforces that the lists match.
- New node type: add a schema to the `NodeSchema` union, a case in `executeNode()`, a `TraceEntry` variant, transition and value-source handling in `schema.ts`, CLI printing (`cli/commands/simulate.ts`), docs (`docs/reference.md`, `docs/modelling-guide.md`) and tests.
- Keep every trace entry self-describing, so a UI can rebuild the execution path without re-running any logic.

## Branches

The full convention, with examples, is in `CONTRIBUTING.md`. Cut every branch from `main` and give it a prefix:

| Prefix | For |
|---|---|
| `feature/` | Changes to the framework: `engine/`, `web/`, `scripts/`, framework tests, tooling, configuration |
| `system/` | New or modified system prototypes under `systems/<name>/` (e.g. `system/customer-onboarding-email-verification`) |
| `fix/` | Bug fixes |
| `experiment/` | Technical experiments. Never merged into `main` as they are |
| `docs/` | Documentation only |
| `release/` | Preparing a release (version, changelog, release tooling) |

- Pick the prefix from the change's main purpose. Keep framework and system changes on separate branches: a system change that needs a framework change waits for a `feature/` branch.
- Changes reach `main` through pull requests. Before raising one, review all documentation against the branch's changes (its diff and commits), update what no longer matches, and record the review as the branch's last commit with a `Docs-Reviewed:` trailer, which may conclude that no change is needed (see `CONTRIBUTING.md`). A PreToolUse hook (`.claude/hooks/require-docs-review.mjs`) denies `gh pr create`/`gh pr ready` without a current review, `git push` of a reviewed branch that changed since its review, and `git merge` of an unreviewed or stale branch. Any file change after the review makes it stale. Don't work around it.
- Commit, push, open pull requests, merge or tag only when asked. Merge with a merge commit (`--no-ff`, "Merge <branch>: <summary>"). Never push to a remote unless asked.
- **The workshop baseline is protected.** `systems/customer-onboarding` on `main` is the starting point for workshop participants. Do workshop extensions (email verification, retries, async continuation) on `system/customer-onboarding-<topic>` branches, and do not merge them, or change the baseline on `main`, without explicit approval.

## Conventions

- TypeScript is strict ESM with no build step. See "Testing" for how tests are organised.
- Error messages name the location (`nodes[3] (check-funds).condition.op`) and the offending value.
- Prefer clarity over cleverness. This codebase is read by PMs as well as engineers.
- Implementation plans and design history are kept outside this repository, not committed.
