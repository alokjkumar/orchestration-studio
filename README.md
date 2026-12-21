# Orchestration Studio

An AI-native prototyping harness that lets Platform Product Managers model, simulate, test and communicate system behaviour without writing code.

You describe a proposed system change to Claude Code in plain language. Claude edits a **declarative JSON system definition**, and a **reusable simulation engine** executes it against **scenarios**, producing a full execution trace. A visualisation layer will render those traces in a later phase.

> **Phase 1 (current):** a proof of concept of the simulation engine. There is no frontend, server, database or external integration. All services are deterministic mocks, and no real financial transactions take place.

## Installation

Requires Node.js 20 or newer.

```sh
npm ci          # installs exact versions from package-lock.json
```

## Usage

```sh
npm test                                          # run all automated tests
npm run typecheck                                 # TypeScript type checking
npm run simulate -- --list                        # list scenarios of the example system
npm run simulate -- successful-transaction        # run a scenario and print its trace
npm run simulate -- compliance-timeout --json     # print the raw result as JSON
npm run simulate -- <scenario> --system <dir>     # use another system directory
```

A system directory contains `system.json` and `scenarios.json`. The CLI exits with:
- `0` if the result meets the scenario's expectations
- `1` if it does not
- `2` for usage, file or validation errors

Example output (abridged):

```
Execution trace
   6. decision    Sufficient funds?  [Transaction Service]
        state.availableBalance (10000) gte input.amount (2500) → true
        onTrue → screen-compliance
   7. service     Call compliance screening  [Transaction Service]
        call Compliance Screening.screenTransaction → {"status":"timeout"} (scenario mock)
        next → check-compliance-timeout
   ...
Outcome:   REJECTED (reason: compliance_timeout) after 10 steps
Final state: status="rejected" availableBalance=10000 reservedAmount=0 rejectionReason="compliance_timeout"
```

### Using the engine from code

```ts
import { simulate, checkExpectations } from "./engine/simulator";

const result = simulate(systemJson, { input: { amount: 2500 }, mocks: { screenTransaction: { status: "timeout" } } });
if (result.status === "completed") console.log(result.outcome.result, result.outcome.reason);
```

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
tests/             Vitest suites (scenarios, validation, engine)
scripts/simulate.ts CLI
```

---

## System definition reference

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

`response` is the default deterministic response, which any JSON object can be. A scenario can replace it for one run.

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

Reference path segments must be identifiers. `__proto__`, `prototype` and `constructor` are rejected, and lookups only follow an object's own properties.

### Nodes

Every node has `id`, `type` and `label`. It may also have a `description`, and a `component` naming the component that owns it.

**trigger**: the single entry point.

```json
{ "id": "receive-transaction", "type": "trigger", "label": "Receive transaction",
  "component": "transaction-service", "next": "check-amount" }
```

**service**: invokes a mocked operation on a target component. The response is recorded in the trace and can be read with `responses.<operationId>.<field>`.

```json
{ "id": "get-balance", "type": "service", "label": "Retrieve available balance",
  "component": "transaction-service", "target": "ledger", "operation": "getBalance", "next": "record-balance" }
```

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

**outcome**: terminates execution. `result` is any string you choose (for example `accepted`, `rejected` or `pending_review`), and the engine never interprets it. `reason` is optional.

```json
{ "id": "rejected", "type": "outcome", "label": "Transaction rejected",
  "result": "rejected", "reason": { "ref": "state.rejectionReason" } }
```

### Comparison operators

There is no implicit type coercion.

| Operator | Operands | Semantics |
|---|---|---|
| `eq`, `neq` | same primitive type, or either side `null` | strict equality. Comparing different types (`"10"` vs `10`) fails with `TYPE_MISMATCH`. |
| `gt`, `gte`, `lt`, `lte` | two finite numbers | numeric ordering. Anything else fails with `TYPE_MISMATCH`. |
| `in` | primitive `in` a literal array `{ "value": [...] }` | strict-equality membership |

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

## Scenario reference

```jsonc
{
  "scenarios": [
    {
      "name": "insufficient-funds",
      "description": "optional",
      "input": { "amount": 50000, "currency": "EUR" },            // missing fields use defaults
      "mocks": { "getBalance": { "availableBalance": 1000 } },     // keyed by operation id; replaces the default response
      "expect": {
        "outcome": { "result": "rejected", "reason": "insufficient_funds" },  // or: "error": { "code": "INVALID_INPUT" }
        "state": { "reservedAmount": 0 },                          // subset of final state
        "visited": ["check-funds"],
        "notVisited": ["screen-compliance", "reserve-funds"]
      }
    }
  ]
}
```

`validateScenarioFile(system, json)` checks:
- that expectations only reference existing nodes and state keys;
- that mocks only target declared operations;
- that outcome results are ones some outcome node can produce;
- that error codes are known.

---

## Simulation result reference

```jsonc
{
  "status": "completed",                 // or "error"
  "systemId": "transaction-processing",
  "input": { "amount": 2500, "currency": "GBP", "accountId": "acc-001" },  // after defaults
  "outcome": { "nodeId": "accepted", "label": "Transaction accepted", "result": "accepted", "reason": null },
  // when status is "error":  "error": { "code", "message", "nodeId"?, "issues"? }
  "trace": [ /* TraceEntry, in execution order */ ],
  "stateChanges": [ { "step": 5, "nodeId": "record-balance", "key": "availableBalance", "before": 0, "after": 10000 } ],
  "finalState": { "status": "accepted", "availableBalance": 7500, "reservedAmount": 2500, "rejectionReason": null },
  "warnings": [],
  "steps": 14
}
```

Every trace entry has `step`, `nodeId`, `nodeType`, `label`, `component` (`{ id, label }` or `null`), `stateChanges` and `transition` (`{ via: "next" | "onTrue" | "onFalse", to }`, or `null` for outcomes). Entries for some node types carry extra fields:

| nodeType | Extra fields |
|---|---|
| `service` | `target`, `operation`, `response`, `responseSource` (`default` or `scenario`) |
| `decision` | `left` and `right` (each `{ ref?, value }`, resolved), `op`, `result` |
| `action` | `action`, `args` (resolved), `result`, `assignTo` |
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

## Known limitations (Phase 1)

- Mock responses are fixed per run. They cannot vary by input, by call count or with time.
- State is flat and holds primitives only. There are no lists or nested objects.
- A decision evaluates a single condition. There is no `and` / `or`.
- Only `add` and `subtract` actions are available.
- The engine doesn't enforce that a state key keeps the same value type across writes.
- No async processing, retries, parallel branches, real-time behaviour or visualisation.

## License

[MIT](LICENSE) © 2026 Alok Kumar
