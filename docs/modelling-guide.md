# Orchestration Studio: modelling guide

How to create and change system prototypes. It is written for whoever edits the definitions: a PM, an engineer, or an AI assistant acting on their behalf. It is plain Markdown and doesn't assume any particular assistant.

The complete format is in the [definition reference](reference.md). This guide covers the principles, the workflow and the rules that most often trip up an edit.

## Principles

A system prototype describes **how a system behaves**, at the level a product conversation needs, so that it can be simulated, tested and shown. It is not an implementation.

- **Model behaviour, not implementation.** Each node is a business step: a service interaction, a business decision, a business record or an outcome. Leave out plumbing such as type checks, counters and status bookkeeping.
- **Trust declared contracts.** Each operation declares what it can return. The engine rejects anything else before it reaches the workflow, so the workflow never re-checks it.
- **Keep three kinds of failure apart.** A response that breaks a contract is a scenario error. A technical failure (`timeout`, `unavailable`) and a business answer (`declined`) are declared statuses that the workflow routes to an outcome.
- **One decision per business question.** Use compound conditions and multi-way decisions rather than chains of yes/no checks.
- **Declare policies.** A retry is a property of the service call, not a loop you build.
- **Record business state, not the outcome twice.** State holds data the business cares about (a balance, an ID). The outcome, with its reason, is the result.
- **Keep interactions, ownership and decisions explicit.** Every call names its target component and operation; every step names the component that owns it.
- **Show behaviour with scenarios.** Each rule is demonstrated by a scenario with an expected outcome, state and calls.
- **Present without changing behaviour.** Groupings for the diagram (`presentation.json`) never affect simulation.

A simulation is a model. Services are deterministic mocks, and nothing real is called. A behaviour that holds in the simulator, such as a retry, says nothing about whether the real service supports it (see "Simulation is not production" in the reference).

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
2. Explain what is missing (for example: a new function, a list in state, a retry delay).
3. Offer a definition-only workaround if one exists (for example: a cycle in the definition instead of a loop construct).
4. Let the user decide.

Out of scope for definitions: real integrations, real money, persistence between runs, wait timeouts, "any of" waits, parallel branches, input-dependent mock responses, retry delays or backoff, general loops and collections. (A retry is declared on the service node, and other loops are cycles in the definition; see below.)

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
   - Use `expect.calls` (and `callOrder` where order matters) for the services that must or must not be called; they survive restructuring. Use `visited`/`notVisited` for paths that matter to the business and involve no service call.
   - For failure paths, assert that side effects did not happen in both senses: the call did not occur (`"calls": { "reserveFunds": 0 }`) **and** nothing was recorded (`reservedAmount` is 0). They are different guarantees.
5. Run `validate`, `test` and `simulate <scenario> --system <name>` for the scenarios you touched. Fix any warnings (unreachable nodes or branches, retries on every status), or explain why they are acceptable.

To create a new system, add a new directory under `systems/` with at least `system.json` and `scenarios.json`. It appears in the interface automatically.

## Definition cheat sheet

- **Node types.** Every node needs `id`, `type` and `label`. It may also have a `description` and an owning `component`.
  - `trigger`: `next`. There must be exactly one.
  - `service`: `target` (a component ID), `operation` (an operation ID owned by that component), `next`. A `request` (field → value) when the operation declares one. An optional `retry: { on: [<statuses>], maxAttempts: 2–10 }`.
  - `decision`, in one of three forms:
    - binary: `condition`, `onTrue`, `onFalse`. A condition is `{ left, op, right }`, or `{ "all": [...] }`, `{ "any": [...] }` (2+ conditions each) or `{ "not": <condition> }`; evaluated left to right, short-circuiting.
    - match: `match: { "ref": … }`, `cases: [{ "is": <value or list>, "to", "label"? }]` (or `{ "missing": true, "to" }`), optional `otherwise: { "to", "label"? }`. Exhaustive over the field's declared values.
    - rules: `rules: [{ "when": <condition>, "to", "label"? }]` and a required `otherwise`. The first true rule wins.
  - `stateUpdate`: `set: { <stateKey>: <value> }`, `next`.
  - `wait`: `event` (a declared event id), `next`. The run suspends here until the event is delivered (scenario `events`, or in the interface).
  - `outcome`: `result` (any string), optional `reason`, optional `set: { <stateKey>: <value> }` written as the run ends. There must be at least one.
