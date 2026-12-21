# CLAUDE.md

Guidance for Claude Code when working in this repository.

## What this is

Orchestration Studio lets Platform PMs describe system changes in natural language. Claude turns those descriptions into edits to **declarative JSON system definitions**, which a **generic simulation engine** executes. We are in **Phase 1: simulation engine proof of concept**. There is no frontend yet. The README is the authoritative reference for the schema, scenarios and results.

## Commands

```sh
npm test                 # vitest: scenarios, validation, engine
npm run typecheck        # tsc --noEmit
npm run simulate -- <scenario> [--system <dir>] [--json] | --list
```

Run all three before reporting work as done.

## Architecture

```
system.json ──validateSystem()──► SystemDefinition ──simulate(def, scenario)──► SimulationResult
scenarios.json ──validateScenarioFile()──► scenarios ─────────┘             └─► checkExpectations()
```

- `engine/schema.ts` holds the Zod schemas and the **supported vocabulary**: `NODE_TYPES`, `OPERATORS`, `ACTIONS`, `INPUT_TYPES`, `REFERENCE_SCOPES` and `ERROR_CODES`. It also runs the semantic validation and produces unreachable-node warnings.
- `engine/types.ts` holds inferred definition types, plus the trace and result types. The trace is the contract for the future UI.
- `engine/simulator.ts` holds `simulate()` (pure, deterministic) and `checkExpectations()`.
- `systems/<name>/` holds one directory per example system: `system.json`, `scenarios.json` and `requirements.md`.
- `scripts/simulate.ts` is the CLI. It is the only code that does file I/O.

## Hard constraints

- **Engine changes need explicit authorisation** (see "Where changes go").
- **The definition is kept separate from the engine.** The engine must never reference a specific system (no transaction, currency or ledger logic in `engine/`). Behaviour belongs in JSON.
- **No `eval`, `Function`, dynamic `import`, or any execution of code or expressions from JSON.** Conditions are `{ left, op, right }`. Actions come from the fixed `ACTIONS` registry.
- **`simulate()` stays pure and deterministic:** no I/O, clock, randomness or global state. Each run deep-copies state, and the caller's inputs are never mutated.
- **No type coercion.** Comparisons and arithmetic follow the rules in the README. Integers must be safe integers. Money is in integer minor units.
- **Safe references.** Path segments are identifiers. `__proto__`, `prototype` and `constructor` are rejected. Lookups use `Object.hasOwn`.
- **Outcome `result` values are opaque strings.** Never special-case `accepted` or `rejected` in the engine.
- **Out of scope:** frontend, diagrams, backend or server, database, external integrations, real money, async processing, retries, parallel execution, and real-time simulation. Flag requests that need these instead of building them.
- **Minimal dependencies:** runtime is `zod` only. Ask before adding a dependency.

## Where changes go

**Default: change only `systems/`.** PM requests ("add a fraud check", "time out to manual review", "support CHF") are met by editing JSON definitions, scenarios and requirements.

**Do not modify `engine/` unless the user explicitly authorises an engine change.** This applies even when an engine change looks small or convenient. If a request can't be expressed with the current vocabulary:
1. Stop before editing any engine file.
2. Explain what is missing (for example: an `and` condition, a new action, nested state).
3. Offer a definition-only workaround if one exists (for example: chained decisions instead of `and`).
4. Ask for authorisation.

Changes to `tests/` that only add or adjust scenarios don't need authorisation. Changes to the engine test suites, `scripts/` or project configuration do.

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
  - Operators are `eq`, `neq`, `gt`, `gte`, `lt`, `lte` and `in`. For `in`, `right` is `{ "value": [ ... ] }`.
  - There is no type coercion: compare numbers with numbers and strings with strings.
- **State.** Every key a node writes must already exist in `initialState`. State is flat and holds primitive values only.
- **Components and operations.** A new external dependency means a new component plus one or more operations. Each operation has a default mock `response`. Scenarios override that response via `mocks.<operationId>`.
- **Input.** A new input needs `{ type, label, description?, default? }`. Money is in integer minor units, using type `integer`.
- **Outcomes.** Keep the terminal `status` in state consistent with the outcome `result`. The example does this with a state update before every outcome.
- **Strict schemas.** Unknown keys are rejected, so a typo like `nxt` fails validation with its exact location. Read the reported path before changing anything else.
- **Cycles** are allowed, and `maxSteps` bounds them.

## Extending the engine (only with explicit authorisation)

- New operator: add it to `OPERATORS` in `schema.ts`, define its semantics in `compare()` in `simulator.ts`, document it in the README, and add tests.
- New action: add it to `ACTIONS` (with its arity) in `schema.ts`, implement it in `ACTION_IMPLEMENTATIONS` in `simulator.ts`, then document and test it. TypeScript enforces that the two lists match.
- New node type: add a schema to the `NodeSchema` union, a case in `executeNode()`, a `TraceEntry` variant, transition and value-source handling in `schema.ts`, CLI printing, README docs and tests.
- Keep every trace entry self-describing, so a UI can rebuild the execution path without re-running any logic.

## Conventions

- TypeScript is strict ESM with no build step. Tests are in `tests/*.test.ts`, and engine tests build small inline systems (`minimalSystem()` in `tests/helpers.ts`) rather than depending on the example.
- Error messages name the location (`nodes[3] (check-funds).condition.op`) and the offending value.
- Prefer clarity over cleverness. This codebase is read by PMs as well as engineers.
- Saved implementation plans live in `.claude/plans/`.
