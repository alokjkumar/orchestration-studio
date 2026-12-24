# Orchestration Studio: definition reference

The complete format of `system.json`, `scenarios.json` and `presentation.json`, and of simulation results. For *how* to change a system (workflow, rules of thumb, testing), read the [modelling guide](modelling-guide.md).

This reference describes the format only. For a system's current behaviour, read its `requirements.md` or run its scenarios.

This is **format 2**. A definition written for format 1 (operations with an example `response`, `action` nodes) fails validation with a hint at each place to change; see "Migrating from format 1" at the end.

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

### Operations (mocked) and service contracts

Operations are kept separate from component identity. One component can expose several operations. Every operation declares its **contract**: the request it takes and the responses it can give. `default` is the mocked response used when a scenario does not override it.

```json
{ "id": "scoreTransaction", "component": "fraud-scoring", "label": "Score fraud risk",
  "request": { "amount": { "type": "integer", "min": 1 } },
  "response": {
    "status": {
      "ok":          { "label": "Scored", "fields": { "riskScore": { "type": "number", "min": 0, "max": 100 } } },
      "unavailable": { "label": "Service unavailable" },
      "timeout":     { "label": "Timed out" } } },
  "default": { "status": "ok", "riskScore": 20 } },
{ "id": "getBalance", "component": "ledger", "label": "Get available balance",
  "response": { "fields": { "availableBalance": { "type": "integer" } } },
  "default": { "availableBalance": 10000 } }
```

**Fields.** Request fields, response fields and event payload fields share one shape:

| Key | Meaning |
|---|---|
| `type` | `string`, `integer`, `number` or `boolean`. Fields are flat primitives. |
| `label`, `description` | Optional. Shown in the interface's mock editor. |
| `values` | Optional. The only values the field may take, e.g. `["north", "south"]`. |
| `min`, `max` | Optional, inclusive. Integer and number fields only. |
| `optional` | Optional. `true` when the field may be absent. Absent is not a value (see `match`). |

**Responses.** `response.fields` are present in every response. `response.status` declares the possible values of the field `status`, each with the extra `fields` present only for that status (its **variant**). A response without statuses has no `status` field. Every response is a JSON object; unknown fields are rejected, so a misspelt field is caught.

**What enforces the contract.**
- `default` must satisfy it (`INVALID_DEFINITION`).
- Every scenario mock and every entry of a mock sequence must satisfy it. A mock that breaks it is a configuration error, `INVALID_SCENARIO`, with the exact field, e.g. `mocks.scoreTransaction[1].riskScore: expected number, got "85"`. Nothing runs.
- A service node's `request` must send exactly the declared request fields (an operation without `request` takes none), and values whose type is known statically are checked. Values read from `state` are checked when the call is made; a violation stops the run with `CONTRACT_VIOLATION`.
- `responses.<op>.<field>` must name a declared field. Reading a variant field while the latest response has another status is `INVALID_REFERENCE`, with a message naming the status it belongs to: route on the status first.

Because a response that reaches the workflow always satisfies its contract, a workflow **never re-checks** types, ranges or unknown statuses. Model what the service can really answer as statuses (see "Modelling service failures").

A scenario can replace the default response for one run, either with one fixed response or with a sequence of responses consumed one per call (see "Mock sequences").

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

Keep business data in state (a balance observed, an amount reserved, an account ID). The outcome, with its reason, is the run's terminal record, so state does not need a `status` that mirrors it.

