# Orchestration Studio

An AI-native prototyping harness that lets Platform Product Managers model, simulate, test and communicate system behaviour without writing code.

You describe a proposed system change to Claude Code in plain language. Claude edits a **declarative JSON system definition**, and a **reusable simulation engine** executes it against **scenarios**, producing a full execution trace. A **browser-based workflow interface** shows the definition as a diagram and visualises each run, updating live as the definition changes.

> **Status:** the engine is complete (Phase 1), with service request payloads and sequential mock responses added for modelling retries. Phase 3 adds the workflow interface, Presenter mode, subprocesses and swimlanes. There is no backend server, database or external integration, and the interface is a local development tool. All services are deterministic mocks, and no real financial transactions take place.

## Installation

Requires Node.js 20 or newer.

```sh
npm ci          # installs exact versions from package-lock.json
```

## Usage

```sh
npm test                                          # run all automated tests
npm run typecheck                                 # TypeScript type checking
npm run simulate -- --list                        # list scenarios of the default system
npm run simulate -- <scenario>                    # run a scenario and print its trace
npm run simulate -- <scenario> --json             # print the raw result as JSON
npm run simulate -- <scenario> --system <dir>     # use another system directory
npm run dev                                       # start the workflow interface (http://localhost:5173)
npm run build                                     # static build of the interface (web/dist)
```

A system directory contains `system.json` and `scenarios.json`. The CLI exits with:
- `0` if the result meets the scenario's expectations
- `1` if it does not
- `2` for usage, file or validation errors

The default system is `systems/transaction-processing`. The printed report has the following shape (abridged, with placeholders):

```
Execution trace
   <step>. <nodeType>  <label>  [<owning component>]
        <what the node did: resolved condition, service call and response, state change, ...>
        <via> → <next node id>
   ...
State changes
  step <n>  <node id>  <key>: <before> → <after>

Outcome:   <RESULT> (reason: <reason>) after <n> steps
Final state: <key>=<value> ...
Expectation: met | not met (with each unmet expectation listed)
```

For the current behaviour of a system, read its `requirements.md` or run its scenarios. This README describes only the format.

### Using the engine from code

```ts
import { simulate, checkExpectations } from "./engine/simulator";

// input: values for declared input fields (others use defaults)
// mocks: per-operation response overrides for this run only
const result = simulate(systemJson, { input: { amount: 2500 }, mocks: { getBalance: { availableBalance: 1000 } } });
if (result.status === "completed") console.log(result.outcome.result, result.outcome.reason);
const failures = checkExpectations(result, scenario.expect); // [] when every expectation is met

// A run that reaches a wait node with no event to deliver is suspended. resume() continues it:
// pure, and the same checkpoint can be resumed any number of times (e.g. to explore alternatives).
if (result.status === "suspended") {
  const next = resume(systemJson, result.checkpoint, { event: "emailVerified", payload: { outcome: "verified" } });
  if (next.accepted) console.log(next.result.status); // "completed", "error" or "suspended" again
  else console.log(next.rejection.code);            // e.g. UNEXPECTED_EVENT: nothing advanced
}
```

## Workflow interface

`npm run dev` starts a local browser interface for exploring systems. It runs the same engine in the browser; there is no server-side logic and nothing is saved.

- **Discovery.** Every `systems/<dir>/` that contains a `system.json` appears in the System picker, with its scenarios in the Scenario picker. Adding a system needs no frontend change.
- **Diagram.** The definition is drawn as a directed graph with automatic layout (vertical or horizontal), so definitions contain no coordinates.
  - Node types differ by shape and label. Decision branches are labelled `true` / `false`, and component ownership is shown as coloured chips.
  - The executed path is highlighted with step numbers, and untaken nodes are faded.
  - Toolbar: **Workflow / Swimlanes**, **Collapse all / Expand all** (subprocesses), **Full workflow / Executed path only**, **Vertical / Horizontal**, **Fit**, **Fit executed path**. The controls are independent of one another.
  - The initial view starts at the trigger at a legible zoom for screen sharing.
- **Simulation controls.** Inputs are generated from the system's input metadata, and every service operation has a mocked response you can customise.
  - **Advanced options** expose omitted inputs, raw JSON values, and per-field types for mocked responses (text, number, true/false, null, JSON, or **missing**). Null and absent fields stay distinct.
  - **Response sequences.** "Respond differently on each call" turns an operation's mock into an ordered list: Call 1, Call 2, and so on. Each call is edited with the same field editor, so no JSON is needed.
    - Calls can be added, removed and reordered. A sequence always keeps at least one call.
    - "Use for every call" on a chosen call goes back to a fixed response, keeping exactly that call's response.
    - The card says whether the mock is a "fixed response", a "sequence of 1" (a second call stops the simulation) or a "sequence of N".
  - **Reset to scenario** discards temporary edits. Edits are never written to disk.
