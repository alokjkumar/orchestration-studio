/**
 * FRAMEWORK TESTS. Definition and scenario validation: malformed definitions must
 * be rejected before execution with clear, located messages. Uses only inline
 * systems and the frozen fixture in tests/fixtures (never systems/).
 */
import { describe, expect, it } from "vitest";
import { validateScenarioFile, validateSystem } from "../engine/schema";
import { simulate } from "../engine/simulator";
import type { SystemDefinition } from "../engine/types";
import { loadReferenceSystem, minimalSystem } from "./helpers";

function errorsFor(definition: unknown): string[] {
  const result = validateSystem(definition);
  expect(result.ok).toBe(false);
  return result.ok ? [] : result.errors.map((e) => `${e.path}: ${e.message}`);
}

function nodeById(definition: any, id: string): any {
  return definition.nodes.find((n: any) => n.id === id);
}

describe("malformed system definitions", () => {
  it("rejects non-object input", () => {
    expect(errorsFor(null).join()).toMatch(/expected object/i);
    expect(errorsFor("system").join()).toMatch(/expected object/i);
  });

  it("is reported by simulate as INVALID_DEFINITION without executing anything", () => {
    const def = minimalSystem();
    def.nodes[0].next = "missing";
    const result = simulate(def, {});
    expect(result.status).toBe("error");
    if (result.status !== "error") return;
    expect(result.error.code).toBe("INVALID_DEFINITION");
    expect(result.error.issues?.[0]?.message).toContain('unknown node "missing"');
    expect(result.trace).toEqual([]);
    expect(result.finalState).toBeNull();
  });

  it("rejects duplicate node ids", () => {
    const def = minimalSystem();
    def.nodes.push({ id: "yes", type: "outcome", label: "Dup", result: "yes" });
    expect(errorsFor(def)).toContain('nodes: duplicate node id "yes"');
  });

  it("rejects duplicate component and operation ids", () => {
    const def = minimalSystem();
    def.components.push({ id: "svc", label: "Again" });
    def.operations.push({ id: "lookup", component: "svc", label: "Again", response: {}, default: {} });
    const errors = errorsFor(def);
    expect(errors).toContain('components: duplicate component id "svc"');
    expect(errors).toContain('operations: duplicate operation id "lookup"');
  });

  it("rejects transitions to unknown nodes", () => {
    const def = minimalSystem();
    def.nodes[1].onFalse = "nowhere";
    expect(errorsFor(def)).toContain('nodes[1] (check): transition to unknown node "nowhere"');
  });

  it("rejects unsupported node types", () => {
    const def = minimalSystem();
    def.nodes[1].type = "loop";
    expect(errorsFor(def).join()).toContain('unsupported node type "loop"');
  });

  it("rejects unsupported operators", () => {
    const def = minimalSystem();
    def.nodes[1].condition.op = "contains";
    expect(errorsFor(def).join()).toContain('unsupported operator "contains"');
  });

  it("rejects unsupported functions and wrong arity in computed values", () => {
    const def = minimalSystem();
    def.nodes[0].next = "act";
    def.nodes.push({ id: "act", type: "stateUpdate", label: "Act", set: { counter: { multiply: [{ value: 1 }, { value: 2 }] } }, next: "check" });
    expect(errorsFor(def)).toEqual([
      'nodes[4].set.counter: unsupported function "multiply"; a value is { "ref": "<scope>.<path>" }, { "value": <string | number | boolean | null> } or a computation { "add": [<value>, <value>] } / { "subtract": [<value>, <value>] }',
    ]);

    def.nodes.at(-1).set.counter = { add: [{ value: 1 }] };
    expect(errorsFor(def)).toContain('nodes[4].set.counter.add: "add" takes 2 values (got 1)');
    def.nodes.at(-1).set.counter = { add: [{ value: 1 }, { value: 1 }], ref: "state.counter" };
    expect(errorsFor(def).join()).toContain('mixes "ref" and "add"');
  });

  it("checks the arguments of a computation where their type is known", () => {
    const def = minimalSystem();
    def.input.name = { type: "string", label: "Name" };
    def.nodes[0].next = "act";
    def.nodes.push({ id: "act", type: "stateUpdate", label: "Act", set: { counter: { add: [{ ref: "input.name" }, { value: "1" }] } }, next: "check" });
    expect(errorsFor(def)).toEqual([
      'nodes[4] (act).set.counter.add[0]: "add" needs integers, but "input.name" is a string',
      'nodes[4] (act).set.counter.add[1]: "add" needs safe integers; got "1"',
    ]);
  });

  it("explains how to migrate a format-1 action node", () => {
    const def = minimalSystem();
    def.nodes[0].next = "act";
    def.nodes.push({ id: "act", type: "action", label: "Act", action: "subtract", args: [{ ref: "state.counter" }, { value: 1 }], assignTo: "counter", next: "check" });
    expect(errorsFor(def)).toEqual([
      'nodes[4] (act): the "action" node type was removed in format 2. Use a "stateUpdate" with a computed value: "set": { "counter": { "subtract": [{"ref":"state.counter"},{"value":1}] } }, or compute it where it is used. See "Migrating from format 1" in the reference.',
    ]);
  });

  it("rejects unknown keys (typos) on nodes", () => {
    const def = minimalSystem();
    def.nodes[0].nxt = "check";
    expect(errorsFor(def).join()).toMatch(/nxt/);
  });

  it("requires labels on nodes", () => {
    const def = minimalSystem();
    delete def.nodes[0].label;
    expect(errorsFor(def).join()).toContain("nodes[0].label");
  });

  it("requires exactly one trigger and at least one outcome", () => {
    const noTrigger = minimalSystem();
    noTrigger.nodes[0] = { id: "start", type: "outcome", label: "Start", result: "x" };
    expect(errorsFor(noTrigger)).toContain("nodes: must contain exactly one trigger node (found 0)");

    const twoTriggers = minimalSystem();
    twoTriggers.nodes.push({ id: "start2", type: "trigger", label: "Again", next: "check" });
    expect(errorsFor(twoTriggers)).toContain("nodes: must contain exactly one trigger node (found 2)");

    const noOutcome = minimalSystem();
    noOutcome.nodes = noOutcome.nodes.slice(0, 2);
    noOutcome.nodes[1].onTrue = "check";
    noOutcome.nodes[1].onFalse = "check";
    expect(errorsFor(noOutcome)).toContain("nodes: must contain at least one outcome node");
  });

  it("requires hasType to check a reference against a known type name", () => {
    const def = minimalSystem();
    def.nodes[1].condition = { left: { ref: "input.n" }, op: "hasType", right: { value: "integer" } };
    expect(errorsFor(def).join()).toContain(
      'nodes[1].condition.right: operator "hasType" requires { "value": <type> } with type one of: number, string, boolean, null, missing (got "integer")',
    );

    for (const right of [{ value: 5 }, { value: null }, { ref: "input.n" }, { value: ["number"] }]) {
      def.nodes[1].condition = { left: { ref: "input.n" }, op: "hasType", right };
      expect(errorsFor(def).join(), JSON.stringify(right)).toContain('operator "hasType" requires { "value": <type> }');
    }

    def.nodes[1].condition = { left: { value: 1 }, op: "hasType", right: { value: "number" } };
    expect(errorsFor(def)).toContain('nodes[1].condition.left: operator "hasType" requires a reference: { "ref": "..." }');
  });

  it("accepts every supported hasType type name", () => {
    for (const type of ["number", "string", "boolean", "null", "missing"]) {
      const def = minimalSystem();
      def.nodes[1].condition = { left: { ref: "input.n" }, op: "hasType", right: { value: type } };
      expect(validateSystem(def).ok, type).toBe(true);
    }
  });

  it("rejects array operands outside the in operator, and in without an array", () => {
    const def = minimalSystem();
    def.nodes[1].condition.right = { value: [1, 2] };
    expect(errorsFor(def).join()).toContain('operator "gt" does not accept an array');

    def.nodes[1].condition = { left: { ref: "input.n" }, op: "in", right: { value: 1 } };
    expect(errorsFor(def).join()).toContain('operator "in" requires');
  });
});

