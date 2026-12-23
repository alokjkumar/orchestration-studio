# CLAUDE.md

Guidance for Claude Code when working in this repository.

## What this is

Orchestration Studio lets Platform PMs describe system changes in natural language. Claude turns those descriptions into edits to **declarative JSON system definitions**, which a **generic simulation engine** executes. The engine is complete (Phase 1). **Phase 3 milestone 1** added a browser **workflow interface** (`web/`) that draws each system as a diagram and runs the engine live in the browser. **Milestone 2** added Workspace/Presenter modes, collapsible business-level **subprocesses** (optional `presentation.json`) and **component swimlanes**. The README is the authoritative reference for the schema, scenarios and results.

## Commands

```sh
npm test                 # vitest: framework, system scenario and web/ logic tests
npm run typecheck        # tsc for engine/tests/scripts, then for web/
npm run simulate -- <scenario> [--system <dir>] [--json] | --list
npm run dev              # workflow interface at http://localhost:5173 (live-reloads systems/)
npm run build            # static build of the interface into web/dist
```

Run `npm test`, `npm run typecheck` and `npm run simulate` before reporting work as done. Also run `npm run build` if `web/` changed.

**Edits to `systems/` show up live** in a running `npm run dev`: no restart and no frontend change. That includes new system directories, new inputs, operations, components, scenarios and `presentation.json` groupings. A PM can watch the diagram and results update as you edit a definition, so keep each file write valid JSON where practical. A briefly invalid file is shown as "out of date" rather than breaking the app.

## Architecture

```
system.json ──validateSystem()──► SystemDefinition ──simulate(def, scenario)──► SimulationResult
scenarios.json ──validateScenarioFile()──► scenarios ─────────┘             └─► checkExpectations()
```

