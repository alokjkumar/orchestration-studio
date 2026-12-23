# Orchestration Studio: modelling guide

How to create and change system prototypes. It is written for whoever edits the definitions: a PM, an engineer, or an AI assistant acting on their behalf. It is plain Markdown and doesn't assume any particular assistant.

The complete format is in the [definition reference](reference.md). This guide covers the workflow and the rules that most often trip up an edit.

## The model

Every system lives in its own directory, `systems/<name>/`:

| File | Purpose |
|---|---|
| `system.json` | The **definition**: components, mocked operations, input fields, initial state and the nodes of the workflow. A generic engine executes it. |
| `scenarios.json` | **Scenarios**: named inputs and mock overrides, each with the expected outcome and state. This is how a system is tested. |
| `requirements.md` | The business rules in prose. Keep it in step with `system.json`. |
| `presentation.json` | Optional. Business-level groupings (subprocesses) for the diagram. Display only. |
| `<name>.test.ts` | Optional. Custom cross-scenario invariants (see "Testing"). |

The engine has a **fixed vocabulary**. It has no `eval`, no custom code, no expressions, and no business logic of its own. Everything a system does is in its JSON. If a request can't be expressed with the vocabulary in the reference:
1. Don't work around the framework, and never edit the installed framework package.
2. Explain what is missing (for example: an `and` condition, a new action, nested state).
3. Offer a definition-only workaround if one exists (for example: chained decisions instead of `and`).
4. Let the user decide.

Out of scope for definitions: real integrations, real money, persistence between runs, wait timeouts, "any of" waits, parallel branches, input-dependent mock responses and engine-level retry policies (retries are modelled in the definition; see below).

## Commands

In a workspace (the framework repo has `npm run` equivalents):

```sh
npx orchestration-studio open                                   # live diagram and simulation in the browser
npx orchestration-studio validate                               # check every system, scenario and presentation file
npx orchestration-studio test                                   # run every scenario's expectations (+ custom tests)
npx orchestration-studio test --scenarios-only                  # scenarios only; never runs workspace code
npx orchestration-studio simulate <scenario> --system <name>    # one scenario, with its full trace
npx orchestration-studio list --system <name>                   # a system's scenarios
```

**Edits show up live** in an open interface: no restart, including new system directories, scenarios and `presentation.json` groupings. Keep each file write valid JSON where practical. A briefly invalid file is shown as "out of date" rather than breaking anything.

## Changing a system's behaviour (the usual task)

1. Read `systems/<name>/requirements.md` and `system.json`. Run `list --system <name>` to see the existing scenarios.
2. Edit `system.json`.
3. Update `requirements.md` so the business rules match. If the system has a `presentation.json`, keep its groupings in step: new nodes join their business step, and renamed or removed nodes are updated. See "Presentation metadata".
4. Add or update scenarios in `scenarios.json`.
   - Set `expect.outcome` (or `expect.error`) and `expect.state`.
   - Use `visited`/`notVisited` to pin down the path.
   - For failure paths, assert that side effects did not happen, e.g. `reservedAmount` is 0 and downstream nodes are in `notVisited`.
5. Run `validate`, `test` and `simulate <scenario> --system <name>` for the scenarios you touched. Fix any unreachable-node warnings, or explain why they are acceptable.

To create a new system, add a new directory under `systems/` with at least `system.json` and `scenarios.json`. It appears in the interface automatically.

## Definition cheat sheet

- **Node types.** Every node needs `id`, `type` and `label`. It may also have a `description` and an owning `component`.
  - `trigger`: `next`. There must be exactly one.
  - `service`: `target` (a component ID), `operation` (an operation ID owned by that component), `next`. It may also have a `request`: a flat map of field → value (`{ "ref" }` / `{ "value" }`, primitives only). The request is resolved when the call is made and recorded in the trace; it never selects the mocked response.
  - `decision`: `condition: { left, op, right }`, `onTrue`, `onFalse`.
  - `action`: `action` (`add` or `subtract`), `args` (2 values), `assignTo` (a state key), `next`.
  - `stateUpdate`: `set: { <stateKey>: <value> }`, `next`.
  - `wait`: `event` (a declared event id), `next`. The run suspends here until the event is delivered (scenario `events`, or in the interface).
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
- **Outcomes.** Keep the terminal `status` in state consistent with the outcome `result`, e.g. with a state update before every outcome.
- **Strict schemas.** Unknown keys are rejected, so a typo like `nxt` fails validation with its exact location. Read the reported path before changing anything else.
- **Cycles** are allowed, and `maxSteps` bounds them.
- **Service failures are data.** Model unavailability, timeouts and bad responses as response values (e.g. `status`) and branch to a business outcome. Never rely on an engine error (`status: "error"`) to represent a service failure. Mocks replace the whole default response, so a field may be absent or of the wrong type. Guard such fields with `hasType` before comparing them (see "Modelling service failures" in the reference).
- **Retries are orchestration logic in the definition**, never in the engine. Use existing primitives:
  - an attempt counter in `initialState`;
  - an `add` action to increment it;
  - a "retryable status?" decision;
  - an "attempts left?" decision that loops back to the service node, or to a second node calling the same operation.

  Test with mock sequences (`[{ "status": "timeout" }, { "status": "created", … }]`). Prove the bound with a sequence **longer** than the limit, asserting the failure outcome and the counter in `expect.state`. Don't rely on `MOCK_SEQUENCE_EXHAUSTED` for that: exhaustion means the scenario ran out of responses, not that the service failed. See "Modelling retries" in the reference.