- **Live simulation.** The result is recomputed instantly whenever the definition, the scenario or an input changes; there is no Run button.
  - A **business outcome** (any `result`, such as `accepted` or `pending_review`) is shown separately from a **simulation error** (the engine could not execute the definition).
  - While any input is malformed (e.g. `12a` in a number field), no result is shown.
  - Scenario expectations are checked when the scenario is unmodified.
  - Service calls show their resolved **request** and **response**. The response's source is shown as default, fixed scenario response, or "sequence response 2 of 3". The trace and inspector number an operation's calls ("call #2", counted across every step that calls it). Nodes, call stubs and collapsed subprocesses show "×N" when they made a call more than once, counting only their own calls.
- **Live updates.** Edits to `systems/*/system.json`, `scenarios.json` and `presentation.json` appear without a reload. A `presentation.json` edit only redraws the diagram; it never touches the simulation session. This includes new or deleted system directories.
  - Temporary edits are reconciled with the change:
    - values you haven't changed reload from the scenario file;
    - new inputs and operations are added;
    - removed ones are dropped;
    - your edits are kept while still compatible;
    - every discarded edit is announced in a banner.
  - A temporarily invalid file shows the last valid diagram, dimmed, with its errors, and no simulation result.
- **Workspace and Presenter modes.** The switch in the top bar changes only how the system is shown. Both modes share one simulation: the selected scenario, temporary inputs and mocked responses survive a mode switch. Each mode remembers its own view preferences (layout, collapse state, path view, direction).
  - **Workspace** is the detailed interface: simulation controls, trace, node inspector and state.
  - **Presenter** is for stakeholder screen sharing. It has a full-width canvas, large business labels, subprocesses collapsed on first use, a concise outcome banner (outcome, reason, ✓/✗ against the scenario) and no technical detail. **Show details** reveals step numbers, conditions and service calls. **Adjust scenario** opens the same input and mock editors in a drawer. `#/<system>/<scenario>?mode=presenter` opens Presenter directly.