describe("components and operations", () => {
  it("rejects unknown owning components", () => {
    const def = minimalSystem();
    def.nodes[0].component = "ghost";
    expect(errorsFor(def)).toContain('nodes[0] (start).component: unknown component "ghost"');
  });

  it("rejects service nodes with unknown targets or operations", () => {
    const def = loadReferenceSystem();
    nodeById(def, "get-balance").target = "bank";
    nodeById(def, "reserve-funds").operation = "teleportFunds";
    const errors = errorsFor(def).join("\n");
    expect(errors).toContain('unknown component "bank"');
    expect(errors).toContain('unknown operation "teleportFunds"');
  });

  it("rejects an operation invoked on a component that does not own it", () => {
    const def = loadReferenceSystem();
    nodeById(def, "get-balance").operation = "screenTransaction";
    expect(errorsFor(def).join()).toContain('operation "screenTransaction" belongs to component "compliance", not "ledger"');
  });

  it("rejects operations whose component is unknown", () => {
    const def = minimalSystem();
    def.operations[0].component = "ghost";
    expect(errorsFor(def)).toContain('operations[0].component: unknown component "ghost"');
  });
});

describe("references and state", () => {
  it("rejects undeclared input fields, state keys and operations", () => {
    const def = minimalSystem();
    def.nodes[1].condition.left = { ref: "input.missing" };
    def.nodes[1].condition.right = { ref: "state.missing" };
    def.nodes[2].reason = { ref: "responses.unknownOp.value" };
    const errors = errorsFor(def).join("\n");
    expect(errors).toContain('input field "missing" is not declared');
    expect(errors).toContain('state key "missing" is not declared in initialState');
    expect(errors).toContain('operation "unknownOp" is not declared');
  });

  it("rejects unknown reference scopes and malformed paths", () => {
    const def = minimalSystem();
    def.nodes[1].condition.left = { ref: "env.HOME" };
    expect(errorsFor(def).join()).toContain("must start with one of: input, state, responses");

    def.nodes[1].condition.left = { ref: "input" };
    expect(errorsFor(def).join()).toContain("must include a path");

    def.nodes[1].condition.left = { ref: "input.a..b" };
    expect(errorsFor(def).join()).toContain('invalid segment ""');
  });

  it("rejects unsafe reference paths", () => {
    for (const ref of ["state.__proto__", "input.constructor", "responses.lookup.prototype"]) {
      const def = minimalSystem();
      def.nodes[1].condition.left = { ref };
      expect(errorsFor(def).join()).toMatch(/reserved segment|invalid segment/);
    }
  });

  it("rejects reserved keys anywhere in the definition", () => {
    const def = JSON.parse(
      JSON.stringify(minimalSystem()).replace('"default":{"value":1}', '"default":{"__proto__":{"polluted":true}}'),
    );
    expect(errorsFor(def)).toContain('operations[0].default.__proto__: reserved key "__proto__" is not allowed');
    expect(({} as Record<string, unknown>).polluted).toBeUndefined();
  });

  it("rejects writes to undeclared state keys", () => {
    const def = minimalSystem();
    def.nodes[0].next = "update";
    def.nodes.push({ id: "update", type: "stateUpdate", label: "U", set: { nope: { value: 1 } }, next: "check" });
    expect(errorsFor(def).join()).toContain('state key "nope" is not declared in initialState');
  });

  it("rejects responses references without a field path", () => {
    const def = minimalSystem();
    def.nodes[2].reason = { ref: "responses.lookup" };
    expect(errorsFor(def).join()).toContain("must address a field inside the response");
  });
});