## Presentation metadata (`presentation.json`)

Optional, per system. It groups executable nodes into business-level **subprocesses** that the interface can collapse. It is **display only**: the engine never reads it, `system.json` is never changed for it, and it must never be used to express behaviour. Full schema: reference, "Presentation metadata".

```json
{ "subprocesses": [ { "id": "verify-account", "label": "Verify account", "description": "…",
    "nodes": ["get-account-status", "…"], "exits": [ { "to": "rejected", "label": "Account not open" } ] } ] }
```

**Rules.** A subprocess that breaks one is shown uncollapsed with a warning, and `validate` reports it.
- `id` is unique and is **not** a node id (so `check-funds` can't name a group containing node `check-funds`).
- At least 2 distinct, existing nodes. No `trigger` or `outcome` nodes.
- Non-overlapping: a node belongs to at most one subprocess. No nesting.
- All members have the same `component`.
- **Single entry:** every transition from outside the group lands on one member. **Connected:** every member is reachable from that entry inside the group. At least one exit.
- `exits[].to` must be a non-member that some member transitions to. Labels are optional. Write them as the exit's business meaning (e.g. "Insufficient funds" for the exit to `rejected`). The interface never generates a label.

**Grouping for business intent.**
- Group by business step ("Verify account", "Assess fraud risk"), not by node type ("all decisions").
- A step's failure handling usually belongs to it: a `stateUpdate` such as `reject-…` reached only from that step can go inside it.
- A node entered from two different steps must start its own group or stay standalone. Putting the two entry points in one group breaks the single-entry rule.
- Keep genuine business branch points ("SMS requested?") standalone, so the collapsed diagram still shows the decision.

**Keeping it in step with `system.json`.** When you add a node inside a business step, add it to that step's `nodes`. When you rename or remove a node, update or remove its references (including `exits[].to`). Requests like "group the account checks as KYC" or "label the exit to rejected 'Insufficient funds'" are met by editing `presentation.json` only. No scenario or requirements change is needed, because behaviour does not change.

## Testing

**Declarative scenarios are the default.** `orchestration-studio test` validates every system (errors, unreachable-node warnings and presentation problems all fail it) and checks every scenario's expectations. It needs no TypeScript and runs no workspace code. Prefer adding a scenario over writing code.

**Custom TypeScript tests are optional.** They are for rules that span scenarios, e.g. "funds are only reserved on acceptance". Put them in `systems/<name>/<name>.test.ts` and import only from the package's public API:

```ts
import { describe, expect, it } from "vitest";
import { simulate } from "orchestration-studio";
import { loadSystemDir } from "orchestration-studio/testing";

const { name, definition, warnings, scenarios } = loadSystemDir(import.meta.dirname);

describe.each(scenarios.map((s) => [s.name, s] as const))(`${name}: %s`, (_n, scenario) => {
  const result = simulate(definition, scenario);
  it("never reserves funds unless accepted", () => {
    if (result.status === "completed" && result.outcome.result !== "accepted") expect(result.finalState?.reservedAmount).toBe(0);
  });
});
```

- `loadSystemDir(dir)` validates the system and its scenarios and throws with every problem listed. It never uses a relative path into the framework, so the directory can be copied between workspaces.
- They need `vitest` in the workspace (`init --with-tests` adds it, or run `npm install -D vitest`).
- **Custom tests are code.** `orchestration-studio test` runs them with your user's permissions, so review tests you didn't write before running them. `test --scenarios-only` skips them. Opening a workspace in the browser never runs them.
- Older system tests that import `../../engine/...` or `../../tests/system-helpers` need their imports changed to the form above.

## Workspaces

- A workspace is any directory with a `systems/` directory. It may be a Git repository, and may also contain other files. Orchestration Studio reads only `systems/<name>/{system,scenarios,presentation}.json` to show the interface, and never writes anything.
- The framework version is pinned exactly in the workspace's `package.json`. This guide and the reference are installed with it (`npx orchestration-studio docs`), so they always match the engine that runs your systems.
- `systems/` and the system directories must be real directories. Symbolic links are not followed.