```json
"initialState": { "availableBalance": 0, "reservedAmount": 0 }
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

A value can also be **computed** from other values:

| Form | Meaning |
|---|---|
| `{ "add": [<value>, <value>] }` | The sum of two safe integers. |
| `{ "subtract": [<value>, <value>] }` | The first minus the second. |

Arguments are values themselves, so computations nest (at most 3 levels): `{ "subtract": [{ "ref": "state.availableBalance" }, { "add": [{ "ref": "input.amount" }, { "ref": "input.fee" }] }] }`. A computed value is allowed in `set`, `request` and conditions. `match` always routes on a reference, and an outcome `reason` cannot be computed. A result outside the safe-integer range stops the run with `UNSAFE_ARITHMETIC`; an argument that is not an integer, `TYPE_MISMATCH`. These are the only functions.

Reference path segments must be identifiers. `__proto__`, `prototype` and `constructor` are rejected, and lookups only follow an object's own properties.

### Nodes

Every node has `id`, `type` and `label`. It may also have a `description`, and a `component` naming the component that owns it.

**trigger**: the single entry point.

```json
{ "id": "receive-transaction", "type": "trigger", "label": "Receive transaction",
  "component": "transaction-service", "next": "validate-request" }
```

**service**: invokes a mocked operation on a target component. The response is recorded in the trace and can be read with `responses.<operationId>.<field>`. When the same operation is called again, `responses.<operationId>` holds the latest response.

```json
{ "id": "get-balance", "type": "service", "label": "Retrieve available balance",
  "component": "transaction-service", "target": "ledger", "operation": "getBalance", "next": "record-balance" }
```

A service node sends a **`request`** when its operation declares one: a flat map of field → value, using the same value forms as `stateUpdate.set`. Values can come from input, state, earlier responses, literals or computations.

```json
{ "id": "create-account", "type": "service", "label": "Request account creation",
  "target": "account-service", "operation": "createAccount",
  "request": {
    "email":   { "ref": "input.email" },
    "token":   { "ref": "responses.findCustomer.token" },
    "channel": { "value": "self-service" }
  },
  "next": "route-account-result" }
```

- The request is resolved **when the call is made**, so a call repeated in a loop or a retry sends the current values.
- The resolved request is recorded in the trace next to the response. It is **recorded, never interpreted**: it does not select the mocked response.
- Values must be primitives. Nested objects and arrays are not supported.
- References are validated like any other: an undeclared input, state key or operation is an `INVALID_DEFINITION` error, with its path (for example `nodes[4] (create-account).request.email`).
- At runtime, a reference that can't be resolved stops the run at that node with `INVALID_REFERENCE`, and a value that breaks the request contract stops it with `CONTRACT_VIOLATION`. These are definition errors, not service failures. A request that fails does not count as a call and consumes no mocked response.
- An operation's request may reference that operation's own previous response (for example a retry token). On the first call that is `INVALID_REFERENCE`.

A service node may declare a **`retry`** policy (see "Modelling retries"):

```json
"retry": { "on": ["timeout", "unavailable"], "maxAttempts": 3 }
```

**decision**: routes the run. It has one of three forms.

*Binary*: a condition and two branches.

```json
{ "id": "check-funds", "type": "decision", "label": "Sufficient funds?",
  "condition": { "left": { "ref": "state.availableBalance" }, "op": "gte", "right": { "ref": "input.amount" } },
  "onTrue": "score-fraud-risk", "onFalse": "rejected-insufficient-funds" }
```

A condition is one comparison `{ left, op, right }`, or a combination: `{ "all": [<condition>, ...] }` (and), `{ "any": [<condition>, ...] }` (or), each with at least two conditions, or `{ "not": <condition> }`. Combinations nest at most 3 levels deep, with at most 10 comparisons. Evaluation is left to right and **short-circuits**: `all` stops at the first false condition and `any` at the first true one, so a later comparison may rely on an earlier one (for example, read a variant field only after checking the status).

```json
"condition": { "all": [
  { "left": { "ref": "input.preferredChannel" }, "op": "eq", "right": { "value": "sms" } },
  { "left": { "ref": "responses.getPreferences.smsOptIn" }, "op": "eq", "right": { "value": true } } ] }
