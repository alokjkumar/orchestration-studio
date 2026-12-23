# CLAUDE.md

Guidance for Claude Code when working in this repository.

## What this is

Orchestration Studio lets Platform PMs describe system changes in natural language. Claude turns those descriptions into edits to **declarative JSON system definitions**, which a **generic simulation engine** executes. The engine is complete (Phase 1). **Phase 3 milestone 1** added a browser **workflow interface** (`web/`) that draws each system as a diagram and runs the engine live in the browser. The README is the authoritative reference for the schema, scenarios and results.

## Commands

```sh
npm test                 # vitest: framework, system scenario and web/ logic tests
npm run typecheck        # tsc for engine/tests/scripts, then for web/
npm run simulate -- <scenario> [--system <dir>] [--json] | --list
npm run dev              # workflow interface at http://localhost:5173 (live-reloads systems/)
npm run build            # static build of the interface into web/dist
```

Run `npm test`, `npm run typecheck` and `npm run simulate` before reporting work as done. Also run `npm run build` if `web/` changed.

**Edits to `systems/` show up live** in a running `npm run dev`: no restart and no frontend change. That includes new system directories, new inputs, operations, components and scenarios. A PM can watch the diagram and results update as you edit a definition, so keep each file write valid JSON where practical. A briefly invalid file is shown as "out of date" rather than breaking the app.

## Architecture

```
system.json ──validateSystem()──► SystemDefinition ──simulate(def, scenario)──► SimulationResult
scenarios.json ──validateScenarioFile()──► scenarios ─────────┘             └─► checkExpectations()
```