describe("input metadata", () => {
  it("validates default values against declared types", () => {
    const cases: Array<[string, unknown]> = [
      ["integer", 1.5],
      ["integer", "10"],
      ["integer", Number.MAX_SAFE_INTEGER + 1],
      ["string", 5],
      ["boolean", "true"],
      ["number", null],
    ];
    for (const [type, value] of cases) {
      const def = minimalSystem();
      def.input.n = { type, label: "N", default: value };
      expect(errorsFor(def).join(), `${type} / ${value}`).toContain("input.n.default");
    }
  });

  it("rejects unsupported input types and missing labels", () => {
    const def = minimalSystem();
    def.input.n = { type: "decimal", label: "N" };
    expect(errorsFor(def).join()).toContain('unsupported input type "decimal"');

    def.input.n = { type: "integer" };
    expect(errorsFor(def).join()).toContain("input.n.label");
  });

  it("rejects the legacy primitive input declaration", () => {
    const def = minimalSystem();
    def.input.n = "integer";
    expect(errorsFor(def).join()).toContain("input.n");
  });
});

describe("unreachable nodes", () => {
  it("produces a non-blocking warning", () => {
    const def = minimalSystem();
    def.nodes.push({ id: "orphan", type: "outcome", label: "Orphan", result: "orphan" });
    const validation = validateSystem(def);
    expect(validation.ok).toBe(true);
    expect(validation.warnings).toEqual([
      { code: "UNREACHABLE_NODE", nodeId: "orphan", message: 'node "orphan" is not reachable from the trigger' },
    ]);

    const result = simulate(def, {});
    expect(result.status).toBe("completed");
    expect(result.warnings).toHaveLength(1);
  });
});