- `engine/schema.ts` holds the Zod schemas and the **supported vocabulary**: `NODE_TYPES`, `OPERATORS`, `ACTIONS`, `INPUT_TYPES`, `REFERENCE_SCOPES` and `ERROR_CODES`. It also runs the semantic validation and produces unreachable-node warnings.
- `engine/types.ts` holds inferred definition types, plus the trace and result types. The trace is the contract for the future UI.
- `engine/simulator.ts` holds `simulate()` and `resume()` (both pure, deterministic), `checkExpectations()` and `isNodeVisit()`. Per-run context (state, latest responses and event payloads, per-operation invocation counters) is created inside each `simulate()` call, so nothing carries over between runs. A suspended run's context travels only in its plain-JSON checkpoint, which `resume()` checks for staleness and consistency before continuing.
- `systems/<name>/` holds one directory per example system: `system.json`, `scenarios.json`, `requirements.md` and, optionally, `presentation.json` (business-level subprocess groupings, display only) and `<name>.test.ts` (that system's business invariants). The directory is self-contained and can be copied or renamed as a unit.
- `scripts/simulate.ts` is the CLI. It is the only non-test code that does file I/O.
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
    - `viewState` holds per-mode view preferences (never simulation state).
  - `web/src/lib/sources.ts` is the only Vite-specific code: it loads `systems/*/{system,scenarios,presentation}.json` as raw text through `import.meta.glob`. `web/vite.config.ts` adds `systems/` to the dev server's watcher.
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
  - async processing beyond suspend/resume at a wait node for one declared event (no wait timeouts, "any of" waits, buffered early events, correlation, or persisted suspended runs), engine-level retry policies (retry loops in definitions are supported), parallel execution, real-time simulation, event queues and virtual clocks, input- or request-dependent mock responses, persistent state across runs;
  - in the interface: sequence diagrams, current-vs-proposed comparison, editing in the diagram, persisting UI edits, nested or overlapping subprocesses.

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

Changes to `systems/*/presentation.json`, `systems/*/scenarios.json` and to system scenario tests (`systems/<name>/<name>.test.ts`) don't need authorisation. Changes to framework tests, `tests/fixtures/`, `tests/helpers.ts`, `tests/system-helpers.ts`, `tests/boundaries.test.ts`, `tests/systems.test.ts`, `scripts/`, `web/` or project configuration do.

## Changing a system's behaviour (the usual task)

1. Read `systems/<name>/requirements.md` and `system.json`. Run `npm run simulate -- --list` to see the existing scenarios.
2. Edit `system.json`.
3. Update `requirements.md` so the business rules match. If the system has a `presentation.json`, keep its groupings in step (new nodes join their business step; renamed or removed nodes are updated). See "Presentation metadata".
4. Add or update scenarios in `scenarios.json`.
   - Set `expect.outcome` (or `expect.error`) and `expect.state`.
   - Use `visited`/`notVisited` to pin down the path.
   - For failure paths, assert that side effects did not happen, e.g. `reservedAmount` is 0 and downstream nodes are in `notVisited`.
5. Run `npm test`, `npm run typecheck`, and `npm run simulate -- <scenario>` for the scenarios you touched. Fix any unreachable-node warnings, or explain why they are acceptable.

### Definition cheat sheet

The full reference with an example of every node type is in the README. The rules below are the ones that most often trip up an edit.

- **Node types.** Every node needs `id`, `type` and `label`. It may also have a `description` and an owning `component`.
  - `trigger`: `next`. There must be exactly one.
  - `service`: `target` (a component ID), `operation` (an operation ID owned by that component), `next`. It may also have a `request`: a flat map of field → value (`{ "ref" }` / `{ "value" }`, primitives only). The request is resolved when the call is made and recorded in the trace; it never selects the mocked response.
  - `decision`: `condition: { left, op, right }`, `onTrue`, `onFalse`.
  - `action`: `action` (`add` or `subtract`), `args` (2 values), `assignTo` (a state key), `next`.
  - `stateUpdate`: `set: { <stateKey>: <value> }`, `next`.
  - `wait`: `event` (a declared event id), `next`. The run suspends here until the event is delivered (scenario `events`, or `resume()`).
  - `outcome`: `result` (any string), optional `reason`. There must be at least one.
- **Values.** A value is `{ "value": <literal> }` or `{ "ref": "input.x" | "state.x" | "responses.<operationId>.<field>" | "events.<eventId>.<field>" }`.
  - A `responses.*` reference is only valid after that operation's service node has run on the current path; an `events.*` reference only after that event has been received.
  - Operators are `eq`, `neq`, `gt`, `gte`, `lt`, `lte`, `in` and `hasType`. For `in`, `right` is `{ "value": [ ... ] }`. For `hasType`, `left` is a reference and `right` is `{ "value": "number" | "string" | "boolean" | "null" | "missing" }`.
  - There is no type coercion: compare numbers with numbers and strings with strings.
- **State.** Every key a node writes must already exist in `initialState`. State is flat and holds primitive values only.
- **Components and operations.** A new external dependency means a new component plus one or more operations. Each operation has a default mock `response`. Scenarios override that response via `mocks.<operationId>`:
  - with one object, returned on **every** call;
  - or with a **non-empty array** of objects, consumed **one per call**. Calls are counted per operation across all nodes, and the count restarts every run.

  A call after the last entry stops the run with `MOCK_SEQUENCE_EXHAUSTED`: the engine never repeats the last entry or falls back to the default. So a 1-entry sequence is not the same as a fixed response.
- **Events and waits.** A wait node needs a declared event in top-level `events`: `{ id, label, description?, payload: { <field>: { type, label, description?, default? } } }`. Every payload field is required on delivery (`default` only pre-fills the interface). Model alternative results as a payload field plus decisions, never as separate engine behaviour.
  - Scenarios list `events` in order (`[{ "event": "emailVerified", "payload": { … } }]`), delivered one per suspension. Assert a pause with `"expect": { "suspended": { "node": "<wait id>" } }` (exactly one of `outcome`, `error`, `suspended`).
  - A wrong event is `UNEXPECTED_EVENT`, a bad payload `INVALID_EVENT`, and leftover events after an outcome `UNEXPECTED_EVENT`. A previous event never satisfies a later wait.
  - The resumption is a lifecycle trace entry (`resume`), not a second visit of the wait node; both consume a step.
- **Input.** A new input needs `{ type, label, description?, default? }`. Money is in integer minor units, using type `integer`.
- **Outcomes.** Keep the terminal `status` in state consistent with the outcome `result`. The example does this with a state update before every outcome.
- **Strict schemas.** Unknown keys are rejected, so a typo like `nxt` fails validation with its exact location. Read the reported path before changing anything else.
- **Cycles** are allowed, and `maxSteps` bounds them.
- **Service failures are data.** Model unavailability, timeouts and bad responses as response values (e.g. `status`) and branch to a business outcome. Never rely on an engine error (`status: "error"`) to represent a service failure. Mocks replace the whole default response, so a field may be absent or of the wrong type. Guard such fields with `hasType` before comparing them (see "Modelling service failures" in the README).
- **Retries are orchestration logic in the definition**, never in the engine. Use existing primitives:
  - an attempt counter in `initialState`;
  - an `add` action to increment it;
  - a "retryable status?" decision;
  - an "attempts left?" decision that loops back to the service node, or to a second node calling the same operation.

  Test with mock sequences (`[{ "status": "timeout" }, { "status": "created", … }]`). Prove the bound with a sequence **longer** than the limit, asserting the failure outcome and the counter in `expect.state`. Don't rely on `MOCK_SEQUENCE_EXHAUSTED` for that: exhaustion means the scenario ran out of responses, not that the service failed. See "Modelling retries" in the README.

## Presentation metadata (`presentation.json`)

Optional, per system: `systems/<name>/presentation.json` groups executable nodes into business-level **subprocesses** that the interface can collapse. It is **display only**: the engine never reads it, `system.json` is never changed for it, and it must never be used to express behaviour. Full schema and rules: README, "Presentation metadata".

```json
{ "subprocesses": [ { "id": "verify-account", "label": "Verify account", "description": "…",
    "nodes": ["get-account-status", "…"], "exits": [ { "to": "rejected", "label": "Account not open" } ] } ] }
```

**Rules** (checked by `web/src/lib/presentation.ts`; a violating subprocess is shown uncollapsed with a warning):
- `id` is unique and is **not** a node id (so `check-funds` can't name a group containing node `check-funds`).
- At least 2 distinct, existing nodes. No `trigger` or `outcome` nodes.
- Non-overlapping: a node belongs to at most one subprocess. No nesting.
- All members have the same `component`.
- **Single entry:** every transition from outside the group lands on one member. **Connected:** every member is reachable from that entry inside the group. At least one exit.
- `exits[].to` must be a non-member that some member transitions to. Labels are optional. Write them as the exit's business meaning (e.g. "Insufficient funds" for the exit to `rejected`). The interface never generates a label, so an exit without one is unlabelled.

**Grouping for business intent.**
- Group by business step ("Verify account", "Assess fraud risk"), not by node type ("all decisions").
- A step's failure handling usually belongs to it: a `stateUpdate` such as `reject-…` / `hold-for-…` reached only from that step can go inside it.
- A node entered from two different steps (e.g. a shared `send-email` reached both from the SMS fallback and from "Recipient opted into email?") must start its own group or stay standalone. Putting the two entry points in one group breaks the single-entry rule.
- Keep genuine business branch points ("SMS requested?") standalone, so the collapsed diagram still shows the decision.

**Keeping it in step with `system.json`.**
- When you add a node inside a business step, add it to that step's `nodes`.
- When you rename or remove a node, update or remove its references (including `exits[].to`).
- `npm test` fails (`systems.smoke.test.ts`, "has no presentation problems") when a definition edit breaks a grouping.
- PM requests like "group the account checks as KYC", "split fraud into scoring and review" or "label the exit to rejected 'Insufficient funds'" are met by editing `presentation.json` only. No scenario or requirements change is needed, because behaviour does not change.

## Testing

There are two kinds of test. Keep them apart.

| | Framework tests | System scenario tests |
|---|---|---|
| Purpose | Engine and validation behaviour: semantics, errors, safety, trace format. | The business behaviour of one editable system. |
| Files | `tests/engine.test.ts`, `tests/validation.test.ts` | `tests/systems.test.ts` (generic, runs every `systems/*/scenarios.json`), `systems/<name>/<name>.test.ts` (that system's business invariants, kept with its definition) |
| Inputs | Inline systems (`minimalSystem()`) and frozen fixtures in `tests/fixtures/` (`loadReferenceSystem()`), via `tests/helpers.ts` | The real definitions in `systems/`, via `tests/system-helpers.ts` |
| Should break when | The engine's behaviour changes. | A system's business rules change. |

- **Frozen framework fixtures:** `tests/fixtures/reference-flow.json` (every synchronous node type), `tests/fixtures/service-interactions.json` (request payloads, a retry on one node, and a retry through a second node calling the same operation) and `tests/fixtures/async-flow.json` (two wait nodes, a repeated wait for the same event, payload references). All are frozen.
- **Framework tests must never read `systems/`.** `tests/boundaries.test.ts` fails if `tests/helpers.ts` or any top-level `*.test.ts` other than `systems.test.ts` imports `system-helpers` or has a path literal pointing into `systems/`. As a result, a PM-driven edit to `systems/` can only break system scenario tests.
- **`tests/fixtures/reference-flow.json` is frozen.** It is a realistic multi-step flow that uses every node type, and framework assertions pin its exact values (balances, node ids, reasons). Don't edit it to mirror business changes. If a framework test needs something new, prefer an inline system or a new fixture file over changing this one.
- **Business changes are covered by scenarios.** Add or adjust scenarios in `systems/<name>/scenarios.json`. `tests/systems.test.ts` picks them up automatically, so a new system directory is tested with no code change. Put cross-scenario business rules (e.g. "funds are only reserved on acceptance") in `systems/<name>/<name>.test.ts`. Load the system with `loadSystem(basename(import.meta.dirname))` from `tests/system-helpers.ts` so the directory stays portable. Update those rules when requirements change.
- **When a framework test fails after a `systems/` edit**, that is a boundary leak, not a reason to change the assertion. Report it.
- **Interface tests** are in `web/src/lib/*.test.ts` and run in Node (no DOM).
  - Most use the frozen fixtures (`reference-flow.json`, `service-interactions.json`) or inline systems, via `web/src/lib/test-fixtures.ts`.
  - The exception is `systems.smoke.test.ts`. It is generic over every directory in `systems/` and checks that each system's graph builds and every scenario's trace maps onto it. It also checks that `presentation.json` has no problems, cannot change any simulation result, and that every trace maps onto the collapsed and expanded presentations in both layouts. It makes no system-specific assertions, so a new system is covered automatically. If it fails after a `systems/` edit, the definition likely has a problem the interface can't draw. Report it rather than editing the test.

## Extending the engine (only with explicit authorisation)

- New operator: add it to `OPERATORS` in `schema.ts`, define its semantics in `compare()` in `simulator.ts`, document it in the README, and add tests. An operator that needs more than two resolved primitives (like `hasType`, which must see absent fields) is evaluated in the `decision` case of `executeNode()` instead, with validation in `ConditionSchema`.
- New action: add it to `ACTIONS` (with its arity) in `schema.ts`, implement it in `ACTION_IMPLEMENTATIONS` in `simulator.ts`, then document and test it. TypeScript enforces that the two lists match.
- New node type: add a schema to the `NodeSchema` union, a case in `executeNode()`, a `TraceEntry` variant, transition and value-source handling in `schema.ts`, CLI printing, README docs and tests.
- Keep every trace entry self-describing, so a UI can rebuild the execution path without re-running any logic.

## Branches

The full convention, with examples, is in `CONTRIBUTING.md`. Cut every branch from `main` and give it a prefix:

| Prefix | For |
|---|---|
| `feature/` | Changes to the harness: `engine/`, `web/`, `scripts/`, framework tests, tooling, configuration |
| `system/` | New or modified system prototypes under `systems/<name>/` (e.g. `system/customer-onboarding-email-verification`) |
| `fix/` | Bug fixes |
| `experiment/` | Technical experiments. Never merged into `main` as they are |
| `docs/` | Documentation only |

- Pick the prefix from the change's main purpose. Keep harness and system changes on separate branches: a system change that needs a harness change waits for a `feature/` branch.
- Commit, merge or tag only when asked. Merge with `--no-ff` ("Merge <branch>: <summary>"). Never push to a remote unless asked.
- **The workshop baseline is protected.** `systems/customer-onboarding` on `main` is the starting point for workshop participants. Do workshop extensions (email verification, retries, async continuation) on `system/customer-onboarding-<topic>` branches, and do not merge them, or change the baseline on `main`, without explicit approval.

## Conventions

- TypeScript is strict ESM with no build step. See "Testing" for how tests are organised.
- Error messages name the location (`nodes[3] (check-funds).condition.op`) and the offending value.
- Prefer clarity over cleverness. This codebase is read by PMs as well as engineers.
- Saved implementation plans live in `.claude/plans/`.