```

*Match*: routes on one value, such as a response status.

```json
{ "id": "route-directory-result", "type": "decision", "label": "Existing customer?",
  "match": { "ref": "responses.findCustomer.status" },
  "cases": [
    { "is": "found",                    "to": "sign-in-required",             "label": "Already registered" },
    { "is": "not_found",                "to": "create-account",               "label": "No account" },
    { "is": ["unavailable", "timeout"], "to": "failed-directory-unavailable", "label": "Directory can't answer" } ] }
```

- `match` is a reference. Each case has `is` (a value, or a list of values) or `missing: true`, a target `to` and an optional `label` (shown on the diagram's arrow). An optional `otherwise: { "to", "label"? }` takes every other value.
- The first case whose `is` equals the value (strictly, no coercion) is taken; otherwise `otherwise`.
- **Exhaustiveness is checked statically** when the matched field has declared values: a response `status`, or a field, input or payload field with `values`. Without `otherwise`, the cases must handle every declared value, so adding a status to a contract makes `validate` name every match that does not handle it. An `is` value outside the declared values is an error (it could never match), and a value handled twice is an error. An `otherwise` that can never be taken is a warning (`UNREACHABLE_BRANCH`).
- Without declared values, `otherwise` is required.
- **Absent is never a value.** When the matched field is `optional`, the cases must say what happens when it is absent: a `{ "missing": true, "to": ... }` case, or `otherwise`. An absent value never matches an `is` case. A variant field (declared only under some statuses) is always present under its statuses; reading it under another status is `INVALID_REFERENCE`, so route on the status first. A `missing` case on a field that is always present is an error.

*Rules*: the first rule whose condition is true wins.

```json
{ "id": "check-registration", "type": "decision", "label": "Registration complete?",
  "rules": [
    { "when": { "left": { "ref": "input.fullName" }, "op": "eq", "right": { "value": "" } }, "to": "rejected-missing-name",  "label": "Name missing" },
    { "when": { "left": { "ref": "input.email" },    "op": "eq", "right": { "value": "" } }, "to": "rejected-missing-email", "label": "Email missing" } ],
  "otherwise": { "to": "find-customer", "label": "Complete" } }
```

Rules are tried in order, and `otherwise` is required. Each `when` is a condition (comparisons and combinations). Order is significant and visible in the diagram, which makes rules the natural form for "report the first problem found".

**stateUpdate**: assigns one or more state keys. All values are resolved before any key is written.

```json
{ "id": "record-balance", "type": "stateUpdate", "label": "Record available balance",
  "set": { "availableBalance": { "ref": "responses.getBalance.availableBalance" } }, "next": "check-funds" }
```

A value may be computed:

```json
"set": { "availableBalance": { "subtract": [{ "ref": "state.availableBalance" }, { "ref": "input.amount" }] } }
```

**wait**: suspends the run until the named event arrives (see "Asynchronous execution").

```json
{ "id": "await-email-verification", "type": "wait", "label": "Wait for email verification",
  "event": "emailVerified", "next": "check-verification-outcome" }
```

**outcome**: terminates execution. `result` is any string you choose (for example `accepted`, `rejected` or `pending_review`), and the engine never interprets it. `reason` is optional. Give each business reason its own outcome node with a literal reason, so every reason is visible in the diagram (Presenter mode can group outcomes by result).

```json
{ "id": "rejected-insufficient-funds", "type": "outcome", "label": "Rejected: insufficient funds",
  "result": "rejected", "reason": { "value": "insufficient_funds" } }
```

An outcome may also `set` state as the run ends, for records that belong to the end state. The values are resolved before any key is written, as for `stateUpdate`, and the reason cannot be computed.

```json
{ "id": "accepted", "type": "outcome", "label": "Transaction accepted", "result": "accepted",
  "set": { "reservedAmount":   { "ref": "input.amount" },
           "availableBalance": { "subtract": [{ "ref": "state.availableBalance" }, { "ref": "input.amount" }] } } }