- **Subprocesses.** An optional `presentation.json` groups related steps into business-level subprocesses (see [Presentation metadata](#presentation-metadata-presentationjson)).
  - A collapsed subprocess is one node. It is highlighted when any of its steps ran, and in Workspace it says how many of its steps ran and by which step it left. Its exits keep their targets; labels on them come from the metadata only.
  - Expanding one subprocess keeps it in place on screen. An expanded subprocess is drawn as a frame around its steps, or as a header tag on its first step when a frame would also enclose unrelated steps.
  - The Subprocess inspector lists the steps inside (with their step numbers in this run) and every exit, marking the one taken.
- **Swimlanes.** One lane per component in the registry, in definition order. Each node sits in the lane of the component that **owns** it. A service call is drawn as a dashed arrow from the calling node to an *operation* pill in the **target** component's lane. The pill means "this operation was called (mocked)". It is not a workflow step, so the diagram never suggests that processing happens inside the target unless the definition gives that component nodes of its own. A pill is highlighted only when its underlying service call ran. In *Executed path only* view, calls that did not run are omitted. Swimlanes work collapsed and expanded.
- **Browsers.** Current desktop Chrome, Edge, Firefox and Safari, at 1280 px wide or more. It isn't designed for mobile.

## Project structure

```
engine/            reusable engine; knows nothing about any example system
  schema.ts        Zod schemas, supported vocabulary, validateSystem(), validateScenarioFile()
  types.ts         definition, trace and result types
  simulator.ts     simulate(), checkExpectations()
systems/
  transaction-processing/
    system.json    example system definition
    scenarios.json example scenarios with expectations
    requirements.md business rules in plain language
    presentation.json optional business-level subprocess groupings (display only)
    transaction-processing.test.ts  business invariants of this system (optional; travels with the directory)
tests/
  engine.test.ts, validation.test.ts   framework tests: inline systems and frozen fixtures only
  fixtures/                            frozen definitions used by framework tests (never edited for business changes)
  systems.test.ts                      runs every scenario of every system in systems/
  boundaries.test.ts                   enforces that framework tests never read systems/
scripts/simulate.ts CLI
web/               workflow interface (React, Vite, React Flow, dagre); no business logic
  src/lib/         pure, unit-tested logic: discovery, graph, layout, execution overlay,
                   run configuration, reconciliation, session sync, presentation metadata
                   (presentation), subprocess collapse (collapse), swimlanes, view state
  src/components/  React components
```

---

## System definition reference

Snippets in the reference sections are illustrative excerpts written in the style of the example system. They show syntax, not the current business behaviour of any system.

```jsonc
{
  "id": "transaction-processing",          // identifier: letter first, then letters/digits/_/-
  "name": "Transaction Processing",
  "description": "optional",
  "maxSteps": 50,                          // optional, defaults to 100
  "components": [ /* Component */ ],
  "operations": [ /* Operation */ ],
  "input":        { /* name → InputField */ },
  "initialState": { /* key → string | number | boolean | null */ },
  "events": [ /* Event (optional): external events that wait nodes can receive */ ],
  "nodes": [ /* Node */ ]
}
```

### Components

Components are the logical parts of the system (services, ledgers, external providers). The visualisation layer will draw them as participants.

```json
{ "id": "ledger", "label": "Ledger", "description": "Holds balances and reservations." }
```

### Operations (mocked)

Operations are kept separate from component identity. One component can expose several operations.

```json
{ "id": "getBalance",   "component": "ledger", "label": "Get available balance", "response": { "availableBalance": 10000 } },
{ "id": "reserveFunds", "component": "ledger", "label": "Reserve funds",         "response": { "status": "reserved" } }
```

`response` is the default deterministic response, which any JSON object can be. A scenario can replace it for one run, either with one fixed response or with a sequence of responses consumed one per call (see "Mock sequences").

### Input fields

These describe the simulation input. In a later phase this metadata will generate input controls in the UI.

```json
"amount": { "type": "integer", "label": "Amount (minor units)", "description": "2500 = 25.00", "default": 2500 }
```

| `type` | Accepts |
|---|---|
| `string` | any string |
| `integer` | a safe integer (`Number.isSafeInteger`) |
| `number` | any finite number |
| `boolean` | `true` / `false` |

Defaults are validated against the type. Inputs that are not supplied fall back to their default. An input with no default is required. Unknown input fields are rejected.

### Initial state

State is a flat object of primitive values. Every key a node writes to must be declared here. Each run starts from its own copy.

```json
"initialState": { "status": "received", "availableBalance": 0, "reservedAmount": 0, "rejectionReason": null }
```

### Values and references

Anywhere a value is expected, use one of these forms:

| Form | Meaning |
|---|---|
| `{ "value": 0 }` | A literal: a string, number, boolean or null. |
| `{ "ref": "input.amount" }` | A declared input field. |
| `{ "ref": "state.availableBalance" }` | A state key. |
| `{ "ref": "responses.getBalance.availableBalance" }` | A field in the latest response of an operation already called in this run. |
| `{ "ref": "events.emailVerified.outcome" }` | A payload field of the latest event of that id received in this run. Before it is received: `INVALID_REFERENCE`. The event and field must be declared. |

Reference path segments must be identifiers. `__proto__`, `prototype` and `constructor` are rejected, and lookups only follow an object's own properties.

### Nodes

Every node has `id`, `type` and `label`. It may also have a `description`, and a `component` naming the component that owns it.

**trigger**: the single entry point.

```json
{ "id": "receive-transaction", "type": "trigger", "label": "Receive transaction",
  "component": "transaction-service", "next": "check-amount" }
```

**service**: invokes a mocked operation on a target component. The response is recorded in the trace and can be read with `responses.<operationId>.<field>`. When the same operation is called again, `responses.<operationId>` holds the latest response.

```json
{ "id": "get-balance", "type": "service", "label": "Retrieve available balance",
  "component": "transaction-service", "target": "ledger", "operation": "getBalance", "next": "record-balance" }
```

A service node may declare an optional **`request`**: a flat map of field → value, using the same `{ "ref" }` / `{ "value" }` syntax as `stateUpdate.set`. Values can come from input, state, earlier responses or literals.

```json
{ "id": "create-account", "type": "service", "label": "Request account creation",
  "target": "account-service", "operation": "createAccount",
  "request": {
    "email":   { "ref": "input.email" },
    "attempt": { "ref": "state.attempts" },
    "token":   { "ref": "responses.findCustomer.token" },
    "channel": { "value": "self-service" }
  },
  "next": "check-account-status" }
```

- The request is resolved **when the call is made**, so a call repeated in a loop sends the current values.
- The resolved request is recorded in the trace next to the response. It is **recorded, never interpreted**: it does not select the mocked response.
- Values must be primitives. Nested objects and arrays are not supported.
- References are validated like any other: an undeclared input, state key or operation is an `INVALID_DEFINITION` error, with its path (for example `nodes[4] (create-account).request.email`).
- At runtime, a reference that can't be resolved stops the run at that node with `INVALID_REFERENCE`, and a value that is an object or array stops it with `TYPE_MISMATCH`. Examples are a response field that is absent, or an operation that hasn't been called yet. These are definition errors, not service failures. A request that fails to resolve does not count as a call and consumes no mocked response.
- An operation's request may reference that operation's own previous response (for example a retry token). On the first call that is `INVALID_REFERENCE`.

**decision**: evaluates one condition and branches.

```json
{ "id": "check-funds", "type": "decision", "label": "Sufficient funds?",
  "condition": { "left": { "ref": "state.availableBalance" }, "op": "gte", "right": { "ref": "input.amount" } },
  "onTrue": "screen-compliance", "onFalse": "reject-insufficient-funds" }
```

```json
{ "id": "check-currency", "type": "decision", "label": "Currency supported?",
  "condition": { "left": { "ref": "input.currency" }, "op": "in", "right": { "value": ["GBP", "EUR", "USD"] } },
  "onTrue": "get-balance", "onFalse": "reject-unsupported-currency" }
```

**action**: performs a supported calculation and writes the result to state.

```json
{ "id": "calculate-remaining-balance", "type": "action", "label": "Calculate remaining balance",
  "action": "subtract", "args": [{ "ref": "state.availableBalance" }, { "ref": "input.amount" }],
  "assignTo": "availableBalance", "next": "mark-accepted" }
```

| Action | Arguments | Result |
|---|---|---|
| `add` | 2 safe integers | `a + b` |
| `subtract` | 2 safe integers | `a - b` |

A result outside the safe-integer range fails with `UNSAFE_ARITHMETIC`.

**stateUpdate**: assigns one or more state keys. All values are resolved before any key is written.

```json
{ "id": "mark-accepted", "type": "stateUpdate", "label": "Mark funds reserved",
  "set": { "reservedAmount": { "ref": "input.amount" }, "status": { "value": "accepted" } }, "next": "accepted" }
```

**wait**: suspends the run until the named event arrives (see "Asynchronous execution").

```json
{ "id": "await-email-verification", "type": "wait", "label": "Wait for email verification",
  "event": "emailVerified", "next": "check-verification-outcome" }
```

**outcome**: terminates execution. `result` is any string you choose (for example `accepted`, `rejected` or `pending_review`), and the engine never interprets it. `reason` is optional.

```json
{ "id": "rejected", "type": "outcome", "label": "Transaction rejected",
  "result": "rejected", "reason": { "ref": "state.rejectionReason" } }
```

### Modelling service failures

A failure of a mocked service (unavailable, timed out, bad data) is **business data, not an engine error**. Model it as a response value, for example `{ "status": "unavailable" }`, and branch on it with decisions. The run then completes with whatever outcome the definition chooses, and scenarios assert it with `expect.outcome`.

A result with `status: "error"` means the engine could not execute the definition. See the error codes under "Simulation result reference". It never represents a business outcome.

Because mocks replace the default response entirely, a response may lack a field or carry a value of the wrong type. Reading an absent field is normally an `INVALID_REFERENCE` error, and `gt`/`gte`/`lt`/`lte` on a non-number is a `TYPE_MISMATCH` error. To turn bad data into a business outcome, check its shape first with `hasType`, then compare:

```json
{ "id": "check-score-is-number", "type": "decision", "label": "Score is a number?",
  "condition": { "left": { "ref": "responses.scoreTransaction.riskScore" }, "op": "hasType", "right": { "value": "number" } },
  "onTrue": "check-score-range", "onFalse": "hold-invalid-response" }
```

### Modelling retries

A retry policy is **orchestration logic in the definition**: the engine never retries by itself. Use existing node types:
- an attempt counter in state;
- an `add` action that increments it;
- a decision that checks whether the response is retryable;
- a decision that checks the attempt limit, which loops back to the service node.

```jsonc
// initialState: { "attempts": 0, ... }
{ "id": "count-attempt", "type": "action", "label": "Count attempt", "action": "add",
  "args": [{ "ref": "state.attempts" }, { "value": 1 }], "assignTo": "attempts", "next": "create-account" },
// create-account → check status → on "timeout":
{ "id": "check-attempts-left", "type": "decision", "label": "Attempts left? (max 3)",
  "condition": { "left": { "ref": "state.attempts" }, "op": "lt", "right": { "value": 3 } },
  "onTrue": "count-attempt", "onFalse": "fail-service-unavailable" }
```

The retry can go back to the same service node, or through a separate node that calls the same operation (for example "Resubmit request" with `"mode": { "value": "retry" }` in its request). Test it with a **mock sequence** such as `[{ "status": "timeout" }, { "status": "created", ... }]`.

To show that the policy is bounded, give a sequence **longer** than the limit and assert the business outcome plus the counter in `expect.state` (e.g. `"attempts": 3`). The run should end in your failure outcome, not in `MOCK_SEQUENCE_EXHAUSTED`.

`maxSteps` remains a backstop against unbounded loops.

### Asynchronous execution: events and wait nodes

A workflow can pause until an external event arrives, and then continue. There is no clock, queue or background processing: a run **suspends** at a `wait` node, and a caller **resumes** it by delivering an event.

**Events** are declared at the top level. The payload is a flat map of typed primitive fields (the same shape as input fields):

```json
"events": [
  { "id": "emailVerified", "label": "Email verification result",
    "payload": {
      "outcome":    { "type": "string", "label": "Verification outcome", "default": "verified" },
      "verifiedAt": { "type": "string", "label": "Verified at" } } }
]
```

Every declared payload field is **required** when the event is delivered. `default` only pre-fills forms in the interface; the engine never fills in a missing field. Model alternative results ("verified", "expired") as a payload field followed by ordinary decisions on `events.<id>.<field>`; copy a payload value into state with a `stateUpdate` when later steps need it.

**Lifecycle.** `simulate()` runs from the trigger until an outcome, an error, or a wait node:
- At a wait node with no event left to deliver, the result has `status: "suspended"`, a `waiting` description and a `checkpoint`.
- `resume(definition, checkpoint, event)` delivers `{ "event": "<id>", "payload": { ... } }`. It **does not re-execute** anything: state, the latest responses and event payloads, per-operation call counters (a mock sequence continues at its next entry), the trace, the step count and the step limit all carry over from the checkpoint. The returned trace is the full history.
- `resume()` is pure. The checkpoint is plain JSON and is never modified, so the same checkpoint can be resumed with different events to explore alternative outcomes.

**An event is accepted only if** it is well-formed, declared, the one the waiting node expects, and its payload has exactly the declared fields with the declared types (no coercion). Otherwise it is **rejected** and nothing advances: `UNEXPECTED_EVENT` (a different event) or `INVALID_EVENT` (unknown, malformed, or a bad payload, with an issue per field). A previous event never satisfies a later wait: reaching a wait node always suspends, even when that event was received before.

**Checkpoints are checked, never repaired.** `resume()` rejects a checkpoint with `INVALID_CHECKPOINT` when it is malformed, belongs to another system, or is internally inconsistent: the waiting node must be a wait node, the trace must be a connected path from the trigger that ends at that suspension, step numbers and counts must agree and fit the step limit, recorded state changes must replay to the stored state, and the call counters, latest responses and event payloads must match the trace. A checkpoint taken against a different definition is `STALE_CHECKPOINT`: a suspended run is never resumed against a modified definition (key order and formatting do not count as changes).

**Trace entries and steps.** Reaching a wait node is that node's **visit** (`nodeType: "wait"`, `transition: null`). Receiving the event is a separate **lifecycle** entry (`nodeType: "resume"`, `lifecycle: true`) with the same `nodeId`, the event and payload, and the outgoing transition. Both consume one step of `maxSteps`, but the resume entry is not a second execution of the wait node: per-node execution counts use `isNodeVisit(entry)`, which is false for lifecycle entries. A step limit can be reached on either side of the boundary: a wait that would exceed it stops the run before suspending, and resuming a run suspended on its last allowed step gives `STEP_LIMIT_EXCEEDED` at the wait node.

**Scenarios** list `events` in order. `simulate()` delivers the next one each time the run suspends, through the same path as `resume()`. With no events left at a wait, the result is suspended; a rejected scenario event ends the run with its code at the wait node; and events left over when the run reaches an outcome give `UNEXPECTED_EVENT`. Assert a suspension with `"expect": { "suspended": { "node": "<wait node id>" } }`.

### Comparison operators

There is no implicit type coercion.

| Operator | Operands | Semantics |
|---|---|---|
| `eq`, `neq` | same primitive type, or either side `null` | strict equality. Comparing different types (`"10"` vs `10`) fails with `TYPE_MISMATCH`. |
| `gt`, `gte`, `lt`, `lte` | two finite numbers | numeric ordering. Anything else fails with `TYPE_MISMATCH`. |
| `in` | primitive `in` a literal array `{ "value": [...] }` | strict-equality membership |
| `hasType` | a reference, and a literal type name: `number`, `string`, `boolean`, `null` or `missing` | true when the referenced value has that type. `missing` means the field does not exist. Unlike the other operators, an absent field or an object/array value is not an error. An object or array matches none of the type names. A response of an operation that has not been called yet is still `INVALID_REFERENCE`. |

### Validation

`validateSystem(definition)` runs before every simulation:
- **Structure:** unknown keys are rejected, and unsupported node types, operators, actions and input types are reported. Required fields and default value types are checked.
- **Semantics:** it checks for:
  - duplicate node, component or operation IDs
  - exactly one trigger and at least one outcome
  - transitions to unknown nodes
  - unknown components, targets or operations, and operations invoked on a component that doesn't own them
  - undeclared inputs, state keys or operations in references
  - writes to undeclared state keys
  - wrong action arity
  - array operands outside `in`
- **Safety:** reserved keys (`__proto__`, `prototype`, `constructor`) are rejected anywhere.
- **Warnings (non-blocking):** nodes that can't be reached from the trigger.

Cycles are allowed. `maxSteps` (or `simulate(..., { maxSteps })`) stops runaway execution with `STEP_LIMIT_EXCEEDED`.

---

## Presentation metadata (`presentation.json`)

An optional `systems/<dir>/presentation.json` groups related executable nodes into **subprocesses**: business-level steps that the interface can collapse into one node. It is display metadata only. The engine never reads it, so it cannot change simulation results, business rules or traces. A system without the file works unchanged.

```jsonc
{
  "subprocesses": [
    {
      "id": "verify-account",               // identifier; must differ from every node id
      "label": "Verify account",            // business-level name shown on the collapsed node
      "description": "The account must be open.",   // optional
      "nodes": ["get-account-status", "check-account-status-is-string", "check-account-open",
                "check-account-status-known", "reject-account-invalid-status", "reject-account-status-unknown"],
      "exits": [                            // optional business labels for exits
        { "to": "rejected", "label": "Account not open" }
      ]
    }
  ]
}
```

The interface validates the file against the definition. A subprocess that breaks a rule is **not collapsed** and not framed: its steps are drawn normally, and a warning names the rule and location (e.g. `subprocesses[1] (verify-account).nodes[3]`). Valid subprocesses keep working. If the file itself is malformed, no subprocesses are shown.

| Rule | Why |
|---|---|
| The file matches the schema exactly (unknown keys and reserved keys are rejected). | Same safety as definitions. |
| `id` is unique and is not also a node id. | A collapsed subprocess shares the diagram's id space. |
| `nodes` lists at least 2 distinct, existing nodes. | Catches stale references after a definition edit. |
| No trigger or outcome nodes. | The start and the business outcomes always stay visible. |
| A node belongs to at most one subprocess. Both overlapping subprocesses are disabled. | No overlapping or nested groups (MVP). |
| All nodes have the same owning `component`. | A subprocess sits in exactly one swimlane. |
| **Single entry:** every transition from outside lands on the same node. | Otherwise the collapsed node would hide where the flow enters. |
| **Connected:** every node is reachable from the entry using transitions inside the subprocess. | No unrelated "bags" of nodes. |
| At least one transition leaves the subprocess. | A subprocess that can never be left would hide a trap. |
| Each `exits[].to` is a node outside the subprocess that one of its nodes transitions to, labelled at most once. | Labels must describe a real exit. |

**How a subprocess is drawn.**
- Transitions *into* a collapsed subprocess keep their branch label (e.g. `true` from "Sufficient funds?").
- Transitions *out* of it are merged per target, and the merged arrow lists every underlying transition in its tooltip.
- Exit arrows have no `true`/`false` label, because an inner decision's branch name would mislead. They carry the `exits` label when there is one, and no label otherwise. Labels are never invented.
- A subprocess's internal cycles are allowed; repeated visits show every step number.

## Scenario reference

```jsonc
{
  "scenarios": [
    {
      "name": "insufficient-funds",
      "description": "optional",
      "input": { "amount": 50000, "currency": "EUR" },            // missing fields use defaults
      "mocks": { "getBalance": { "availableBalance": 1000 } },     // keyed by operation id; replaces the default response
      // or a sequence, one response per call:  "reserveFunds": [{ "status": "timeout" }, { "status": "reserved" }]
      "events": [ { "event": "emailVerified", "payload": { "outcome": "verified" } } ],  // optional, delivered in order at each wait
      "expect": {
        "outcome": { "result": "rejected", "reason": "insufficient_funds" },  // or: "error": { "code": "INVALID_INPUT" }
                                                                   // or: "suspended": { "node": "await-email-verification" }
        "state": { "reservedAmount": 0 },                          // subset of final state
        "visited": ["check-funds"],
        "notVisited": ["screen-compliance", "reserve-funds"]
      }
    }
  ]
}
```

### Mock sequences

A mock is either one response object, returned on **every** call, or a **non-empty array** of response objects, consumed **one per call**, in order:

```json
"mocks": {
  "findCustomer":  { "status": "not_found" },
  "createAccount": [ { "status": "timeout" }, { "status": "created", "accountId": "acct-0002" } ]
}
```

- **Per operation, per run.** Calls are counted per operation, across every service node that calls it. The n-th call gets the n-th response. Counters start again at 1 for every `simulate()` call, and the scenario object is never modified.
- **Exhaustion is explicit.** A call after the last response stops the run with `MOCK_SEQUENCE_EXHAUSTED` at that node. The engine never repeats the last response or falls back to the default.
  - A missing response is a gap in the scenario, not something the simulated service did, so it is an engine error rather than a business outcome.
  - To have a service fail on every call, list the failures or use a fixed response, which repeats by definition.
  - A 1-entry sequence is therefore different from a fixed response: a second call exhausts it.
- Operations without a mock use their default response on every call, as before.

`validateScenarioFile(system, json)` checks:
- that expectations only reference existing nodes and state keys;
- that mocks only target declared operations, and that every sequence is a non-empty array of objects (e.g. `mocks.createAccount[1]` must be an object);
- that scenario events are declared, and that `expect.suspended.node` is a wait node (payload contents are checked when the event is delivered, so a scenario can expect `INVALID_EVENT`);
- that `expect` has exactly one of `outcome`, `error` and `suspended`;
- that outcome results are ones some outcome node can produce;
- that error codes are known.

---

## Simulation result reference

```jsonc
{
  "status": "completed",                 // or "error", or "suspended"
  "systemId": "transaction-processing",
  "input": { "amount": 2500, "currency": "GBP", "accountId": "acc-001" },  // after defaults
  "outcome": { "nodeId": "accepted", "label": "Transaction accepted", "result": "accepted", "reason": null },
  // when status is "error":  "error": { "code", "message", "nodeId"?, "issues"? }
  // when status is "suspended": "waiting": { "nodeId", "label", "event": { "id", "label" } }, "checkpoint": { ... }
  //   (finalState is then the state at the suspension)
  "trace": [ /* TraceEntry, in execution order */ ],
  "stateChanges": [ { "step": 5, "nodeId": "record-balance", "key": "availableBalance", "before": 0, "after": 10000 } ],
  "finalState": { "status": "accepted", "availableBalance": 7500, "reservedAmount": 2500, "rejectionReason": null },
  "warnings": [],
  "steps": 14
}
```

Every trace entry has `step`, `nodeId`, `nodeType`, `label`, `component` (`{ id, label }` or `null`), `stateChanges` and `transition` (`{ via: "next" | "onTrue" | "onFalse", to }`, or `null` for outcomes and suspensions). Entries for some node types carry extra fields:

| nodeType | Extra fields |
|---|---|
| `service` | `target`, `operation`, `response` and `responseSource`. `responseSource` is `default` for the operation's own response, `scenario` for a fixed scenario mock and `sequence` for an entry of a mock sequence. Also `invocation`: the operation's call number in this run (1-based), counted across every node that calls it. A sequence response adds `sequenceLength`. A node with a `request` adds `request`: field → `{ ref?, value }`, resolved. |
| `decision` | `left` and `right` (each `{ ref?, value }`, resolved), `op`, `result`. For `hasType`, `left` also has `type`: the actual type (`number`, `string`, `boolean`, `null`, `missing`, `object` or `array`). `value` is `null` when the type is `missing`, `object` or `array`. |
| `action` | `action`, `args` (resolved), `result`, `assignTo` |
| `wait` | `event` (`{ id, label }`). The run suspended here; `transition` is `null`. |
| `resume` | Lifecycle entry, not a node visit: `lifecycle: true`, `event`, `payload`, `suspendedAtStep`. `nodeId` is the wait node. |
| `outcome` | `result`, `reason` |

Error codes:

| Code | Meaning |
|---|---|
| `INVALID_DEFINITION` | The definition failed validation. Nothing ran. |
| `INVALID_SCENARIO` | The scenario is not well-formed, or it mocks an unknown operation. |
| `INVALID_INPUT` | Input is missing, has the wrong type or has unknown fields. Nothing ran. |
| `INVALID_REFERENCE` | A reference could not be resolved at runtime (for example, an operation not yet called or a missing response field). |
| `TYPE_MISMATCH` | Operand types are invalid for an operator or action. |
| `UNSAFE_ARITHMETIC` | An action result is outside the safe-integer range. |
| `STEP_LIMIT_EXCEEDED` | No outcome was reached within the step limit. |
| `MOCK_SEQUENCE_EXHAUSTED` | An operation was called more times than its scenario mock sequence has responses. |
| `UNEXPECTED_EVENT` | An event other than the awaited one was delivered, or scenario events were left over when the run reached an outcome. |
| `INVALID_EVENT` | An event was malformed, undeclared, or its payload did not match the declaration. |
| `INVALID_CHECKPOINT` | `resume()` was given a malformed or inconsistent checkpoint, or one of another system. |
| `STALE_CHECKPOINT` | `resume()` was given a checkpoint taken against a different definition. |

From `resume()`, the first four of these (plus `INVALID_DEFINITION`) are **rejections**: `{ accepted: false, rejection }`, and the checkpoint stays resumable.

## Known limitations (Phase 1)

- Mock responses can vary by call (mock sequences), but not by input or request content, or with time.
- State is flat and holds primitives only. There are no lists or nested objects.
- A decision evaluates a single condition. There is no `and` / `or`.
- Only `add` and `subtract` actions are available.
- The engine doesn't enforce that a state key keeps the same value type across writes.
- Asynchronous execution is limited to suspending at a wait node for one declared event and resuming with `resume()`. There are no timeouts on waits, no "any of several events", no events buffered before their wait, no correlation between runs, no parallel branches and no real-time behaviour. Suspended runs are not persisted. Retries are modelled in the definition (see "Modelling retries"); the engine has no retry policy of its own.
- Request payloads are flat (primitives only). An earlier call's response can't be referenced once the operation has been called again: `responses.<op>` holds the latest.

### Workflow interface (Phase 3, milestone 1)

- Live refresh needs the dev server (`npm run dev`). `npm run build` produces a static snapshot of the systems present at build time.
- Large, mostly linear workflows are tall. The initial view favours legibility, so use **Fit workflow** for the overview.
- The diagram is read-only. Nodes cannot be dragged and definitions cannot be edited in the browser.
- Temporary edits live only in the browser tab. Reloading the page restores the selected scenario.
- No sequence diagrams or current-versus-proposed comparison yet.

### Asynchronous execution in the interface

- A suspended run shows the waiting node (amber, "waiting") and a card to send the awaited event; Presenter shows the same card on the canvas. Advanced options let you pick any declared event or send raw JSON, to show that the engine rejects it.
- Sending an event calls `resume()`; the continued run replaces the live run on screen until **Restart simulation** (fresh run, current configuration, injected events discarded). **Reset to scenario** still restores the scenario's configuration.
- A continued run is discarded, with a notice, when the definition or scenario file changes, or when the run configuration changes. It is kept across presentation-only changes and mode, layout and collapse changes. Injected events are not replayed against a new definition.
- A double click on **Send** delivers the event once, and an event is only delivered to the exact suspension on screen.
- A resumption is drawn as "⏸ 3 → ▶ 4" in details; a wait node's step count includes only its visits.

### Presenter mode and subprocesses (Phase 3, milestone 2)

- Subprocesses cannot be nested or overlap, and each belongs to one component.
- View preferences (mode aside) are not in the URL; a reload restores the mode, system and scenario.
- In swimlanes, an edge between nodes of different components is drawn as a simple step route, which may cross other nodes. In the example systems every node belongs to the orchestrating component, so this does not occur. Tracked in [BACKLOG.md](BACKLOG.md).
- Repeated calls are shown as "×N". A service node counts its own runs. A call stub or collapsed subprocess counts the runs of the service nodes behind it. The operation's run-wide call number appears per call in the trace and inspector ("call #2").
- An expanded subprocess's steps are not forced together in the layout (the expanded layout is the original one). When they are interleaved with other steps, only a header tag marks the subprocess.

## License

[MIT](LICENSE) © 2026 Alok Kumar