describe("scenario files", () => {
  const validation = validateSystem(loadReferenceSystem());
  const system = (validation.ok ? validation.system : undefined) as SystemDefinition;

  const scenario = (expect: object, extra: object = {}) => ({
    scenarios: [{ name: "s", input: {}, expect, ...extra }],
  });

  it("rejects expectations that reference unknown nodes or state keys", () => {
    const result = validateScenarioFile(
      system,
      scenario({ outcome: { result: "accepted" }, state: { balance: 1 }, visited: ["nope"], notVisited: ["gone"] }),
    );
    expect(result.ok).toBe(false);
    if (result.ok) return;
    const messages = result.errors.map((e) => e.message);
    expect(messages).toContain('unknown state key "balance"');
    expect(messages).toContain('unknown node "nope"');
    expect(messages).toContain('unknown node "gone"');
  });

  it("rejects unknown operations in call expectations", () => {
    const result = validateScenarioFile(
      system,
      scenario({ outcome: { result: "accepted" }, calls: { chargeCard: 1, getBalance: -1 }, callOrder: ["getBalance", "refund"] }),
    );
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.errors.map((e) => e.path)).toEqual(expect.arrayContaining(["scenarios[0].expect.calls.getBalance"]));
    const ok = validateScenarioFile(system, scenario({ outcome: { result: "accepted" }, calls: { chargeCard: 1 }, callOrder: ["refund"] }));
    expect(ok.ok).toBe(false);
    if (ok.ok) return;
    expect(ok.errors).toEqual([
      { path: "scenarios[0] (s).expect.calls.chargeCard", message: 'unknown operation "chargeCard"' },
      { path: "scenarios[0] (s).expect.callOrder[0]", message: 'unknown operation "refund"' },
    ]);
  });

  it("rejects unknown mock operations, outcome results and error codes", () => {
    const result = validateScenarioFile(
      system,
      scenario({ outcome: { result: "pending_review" } }, { mocks: { chargeCard: { ok: true } } }),
    );
    expect(result.ok).toBe(false);
    if (result.ok) return;
    const messages = result.errors.map((e) => e.message);
    expect(messages).toContain('unknown operation "chargeCard"');
    expect(messages).toContain('no outcome node produces result "pending_review"');

    expect(validateScenarioFile(system, scenario({ error: { code: "BOOM" } })).ok).toBe(false);
  });

  it("requires exactly one of outcome or error", () => {
    expect(validateScenarioFile(system, scenario({})).ok).toBe(false);
    expect(
      validateScenarioFile(system, scenario({ outcome: { result: "accepted" }, error: { code: "INVALID_INPUT" } })).ok,
    ).toBe(false);
  });

  it("rejects duplicate scenario names", () => {
    const s = { name: "dup", expect: { outcome: { result: "accepted" } } };
    const result = validateScenarioFile(system, { scenarios: [s, s] });
    expect(result.ok).toBe(false);
  });

  it("rejects unknown mock operations at simulation time", () => {
    const result = simulate(loadReferenceSystem(), { mocks: { chargeCard: { ok: true } } });
    expect(result.status === "error" && result.error.code).toBe("INVALID_SCENARIO");
  });
});