- `engine/schema.ts` holds the Zod schemas and the **supported vocabulary**: `NODE_TYPES`, `OPERATORS`, `ACTIONS`, `INPUT_TYPES`, `REFERENCE_SCOPES` and `ERROR_CODES`. It also runs the semantic validation and produces unreachable-node warnings.
- `engine/types.ts` holds inferred definition types, plus the trace and result types. The trace is the contract for the future UI.
- `engine/simulator.ts` holds `simulate()` (pure, deterministic) and `checkExpectations()`.
- `systems/<name>/` holds one directory per example system: `system.json`, `scenarios.json`, `requirements.md` and, optionally, `<name>.test.ts` (that system's business invariants). The directory is self-contained and can be copied or renamed as a unit.
- `scripts/simulate.ts` is the CLI. It is the only non-test code that does file I/O.
- `web/` is the workflow interface (React, Vite, React Flow, dagre). It **contains no business logic**: it calls `validateSystem`, `validateScenarioFile`, `simulate`, `checkExpectations` and `nodeTransitions` from the engine and only maps their output to the screen.
  - `web/src/lib/` holds pure, unit-tested modules:
    - `discovery` turns raw files into system entries;
    - `graph` and `layout` build the diagram;
    - `execution` maps a trace to nodes and edges;
    - `runConfig`, `reconcile` and `session` hold temporary edits and keep them consistent with live definition changes.
  - `web/src/lib/sources.ts` is the only Vite-specific code: it loads `systems/*/{system,scenarios}.json` as raw text through `import.meta.glob`. `web/vite.config.ts` adds `systems/` to the dev server's watcher.
- `tests/` holds two kinds of tests that must stay separate (see "Testing").

## Hard constraints

- **Engine changes need explicit authorisation** (see "Where changes go").
- **The definition is kept separate from the engine.** The engine must never reference a specific system (no transaction, currency or ledger logic in `engine/`). Behaviour belongs in JSON.
- **No `eval`, `Function`, dynamic `import`, or any execution of code or expressions from JSON.** Conditions are `{ left, op, right }`. Actions come from the fixed `ACTIONS` registry.
- **`simulate()` stays pure and deterministic:** no I/O, clock, randomness or global state. Each run deep-copies state, and the caller's inputs are never mutated.
- **No type coercion.** Comparisons and arithmetic follow the rules in the README. Integers must be safe integers. Money is in integer minor units.
- **Safe references.** Path segments are identifiers. `__proto__`, `prototype` and `constructor` are rejected. Lookups use `Object.hasOwn`.
- **Outcome `result` values are opaque strings.** Never special-case `accepted` or `rejected` in the engine.
- **No business logic in `web/`.** The frontend never evaluates conditions, branches or outcomes itself, and never special-cases a particular system, outcome or field name. Everything system-specific comes from the definition.
- **Out of scope:**
  - backend or server, database, external integrations, real money, embedded AI;
  - async processing, retries, parallel execution, real-time simulation;
  - in the interface: sequence diagrams, current-vs-proposed comparison, editing in the diagram, persisting UI edits.

  Flag requests that need these instead of building them.
- **Minimal dependencies:** the engine's runtime dependency is `zod` only. The interface adds `react`, `react-dom`, `@xyflow/react` and `@dagrejs/dagre` (plus `vite` and `@vitejs/plugin-react` for development). Ask before adding a dependency.
- **npm lockfile bug:** if a native-binding error (rolldown) appears after `npm install <pkg>`, regenerate the lockfile: `rm -rf node_modules package-lock.json && npm install` (npm/cli#4828).

## Where changes go

**Default: change only `systems/`.** PM requests ("add a fraud check", "time out to manual review", "support CHF") are met by editing JSON definitions, scenarios and requirements.

**Do not modify `engine/` or `web/` unless the user explicitly authorises an engine or interface change.** This applies even when an engine change looks small or convenient. If a request can't be expressed with the current vocabulary:
1. Stop before editing any engine file.
2. Explain what is missing (for example: an `and` condition, a new action, nested state).
3. Offer a definition-only workaround if one exists (for example: chained decisions instead of `and`).
4. Ask for authorisation.

Changes to `systems/*/scenarios.json` and to system scenario tests (`systems/<name>/<name>.test.ts`) don't need authorisation. Changes to framework tests, `tests/fixtures/`, `tests/helpers.ts`, `tests/system-helpers.ts`, `tests/boundaries.test.ts`, `tests/systems.test.ts`, `scripts/`, `web/` or project configuration do.

## Changing a system's behaviour (the usual task)

1. Read `systems/<name>/requirements.md` and `system.json`. Run `npm run simulate -- --list` to see the existing scenarios.
2. Edit `system.json`.
3. Update `requirements.md` so the business rules match.
4. Add or update scenarios in `scenarios.json`.
   - Set `expect.outcome` (or `expect.error`) and `expect.state`.
   - Use `visited`/`notVisited` to pin down the path.
   - For failure paths, assert that side effects did not happen, e.g. `reservedAmount` is 0 and downstream nodes are in `notVisited`.
5. Run `npm test`, `npm run typecheck`, and `npm run simulate -- <scenario>` for the scenarios you touched. Fix any unreachable-node warnings, or explain why they are acceptable.

### Definition cheat sheet

The full reference with an example of every node type is in the README. The rules below are the ones that most often trip up an edit.

- **Node types.** Every node needs `id`, `type` and `label`. It may also have a `description` and an owning `component`.
  - `trigger`: `next`. There must be exactly one.
  - `service`: `target` (a component ID), `operation` (an operation ID owned by that component), `next`.
  - `decision`: `condition: { left, op, right }`, `onTrue`, `onFalse`.
  - `action`: `action` (`add` or `subtract`), `args` (2 values), `assignTo` (a state key), `next`.
  - `stateUpdate`: `set: { <stateKey>: <value> }`, `next`.
  - `outcome`: `result` (any string), optional `reason`. There must be at least one.
- **Values.** A value is `{ "value": <literal> }` or `{ "ref": "input.x" | "state.x" | "responses.<operationId>.<field>" }`.
  - A `responses.*` reference is only valid after that operation's service node has run on the current path.
  - Operators are `eq`, `neq`, `gt`, `gte`, `lt`, `lte`, `in` and `hasType`. For `in`, `right` is `{ "value": [ ... ] }`. For `hasType`, `left` is a reference and `right` is `{ "value": "number" | "string" | "boolean" | "null" | "missing" }`.
  - There is no type coercion: compare numbers with numbers and strings with strings.
- **State.** Every key a node writes must already exist in `initialState`. State is flat and holds primitive values only.
- **Components and operations.** A new external dependency means a new component plus one or more operations. Each operation has a default mock `response`. Scenarios override that response via `mocks.<operationId>`.
- **Input.** A new input needs `{ type, label, description?, default? }`. Money is in integer minor units, using type `integer`.
- **Outcomes.** Keep the terminal `status` in state consistent with the outcome `result`. The example does this with a state update before every outcome.
- **Strict schemas.** Unknown keys are rejected, so a typo like `nxt` fails validation with its exact location. Read the reported path before changing anything else.
- **Cycles** are allowed, and `maxSteps` bounds them.
- **Service failures are data.** Model unavailability, timeouts and bad responses as response values (e.g. `status`) and branch to a business outcome. Never rely on an engine error (`status: "error"`) to represent a service failure. Mocks replace the whole default response, so a field may be absent or of the wrong type. Guard such fields with `hasType` before comparing them (see "Modelling service failures" in the README).

## Testing

There are two kinds of test. Keep them apart.

| | Framework tests | System scenario tests |
|---|---|---|
| Purpose | Engine and validation behaviour: semantics, errors, safety, trace format. | The business behaviour of one editable system. |
| Files | `tests/engine.test.ts`, `tests/validation.test.ts` | `tests/systems.test.ts` (generic, runs every `systems/*/scenarios.json`), `systems/<name>/<name>.test.ts` (that system's business invariants, kept with its definition) |
| Inputs | Inline systems (`minimalSystem()`) and frozen fixtures in `tests/fixtures/` (`loadReferenceSystem()`), via `tests/helpers.ts` | The real definitions in `systems/`, via `tests/system-helpers.ts` |
| Should break when | The engine's behaviour changes. | A system's business rules change. |

- **Framework tests must never read `systems/`.** `tests/boundaries.test.ts` fails if `tests/helpers.ts` or any top-level `*.test.ts` other than `systems.test.ts` imports `system-helpers` or has a path literal pointing into `systems/`. As a result, a PM-driven edit to `systems/` can only break system scenario tests.
- **`tests/fixtures/reference-flow.json` is frozen.** It is a realistic multi-step flow that uses every node type, and framework assertions pin its exact values (balances, node ids, reasons). Don't edit it to mirror business changes. If a framework test needs something new, prefer an inline system or a new fixture file over changing this one.
- **Business changes are covered by scenarios.** Add or adjust scenarios in `systems/<name>/scenarios.json`. `tests/systems.test.ts` picks them up automatically, so a new system directory is tested with no code change. Put cross-scenario business rules (e.g. "funds are only reserved on acceptance") in `systems/<name>/<name>.test.ts`. Load the system with `loadSystem(basename(import.meta.dirname))` from `tests/system-helpers.ts` so the directory stays portable. Update those rules when requirements change.
- **When a framework test fails after a `systems/` edit**, that is a boundary leak, not a reason to change the assertion. Report it.
- **Interface tests** are in `web/src/lib/*.test.ts` and run in Node (no DOM).
  - Most use the frozen `tests/fixtures/reference-flow.json` or inline systems, via `web/src/lib/test-fixtures.ts`.
  - The exception is `systems.smoke.test.ts`. It is generic over every directory in `systems/` and checks that each system's graph builds and every scenario's trace maps onto it. It makes no system-specific assertions, so a new system is covered automatically. If it fails after a `systems/` edit, the definition likely has a problem the interface can't draw. Report it rather than editing the test.

## Extending the engine (only with explicit authorisation)

- New operator: add it to `OPERATORS` in `schema.ts`, define its semantics in `compare()` in `simulator.ts`, document it in the README, and add tests. An operator that needs more than two resolved primitives (like `hasType`, which must see absent fields) is evaluated in the `decision` case of `executeNode()` instead, with validation in `ConditionSchema`.
- New action: add it to `ACTIONS` (with its arity) in `schema.ts`, implement it in `ACTION_IMPLEMENTATIONS` in `simulator.ts`, then document and test it. TypeScript enforces that the two lists match.
- New node type: add a schema to the `NodeSchema` union, a case in `executeNode()`, a `TraceEntry` variant, transition and value-source handling in `schema.ts`, CLI printing, README docs and tests.
- Keep every trace entry self-describing, so a UI can rebuild the execution path without re-running any logic.

## Conventions

- TypeScript is strict ESM with no build step. See "Testing" for how tests are organised.
- Error messages name the location (`nodes[3] (check-funds).condition.op`) and the offending value.
- Prefer clarity over cleverness. This codebase is read by PMs as well as engineers.
- Saved implementation plans live in `.claude/plans/`.