```

### Modelling service failures

Three kinds of failure stay apart:

| Kind | Example | How it is modelled |
|---|---|---|
| **Structural**: the response does not match the contract | a score of `"85"`, an unknown status `FROZEN`, a missing field | Never reaches the workflow. A scenario that mocks it is `INVALID_SCENARIO`. |
| **Technical**: the service cannot answer | `timeout`, `unavailable` | A declared status. Route it with a `match`, optionally after a `retry`. |
| **Business**: the service answers no | `failed`, `declined`, a score of 95 | A declared status or field value. Route it with a decision. |

A technical or business failure is **business data, not an engine error**. The run completes with whatever outcome the definition chooses, and scenarios assert it with `expect.outcome`. The engine attaches no meaning to a status name and never invents a recovery path.

A result with `status: "error"` means the engine could not execute the definition or the scenario. See the error codes under "Simulation result reference". It never represents a business outcome.

**Trust the contract.** Don't add decisions that check a type, a range or an unknown status: the contract already guarantees them. `hasType` remains for one case only: testing an `optional` field (`hasType "missing"`), usually inside a compound condition; a `match` with a `missing` case does the same when routing on the field.

### Modelling retries

Declare a retry on the service node that makes the call:

```json
{ "id": "verify-email", "type": "service", "label": "Verify email address",
  "target": "verification-service", "operation": "verifyEmail",
  "request": { "email": { "ref": "input.email" } },
  "retry": { "on": ["timeout", "unavailable"], "maxAttempts": 3 },
  "next": "route-verification" }