describe("events and wait nodes", () => {
  const withWait = (extra: (s: any) => void = () => {}) => {
    const s = minimalSystem();
    s.events = [{ id: "signal", label: "Signal", payload: { ok: { type: "boolean", label: "OK" } } }];
    s.nodes[0].next = "wait";
    s.nodes.push({ id: "wait", type: "wait", label: "Wait", event: "signal", next: "check" });
    extra(s);
    return validateSystem(s);
  };
  const errorsOf = (v: ReturnType<typeof validateSystem>) => (v.ok ? [] : v.errors);

  it("accepts a wait node on a declared event", () => {
    const v = withWait();
    expect(errorsOf(v)).toEqual([]);
    expect(v.warnings).toEqual([]);
  });

  it("rejects a wait node on an undeclared event", () => {
    expect(errorsOf(withWait((s) => (s.nodes.at(-1).event = "nope")))).toEqual([{ path: "nodes[4] (wait).event", message: 'unknown event "nope"' }]);
  });

  it("rejects malformed and duplicate event declarations", () => {
    expect(errorsOf(withWait((s) => s.events.push({ id: "signal", label: "Again" })))).toEqual([{ path: "events", message: 'duplicate event id "signal"' }]);
    expect(errorsOf(withWait((s) => (s.events[0].payload.ok.type = "object")))[0]?.path).toBe("events[0].payload.ok.type");
    expect(errorsOf(withWait((s) => (s.events[0].payload.ok.default = "yes")))[0]?.path).toBe("events[0].payload.ok.default");
    expect(errorsOf(withWait((s) => (s.events[0].extra = 1)))[0]?.path).toBe("events[0]");
  });

  it("checks events.* references against the declared payload", () => {
    const refTo = (ref: string) =>
      errorsOf(withWait((s) => (s.nodes.find((n: any) => n.id === "check").condition = { left: { ref }, op: "eq", right: { value: true } })));
    expect(refTo("events.signal.ok")).toEqual([]);
    expect(refTo("events.nope.ok")).toEqual([{ path: "nodes[1] (check).condition.left", message: 'event "nope" is not declared' }]);
    expect(refTo("events.signal.missing")).toEqual([{ path: "nodes[1] (check).condition.left", message: 'event "signal" has no payload field "missing"' }]);
    expect(refTo("events.signal")).toEqual([{ path: "nodes[1] (check).condition.left", message: 'reference "events.signal" must address a payload field' }]);
    expect(refTo("events.signal.ok.deeper")).toEqual([{ path: "nodes[1] (check).condition.left", message: 'payload field "ok" is a primitive and has no nested path' }]);
  });

  it("scenario expectations: exactly one of outcome, error or suspended", () => {
    const v = withWait();
    if (!v.ok) throw new Error("invalid");
    const file = (expect: unknown) => validateScenarioFile(v.system, { scenarios: [{ name: "s", expect }] });
    expect(file({ suspended: { node: "wait" } }).ok).toBe(true);
    expect(file({}).ok).toBe(false);
    expect(file({ error: { code: "UNEXPECTED_EVENT" }, suspended: { node: "wait" } }).ok).toBe(false);
    expect(file({ error: { code: "STALE_CHECKPOINT" } }).ok).toBe(true);
  });
});