- **Values.** A value is `{ "value": <literal> }`, `{ "ref": "input.x" | "state.x" | "responses.<operationId>.<field>" | "events.<eventId>.<field>" }`, or a computation `{ "add": [<value>, <value>] }` / `{ "subtract": [<value>, <value>] }` (safe integers, nested at most 3 levels).
  - A `responses.*` reference is only valid after that operation's service node has run on the current path; an `events.*` reference only after that event has been received. A field declared only under some statuses can only be read when the response has one of them: route on the status first.
  - Operators are `eq`, `neq`, `gt`, `gte`, `lt`, `lte`, `in` and `hasType`. For `in`, `right` is `{ "value": [ ... ] }`. For `hasType`, `left` is a reference and `right` is `{ "value": "number" | "string" | "boolean" | "null" | "missing" }`; with contracts it is only needed to test an optional field.
  - There is no type coercion: compare numbers with numbers and strings with strings.
- **State.** Every key a node writes must already exist in `initialState`. State is flat and holds primitive values only. Keep business data there, not a copy of the outcome.
- **Components and operations.** A new external dependency means a new component plus one or more operations. Each operation declares its **contract** and a `default` mock:

  ```json
  { "id": "checkStock", "component": "inventory", "label": "Check stock",
    "request": { "sku": { "type": "string" }, "quantity": { "type": "integer", "min": 1 } },
    "response": { "status": {
      "in_stock":     { "label": "In stock", "fields": {
                          "available": { "type": "integer", "min": 0 },
                          "warehouse": { "type": "string", "values": ["north", "south"], "optional": true } } },
      "out_of_stock": { "label": "Out of stock" },
      "unavailable":  { "label": "Service unavailable" },
      "timeout":      { "label": "Timed out" } } },
    "default": { "status": "in_stock", "available": 10, "warehouse": "north" } }
  ```

  Fields have a `type` and optionally `values`, `min`/`max` (numbers) and `optional: true`. `response.fields` are in every response; each status adds its own `fields`. Declare every status the service can really return, including technical ones (`timeout`, `unavailable`).

  Scenarios override the default via `mocks.<operationId>`, and every mock must satisfy the contract (otherwise `INVALID_SCENARIO`, nothing runs):
  - with one object, returned on **every** call;
  - or with a **non-empty array** of objects, consumed **one per call**. Calls are counted per operation across all nodes, and the count restarts every run.

  A call after the last entry stops the run with `MOCK_SEQUENCE_EXHAUSTED`: the engine never repeats the last entry or falls back to the default. So a 1-entry sequence is not the same as a fixed response.
- **Events and waits.** A wait node needs a declared event in top-level `events`: `{ id, label, description?, payload: { <field>: { type, label, description?, values?, default? } } }`. Every payload field is required on delivery (`default` only pre-fills the interface). Model alternative results as a payload field with `values` plus a `match`, never as separate engine behaviour.
  - Scenarios list `events` in order (`[{ "event": "paymentAuthorised", "payload": { … } }]`), delivered one per suspension. Assert a pause with `"expect": { "suspended": { "node": "<wait id>" } }` (exactly one of `outcome`, `error`, `suspended`).
  - A wrong event is `UNEXPECTED_EVENT`, a bad payload `INVALID_EVENT`, and leftover events after an outcome `UNEXPECTED_EVENT`. A previous event never satisfies a later wait.
  - The resumption is a lifecycle trace entry (`resume`), not a second visit of the wait node; both consume a step.
- **Input.** A new input needs `{ type, label, description?, default? }`. Money is in integer minor units, using type `integer`. Keep business validation of input (empty, unsupported currency) in the workflow as decisions: rejecting a request is business behaviour.
- **Strict schemas.** Unknown keys are rejected, so a typo like `nxt` fails validation with its exact location. Read the reported path before changing anything else.
- **Cycles** are allowed, and `maxSteps` bounds them.

## Modelling conventions

- **One outcome per business result and reason.** Give each reason its own outcome node with a literal reason (`rejected-insufficient-funds`: result `rejected`, reason `insufficient_funds`). The diagram then shows every reason, and Presenter mode can group them by result. The outcome is the terminal record: don't mirror it in a state `status` or `reason`.
- **Trust the contract.** A response that reaches the workflow always matches its contract, so don't add decisions that check a type, a range or an unknown status. If the business needs to know about a value, declare it (a status, `values`, `min`/`max`) and route on it.
- **Service failures are data.** Unavailability, timeouts and refusals are declared statuses that you route to a business outcome. Never rely on an engine error (`status: "error"`) to represent a service failure. A malformed response is not a failure the workflow handles: it is a scenario that breaks the contract.
- **Use the form that matches the question.**
  - A yes/no question: binary. Combine conditions with `all`/`any` rather than chaining decisions or repeating the same check on two paths.
  - "What did the service say?": `match` on the status, one case per business meaning (`{ "is": ["unavailable", "timeout"] }` for "can't answer").
  - "Report the first problem found": `rules`, in the order the requirements give.