```

- **Semantics.** When the response status is in `on` and attempts remain, the node calls the operation again, immediately (`transition.via: "retry"`, to itself). Otherwise the run continues to `next` with the **last response**. There is no delay or backoff: there is no clock.
- **Each attempt is a real call.** It resolves the request again, consumes the next mock (a sequence entry, or the fixed response again), increments the operation's `invocation`, costs a step and is its own trace entry with `retry: { attempt, maxAttempts, exhausted }`.
- **Exhaustion is not hidden.** The last attempt's entry has `exhausted: true` when its status is still in `on`. The decision after the call still has to handle that status (a `match` is exhaustive), so the definition says explicitly what happens after the last failure. "Unavailable after 3 attempts" and "unavailable" take the same branch.
- **Validation.** `on` must list declared statuses of the operation (so the operation needs statuses), without duplicates. `maxAttempts` is 2 to 10. Retrying on every status is a warning (`RETRIES_EVERY_STATUS`): the node would only continue after `maxAttempts` calls whatever the service answers.
- **Polling** is a retry on a status such as `pending`.

**The allowance belongs to one visit.** A visit starts whenever the node is entered other than by its own retry: from the trigger, a decision, a loop back, or after a resume. Attempts count 1 to `maxAttempts` within the visit, so re-entering the node later through a business transition starts again at attempt 1. The operation's run-wide `invocation` count is never reset, so a mock sequence continues at its next entry across visits and across nodes. A retry never spans a wait: attempts are consecutive steps of one node.

**Simulation is not production.** A declared retry models repeated calls against mocked responses. It does **not** state that the real operation is safe or idempotent to repeat. Whether a real retry could create a duplicate account or charge a card twice is a design question the simulator cannot answer. Record the assumption next to the policy, for example in the operation's `description` or in `requirements.md`.

**Testing a retry** uses mock sequences, such as `[{ "status": "timeout" }, { "status": "verified" }]`, with `expect.calls` for the number of calls. To show that the policy is bounded, give a sequence **longer** than `maxAttempts` and assert the outcome and the call count. The run should end in your failure outcome, not in `MOCK_SEQUENCE_EXHAUSTED`.

A retry can still be built by hand with a cycle (a counter in state, a `stateUpdate` with `add`, and decisions that loop back), for example when a retry must go through a different node such as "Resubmit request". `maxSteps` remains the backstop against unbounded loops.

### Asynchronous execution: events and wait nodes

A workflow can pause until an external event arrives, and then continue. There is no clock, queue or background processing: a run **suspends** at a `wait` node, and a caller **resumes** it by delivering an event.

**Events** are declared at the top level. The payload is a flat map of typed primitive fields (the same shape as input fields):

```json
"events": [
  { "id": "emailVerified", "label": "Email verification result",
    "payload": {
      "outcome":    { "type": "string", "label": "Verification outcome", "values": ["verified", "expired"], "default": "verified" },
      "verifiedAt": { "type": "string", "label": "Verified at" } } }
]
```

Every declared payload field is **required** when the event is delivered. `default` only pre-fills forms in the interface; the engine never fills in a missing field. A field may declare `values`: a delivery with any other value is rejected (`INVALID_EVENT`), and a `match` on the field is checked for exhaustiveness. Model alternative results ("verified", "expired") as such a field followed by a `match` on `events.<id>.<field>`; copy a payload value into state with a `stateUpdate` when later steps need it.

**Lifecycle.** `simulate()` runs from the trigger until an outcome, an error, or a wait node:
- At a wait node with no event left to deliver, the result has `status: "suspended"`, a `waiting` description and a `checkpoint`.
- `resume(definition, checkpoint, event)` delivers `{ "event": "<id>", "payload": { ... } }`. It **does not re-execute** anything: state, the latest responses and event payloads, per-operation call counters (a mock sequence continues at its next entry), the trace, the step count and the step limit all carry over from the checkpoint. The returned trace is the full history.
- `resume()` is pure. The checkpoint is plain JSON and is never modified, so the same checkpoint can be resumed with different events to explore alternative outcomes.

**An event is accepted only if** it is well-formed, declared, the one the waiting node expects, and its payload has exactly the declared fields with the declared types (no coercion). Otherwise it is **rejected** and nothing advances: `UNEXPECTED_EVENT` (a different event) or `INVALID_EVENT` (unknown, malformed, or a bad payload, with an issue per field). A previous event never satisfies a later wait: reaching a wait node always suspends, even when that event was received before.

**Checkpoints are checked, never repaired.** `resume()` rejects a checkpoint with `INVALID_CHECKPOINT` when it is malformed, belongs to another system, or is internally inconsistent: the waiting node must be a wait node, the trace must be a connected path from the trigger that ends at that suspension, step numbers and counts must agree and fit the step limit, recorded state changes must replay to the stored state, every recorded response must satisfy its contract, retry attempts must follow the policy (attempt 1 at each visit, each further attempt directly after the previous one, `exhausted` exactly on a last failed attempt), and the call counters, latest responses and event payloads must match the trace. Checkpoints have `version: 2`. A checkpoint taken against a different definition is `STALE_CHECKPOINT`: a suspended run is never resumed against a modified definition (key order and formatting do not count as changes).

**Trace entries and steps.** Reaching a wait node is that node's **visit** (`nodeType: "wait"`, `transition: null`). Receiving the event is a separate **lifecycle** entry (`nodeType: "resume"`, `lifecycle: true`) with the same `nodeId`, the event and payload, and the outgoing transition. Both consume one step of `maxSteps`, but the resume entry is not a second execution of the wait node: per-node execution counts use `isNodeVisit(entry)`, which is false for lifecycle entries. A step limit can be reached on either side of the boundary: a wait that would exceed it stops the run before suspending, and resuming a run suspended on its last allowed step gives `STEP_LIMIT_EXCEEDED` at the wait node.

**Scenarios** list `events` in order. `simulate()` delivers the next one each time the run suspends, through the same path as `resume()`. With no events left at a wait, the result is suspended; a rejected scenario event ends the run with its code at the wait node; and events left over when the run reaches an outcome give `UNEXPECTED_EVENT`. Assert a suspension with `"expect": { "suspended": { "node": "<wait node id>" } }`.

### Comparison operators

There is no implicit type coercion.

| Operator | Operands | Semantics |
|---|---|---|
| `eq`, `neq` | same primitive type, or either side `null` | strict equality. Comparing different types (`"10"` vs `10`) fails with `TYPE_MISMATCH`. |
| `gt`, `gte`, `lt`, `lte` | two finite numbers | numeric ordering. Anything else fails with `TYPE_MISMATCH`. |
| `in` | primitive `in` a literal array `{ "value": [...] }` | strict-equality membership |
| `hasType` | a reference, and a literal type name: `number`, `string`, `boolean`, `null` or `missing` | true when the referenced value has that type. `missing` means the field does not exist. Unlike the other operators, an absent field or an object/array value is not an error. An object or array matches none of the type names. A response of an operation that has not been called yet is still `INVALID_REFERENCE`. With contracts, its use is testing whether an `optional` field is present. |

### Validation

`validateSystem(definition)` runs before every simulation:
- **Format 1:** an operation with an example `response` and no `default`, or an `action` node, is reported with a migration hint at its path (see "Migrating from format 1").
- **Structure:** unknown keys are rejected, and unsupported node types, operators, functions, field types and input types are reported. Required fields and default value types are checked. A decision must use exactly one form; a value exactly one form.
- **Semantics:** it checks for:
  - duplicate node, component or operation IDs
  - exactly one trigger and at least one outcome
  - transitions to unknown nodes
  - unknown components, targets or operations, and operations invoked on a component that doesn't own them
  - undeclared inputs, state keys, operations, response fields, events or payload fields in references
  - writes to undeclared state keys (`stateUpdate.set` and outcome `set`)
  - field specs (`min` ≤ `max`, `values` of the field's type), a `default` response that breaks its contract, a variant field that clashes with a shared field
  - requests that do not send exactly the declared request fields, or send a value of the wrong type
  - `match`: undeclared or duplicated `is` values, missing cases (exhaustiveness, including absence of an optional field), a pointless `missing` case, or a missing `otherwise` when the values are not declared
  - `rules` without `otherwise`; conditions deeper than 3 levels or with more than 10 comparisons
  - `retry` on undeclared statuses, duplicates, or an operation without statuses; `maxAttempts` outside 2 to 10
  - computations: arity, nesting deeper than 3 levels, arguments that are not integers
  - array operands outside `in`
- **Safety:** reserved keys (`__proto__`, `prototype`, `constructor`) are rejected anywhere.
- **Warnings (non-blocking):** nodes that can't be reached from the trigger (`UNREACHABLE_NODE`), an `otherwise` that can never be taken (`UNREACHABLE_BRANCH`), a retry on every status (`RETRIES_EVERY_STATUS`).

Cycles are allowed. `maxSteps` (or `simulate(..., { maxSteps })`) stops runaway execution with `STEP_LIMIT_EXCEEDED`.

---

## Presentation metadata (`presentation.json`)

An optional `systems/<name>/presentation.json` groups related executable nodes into **subprocesses**: business-level steps that the interface can collapse into one node. It is display metadata only. The engine never reads it, so it cannot change simulation results, business rules or traces. A system without the file works unchanged.

```jsonc
{
  "subprocesses": [
    {
      "id": "verify-account",               // identifier; must differ from every node id
      "label": "Verify account",            // business-level name shown on the collapsed node
      "description": "The account must be open.",   // optional
      "nodes": ["get-account-status", "route-account-status"],
      "exits": [                            // optional business labels for exits
        { "to": "rejected-account-invalid-status", "label": "Account not open" }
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
- Exit arrows have no `true`/`false` or case label, because an inner decision's branch name would mislead. They carry the `exits` label when there is one, and no label otherwise. Labels are never invented.

A subprocess needs at least two nodes, so a business step that is now a single `match` or `rules` decision is simply drawn as that node.
- A subprocess's internal cycles are allowed; repeated visits show every step number.

## Scenario reference

```jsonc
{
  "scenarios": [
    {
      "name": "insufficient-funds",
      "description": "optional",
      "input": { "amount": 50000, "currency": "EUR" },            // missing fields use defaults
      "mocks": { "getBalance": { "availableBalance": 1000 } },     // keyed by operation id; replaces the default response; must satisfy the contract
      // or a sequence, one response per call:  "reserveFunds": [{ "status": "timeout" }, { "status": "reserved" }]
      "events": [ { "event": "emailVerified", "payload": { "outcome": "verified" } } ],  // optional, delivered in order at each wait
      "expect": {
        "outcome": { "result": "rejected", "reason": "insufficient_funds" },  // or: "error": { "code": "INVALID_INPUT" }
                                                                   // or: "suspended": { "node": "await-email-verification" }
        "state": { "reservedAmount": 0 },                          // subset of final state
        "visited": ["check-funds"],
        "notVisited": ["screen-compliance", "reserve-funds"],
        "calls": { "getBalance": 1, "reserveFunds": 0 },          // exact call count per listed operation
        "callOrder": ["getAccountStatus", "getBalance"]            // the exact, ordered sequence of all calls
      }
    }
  ]
}
```

`calls` and `callOrder` assert service interactions without naming nodes, so they survive a renamed or restructured workflow. They complement `state` rather than replace it: "`reserveFunds` was not called" and "`reservedAmount` is 0" are different guarantees. Keep `visited`/`notVisited` for paths that matter to the business and involve no service call.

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
- that expectations only reference existing nodes, state keys and operations (`calls`, `callOrder`);
- that mocks only target declared operations, that every sequence is a non-empty array of objects (e.g. `mocks.createAccount[1]` must be an object), and that every mocked response satisfies its operation's contract (e.g. `mocks.createAccount[1].accountId: required field "accountId" is missing`);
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
  "finalState": { "availableBalance": 7500, "reservedAmount": 2500 },
  "warnings": [],
  "steps": 14
}
```

Every trace entry has `step`, `nodeId`, `nodeType`, `label`, `component` (`{ id, label }` or `null`), `stateChanges` and `transition` (`{ via, to, index? }`, or `null` for outcomes and suspensions). `via` is `next`, `onTrue`, `onFalse`, `case`, `rule`, `otherwise` or `retry`; `case` and `rule` add the `index` of the case or rule taken. Entries for some node types carry extra fields:

| nodeType | Extra fields |
|---|---|
| `service` | `target`, `operation`, `response` and `responseSource`. `responseSource` is `default` for the operation's own response, `scenario` for a fixed scenario mock and `sequence` for an entry of a mock sequence. Also `invocation`: the operation's call number in this run (1-based), counted across every node that calls it. A sequence response adds `sequenceLength`. A node with a `request` adds `request`: field → `{ ref?, value }`, resolved. A node with a `retry` adds `retry: { attempt, maxAttempts, exhausted }`. |
| `decision` | `form`: `binary`, `match` or `rules`. **binary:** `condition` (an evaluated condition) and `result`. **match:** `value` (`{ ref, value }`, with `missing: true` when the field was absent) and `matched` (the case index, or `"otherwise"`). **rules:** `rules` (each rule tried: `{ index, condition, result }`) and `matched`. An evaluated condition mirrors the definition: a comparison has resolved `left` and `right` (each `{ ref?, value }`, with `fn` and `args` for a computed value), `op` and `result`; `all`/`any`/`not` have their parts and `result`; a part skipped by short-circuiting is `{ evaluated: false, condition }`. For `hasType`, `left` also has `type`: the actual type (`number`, `string`, `boolean`, `null`, `missing`, `object` or `array`). |
| `stateUpdate` | `values`: key → the resolved value written (`{ ref?, value }`, with `fn` and `args` for a computed value). |
| `wait` | `event` (`{ id, label }`). The run suspended here; `transition` is `null`. |
| `resume` | Lifecycle entry, not a node visit: `lifecycle: true`, `event`, `payload`, `suspendedAtStep`. `nodeId` is the wait node. |
| `outcome` | `result`, `reason`; `values` when the outcome has `set`. |

Error codes:

| Code | Meaning |
|---|---|
| `INVALID_DEFINITION` | The definition failed validation. Nothing ran. |
| `INVALID_SCENARIO` | The scenario is not well-formed, mocks an unknown operation, or mocks a response that breaks the operation's contract. Nothing ran. |
| `INVALID_INPUT` | Input is missing, has the wrong type or has unknown fields. Nothing ran. |
| `INVALID_REFERENCE` | A reference could not be resolved at runtime (for example, an operation not yet called or a missing response field). |
| `TYPE_MISMATCH` | Operand types are invalid for an operator or function. |
| `UNSAFE_ARITHMETIC` | A computed value is outside the safe-integer range. |
| `STEP_LIMIT_EXCEEDED` | No outcome was reached within the step limit. |
| `MOCK_SEQUENCE_EXHAUSTED` | An operation was called more times than its scenario mock sequence has responses. |
| `UNEXPECTED_EVENT` | An event other than the awaited one was delivered, or scenario events were left over when the run reached an outcome. |
| `INVALID_EVENT` | An event was malformed, undeclared, or its payload did not match the declaration. |
| `INVALID_CHECKPOINT` | `resume()` was given a malformed or inconsistent checkpoint, or one of another system. |
| `STALE_CHECKPOINT` | `resume()` was given a checkpoint taken against a different definition. |
| `CONTRACT_VIOLATION` | A request value resolved at call time (typically from state) breaks the operation's request contract. |

From `resume()`, the first four of these (plus `INVALID_DEFINITION`) are **rejections**: `{ accepted: false, rejection }`, and the checkpoint stays resumable.

## Modelling limitations

- Mock responses can vary by call (mock sequences), but not by input or request content, or with time.
- State, requests, responses and payloads are flat and hold primitives only. There are no lists or nested objects, and so no iteration over collections.
- The only functions are `add` and `subtract`.
- There is no general loop construct. Retries and polling use `retry`; any other loop is a cycle in the definition, bounded by `maxSteps`.
- Retries are immediate: no delay, backoff or timeout (there is no clock).
- The engine doesn't enforce that a state key keeps the same value type across writes.
- Asynchronous execution is limited to suspending at a wait node for one declared event and resuming with `resume()`. There are no timeouts on waits, no "any of several events", no events buffered before their wait, no correlation between runs, no parallel branches and no real-time behaviour. Suspended runs are not persisted.
- An earlier call's response can't be referenced once the operation has been called again: `responses.<op>` holds the latest.

## Migrating from format 1

`validate` reports every format-1 shape at its path, with a hint. Change a workspace in this order; [migration-v2.md](migration-v2.md) walks through it with examples.

1. **Operations.** Rename `response` to `default`, and declare the contract in `response`: `{ "fields": { ... } }` for fields every response has, and `{ "status": { "<value>": { "fields": { ... } } } }` for each status the service can return. Take the statuses from the existing scenarios and the operation's description. Add `request` for the fields the service nodes send.
2. **`action` nodes.** Replace each with a `stateUpdate`: `"set": { "<assignTo>": { "<action>": <args> } }`, keeping its `id`, `label` and `next`. Or compute the value where it is used (an outcome `set`, a request).
3. **Guards.** Remove decisions that only check a response's type, range or an unknown status, and the outcomes they led to: the contract guarantees them. Scenarios that mocked such responses now fail with `INVALID_SCENARIO`; turn the knowledge into a contract (a `values`, `min` or `max`) and delete or rewrite the scenario.
4. **Decisions.** Replace chains of `eq` checks on one status with a `match`, and validation chains with `rules`. Duplicated conditions usually become one `rules` decision with `all`.
5. **Retries.** Replace a hand-built retry loop (counter, `add`, "retryable?", "attempts left?") with `retry` on the service node, and the counter in `expect.state` with `expect.calls`.
6. **Outcomes.** Optionally, give each reason its own outcome with a literal reason, and drop state keys that only mirror the outcome (`status`, `reason`).

Then run `validate` and `test`, and compare each scenario's outcome, reason and business state with the previous version.