describe("service contracts", () => {
  /** minimalSystem with a "score" operation: status ok (riskScore 0–100, optional note) or unavailable. */
  function contractSystem(): any {
    const def = minimalSystem();
    def.operations = [
      {
        id: "score",
        component: "svc",
        label: "Score",
        request: { amount: { type: "integer", min: 1 }, channel: { type: "string", values: ["web", "app"], optional: true } },
        response: {
          fields: { traceId: { type: "string" } },
          status: {
            ok: { label: "Scored", fields: { riskScore: { type: "number", min: 0, max: 100 }, note: { type: "string", optional: true } } },
            unavailable: {},
          },
        },
        default: { status: "ok", traceId: "t-1", riskScore: 20 },
      },
    ];
    def.input.amount = { type: "integer", label: "Amount", default: 10 };
    def.nodes[0].next = "call";
    def.nodes.push({ id: "call", type: "service", label: "Call", target: "svc", operation: "score", request: { amount: { ref: "input.amount" } }, next: "check" });
    return def;
  }

  it("accepts a well-formed contract", () => {
    expect(validateSystem(contractSystem()).ok).toBe(true);
  });

  it("requires a contract and a default response", () => {
    const def = minimalSystem();
    delete def.operations[0].default;
    def.operations[0].response = { value: 1 };
    expect(errorsFor(def)).toEqual([
      'operations[0].response: this is a format-1 example response. Rename it to "default" and declare the response contract in "response" ({ "fields": { ... } } and/or { "status": { ... } }). See "Migrating from format 1" in the reference.',
    ]);
    const noDefault = minimalSystem();
    delete noDefault.operations[0].default;
    expect(errorsFor(noDefault).join()).toContain("operations[0].default");
  });

  it("rejects malformed field specs, with their location", () => {
    const cases: Array<[object, string]> = [
      [{ type: "date" }, "unsupported field type"],
      [{ type: "string", min: 1 }, '"min" and "max" apply only to integer and number fields'],
      [{ type: "integer", min: 5, max: 1 }, "min 5 is greater than max 1"],
      [{ type: "integer", values: [1, "2"] }, '"2" is not a valid integer'],
      [{ type: "integer", values: [1, 1] }, "duplicate value 1"],
      [{ type: "integer", values: [9], max: 5 }, "9 is above max 5"],
      [{ type: "string", colour: "red" }, "colour"],
    ];
    for (const [spec, message] of cases) {
      const def = contractSystem();
      def.operations[0].response.fields.traceId = spec;
      expect(errorsFor(def).join("\n"), JSON.stringify(spec)).toContain(message);
    }
  });

  it("rejects fields declared twice and a status declared as a field", () => {
    const def = contractSystem();
    def.operations[0].response.status.unavailable.fields = { traceId: { type: "string" } };
    expect(errorsFor(def)).toContain('operations[0].response.status.unavailable.fields.traceId: field "traceId" is already a shared response field');
    const status = contractSystem();
    status.operations[0].response.fields.status = { type: "string" };
    expect(errorsFor(status)).toContain('operations[0].response.fields.status: "status" is declared by the response\'s "status" variants');
  });

  it("checks the default response against the contract", () => {
    const def = contractSystem();
    def.operations[0].default = { status: "ok", traceId: "t", riskScore: 120, extra: 1 };
    expect(errorsFor(def)).toEqual([
      'operations[0] (score).default.extra: field "extra" is not declared in the contract of "score"',
      "operations[0] (score).default.riskScore: 120 is above the maximum 100",
    ]);
  });

  it("checks requests against the request contract before running", () => {
    const missing = contractSystem();
    delete nodeById(missing, "call").request;
    expect(errorsFor(missing)).toEqual(['nodes[4] (call).request: required request field "amount" of "score" is missing']);

    const unknown = contractSystem();
    nodeById(unknown, "call").request.colour = { value: "red" };
    expect(errorsFor(unknown)).toEqual(['nodes[4] (call).request.colour: "score" declares no request field "colour"']);

    const literal = contractSystem();
    nodeById(literal, "call").request.channel = { value: "fax" };
    expect(errorsFor(literal)).toEqual(['nodes[4] (call).request.channel: "fax" is not one of: "web", "app"']);

    const typed = contractSystem();
    typed.input.label = { type: "string", label: "Label", default: "x" };
    nodeById(typed, "call").request.amount = { ref: "input.label" };
    expect(errorsFor(typed)).toEqual(['nodes[4] (call).request.amount: "input.label" is a string, but "score" expects an integer']);

    const noRequest = minimalSystem();
    noRequest.nodes[0].next = "call";
    noRequest.nodes.push({ id: "call", type: "service", label: "Call", target: "svc", operation: "lookup", request: { x: { value: 1 } }, next: "check" });
    expect(errorsFor(noRequest)).toEqual([
      'nodes[4] (call).request: operation "lookup" declares no request; remove "request" or declare one in the operation\'s contract',
    ]);
  });

  it("only allows references to declared response fields", () => {
    const def = contractSystem();
    def.nodes[1].condition.left = { ref: "responses.score.risk" };
    expect(errorsFor(def)).toEqual(['nodes[1] (check).condition.left: the contract of "score" declares no response field "risk"']);
    for (const ref of ["responses.score.status", "responses.score.traceId", "responses.score.riskScore", "responses.score.note"]) {
      const ok = contractSystem();
      ok.nodes[1].condition = { left: { ref }, op: "hasType", right: { value: "string" } };
      expect(validateSystem(ok).ok, ref).toBe(true);
    }
  });

  it("checks every scenario mock and sequence entry against the contract, with its location", () => {
    const validation = validateSystem(contractSystem());
    if (!validation.ok) throw new Error("fixture invalid");
    const result = validateScenarioFile(validation.system, {
      scenarios: [
        { name: "bad-fixed", mocks: { score: { status: "ok", traceId: "t", riskScore: "85" } }, expect: { outcome: { result: "yes" } } },
        { name: "bad-sequence", mocks: { score: [{ status: "unavailable", traceId: "t" }, { status: "degraded", traceId: "t" }] }, expect: { outcome: { result: "yes" } } },
        { name: "variant", mocks: { score: { status: "unavailable", traceId: "t", riskScore: 5 } }, expect: { outcome: { result: "yes" } } },
        { name: "fine", mocks: { score: [{ status: "unavailable", traceId: "t" }, { status: "ok", traceId: "t", riskScore: 0, note: "n" }] }, expect: { outcome: { result: "yes" } } },
      ],
    });
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.errors).toEqual([
      { path: "scenarios[0] (bad-fixed).mocks.score.riskScore", message: 'expected number, got "85"' },
      { path: "scenarios[1] (bad-sequence).mocks.score[1].status", message: '"degraded" is not a declared status; expected one of: ok, unavailable' },
      { path: "scenarios[2] (variant).mocks.score.riskScore", message: 'field "riskScore" is only part of a response with status "ok"' },
    ]);
  });

  it("rejects a mock that breaks the contract as INVALID_SCENARIO before running", () => {
    const result = simulate(contractSystem(), { mocks: { score: [{ status: "ok", traceId: "t" }] } });
    expect(result.status === "error" && result.error).toMatchObject({
      code: "INVALID_SCENARIO",
      issues: [{ path: "mocks.score[0].riskScore", message: 'required field "riskScore" is missing (status "ok")' }],
    });
    expect(result.trace).toEqual([]);
  });

  it("restricts event payload fields to their declared values", () => {
    const def = minimalSystem();
    def.events = [{ id: "verified", label: "Verified", payload: { outcome: { type: "string", label: "Outcome", values: ["verified", 3], default: "maybe" } } }];
    const errors = errorsFor(def);
    expect(errors).toContain('events[0].payload.outcome.values[1]: 3 is not a valid string');
    expect(errors).toContain('events[0].payload.outcome.default: default "maybe" is not one of the declared values');
  });
});