- **Optional fields and exhaustiveness.** An absent value never counts as a covered value. When you `match` on an `optional` field, add a `{ "missing": true, "to": … }` case or `otherwise`; `validate` names any match that misses a declared value or the absent case. Adding a status to a contract makes `validate` list every match that must handle it.
- **Retries are declared on the service node**: `"retry": { "on": ["timeout", "unavailable"], "maxAttempts": 3 }`.
  - Choose `on` deliberately: retry technical failures, not business answers. Retrying on every status is a warning.
  - After the last attempt the run continues with the last response, so the decision after the call still routes `timeout` (exhaustion is never hidden).
  - The allowance is per **visit**: re-entering the node later starts again at attempt 1, while the operation's call count (and its mock sequence) carries on.
  - A simulated retry is not a production claim. It does not mean the real operation is safe or idempotent to repeat; write that assumption down (in `requirements.md` or the operation's `description`).
  - Test with mock sequences (`[{ "status": "timeout" }, { "status": "in_stock", "available": 10 }]`) and `expect.calls`. Prove the bound with a sequence **longer** than `maxAttempts`, asserting the failure outcome and the call count. Don't rely on `MOCK_SEQUENCE_EXHAUSTED` for that: exhaustion means the scenario ran out of responses, not that the service failed.
  - A hand-built loop (counter, `add`, decisions) is still possible when a retry must go through a different node. See "Modelling retries" in the reference.
- **State updates** are for real business records (a balance observed, an ID). Compute a value where it is used (`set`, an outcome's `set`, a request) rather than in a separate step.

## Presentation metadata (`presentation.json`)

Optional, per system. It groups executable nodes into business-level **subprocesses** that the interface can collapse. It is **display only**: the engine never reads it, `system.json` is never changed for it, and it must never be used to express behaviour. Full schema: reference, "Presentation metadata".

```json
{ "subprocesses": [ { "id": "verify-account", "label": "Verify account", "description": "…",
    "nodes": ["get-account-status", "route-account-status"], "exits": [ { "to": "rejected-account-invalid-status", "label": "Account not open" } ] } ] }
```

**Rules.** A subprocess that breaks one is shown uncollapsed with a warning, and `validate` reports it.
- `id` is unique and is **not** a node id (so `check-funds` can't name a group containing node `check-funds`).
- At least 2 distinct, existing nodes. No `trigger` or `outcome` nodes.
- Non-overlapping: a node belongs to at most one subprocess. No nesting.
- All members have the same `component`.
- **Single entry:** every transition from outside the group lands on one member. **Connected:** every member is reachable from that entry inside the group. At least one exit.
- `exits[].to` must be a non-member that some member transitions to. Labels are optional. Write them as the exit's business meaning (e.g. "Insufficient funds" for the exit to `rejected-insufficient-funds`). The interface never generates a label.

**Grouping for business intent.**
- Group by business step ("Verify account", "Assess fraud risk"), not by node type ("all decisions").
- A step is usually a service call plus the decision that routes its result (`get-account-status` + `route-account-status`). Outcomes always stay outside, as exits.
- A step that is a single `match` or `rules` decision needs no group: a subprocess has at least 2 nodes.
- A node entered from two different steps must start its own group or stay standalone. Putting the two entry points in one group breaks the single-entry rule.
- Keep genuine business branch points ("SMS requested?") standalone, so the collapsed diagram still shows the decision.

**Keeping it in step with `system.json`.** When you add a node inside a business step, add it to that step's `nodes`. When you rename or remove a node, update or remove its references (including `exits[].to`). Requests like "group the account checks as KYC" or "label the exit to rejected-insufficient-funds 'Insufficient funds'" are met by editing `presentation.json` only. No scenario or requirements change is needed, because behaviour does not change.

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

## Workspaces

- A workspace is any directory with a `systems/` directory. It may be a Git repository, and may also contain other files. Orchestration Studio reads only `systems/<name>/{system,scenarios,presentation}.json` to show the interface, and never writes anything.
- The framework version is pinned exactly in the workspace's `package.json`. This guide and the reference are installed with it (`npx orchestration-studio docs`), so they always match the engine that runs your systems.
- `systems/` and the system directories must be real directories. Symbolic links are not followed.
