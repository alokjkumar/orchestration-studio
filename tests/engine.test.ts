/**
 * FRAMEWORK TESTS. Engine behaviour, using only inline systems and the frozen
 * fixture in tests/fixtures (never systems/): step limits, isolation,
 * input handling, comparison semantics, arithmetic safety and extensibility.
 */
import { describe, expect, it } from "vitest";
import { checkExpectations, compare, simulate } from "../engine/simulator";
import type { SimulationResult } from "../engine/types";
import { loadReferenceSystem, minimalSystem } from "./helpers";

function expectError(result: SimulationResult, code: string) {
  expect(result.status).toBe("error");
  if (result.status !== "error") throw new Error("expected error");
  expect(result.error.code).toBe(code);
  return result.error;
}

function decisionSystem(condition: object, input: object = { n: { type: "integer", label: "N", default: 1 } }) {
  const def = minimalSystem();
  def.input = input;
  def.nodes[1].condition = condition;
  return def;
}

describe("step limit", () => {
  function loopingSystem(maxSteps?: number) {
    const def = minimalSystem();
    if (maxSteps !== undefined) def.maxSteps = maxSteps;
    def.nodes = [
      { id: "start", type: "trigger", label: "Start", next: "increment" },
      {
        id: "increment",
        type: "stateUpdate",
        label: "Increment",
        set: { counter: { add: [{ ref: "state.counter" }, { value: 1 }] } },
        next: "loop",
      },
      {
        id: "loop",
        type: "decision",
        label: "Keep going?",
        condition: { left: { ref: "state.counter" }, op: "gte", right: { value: 0 } },
        onTrue: "increment",
        onFalse: "done",
      },
      { id: "done", type: "outcome", label: "Done", result: "done" },
    ];
    return def;
  }

  it("stops safely when the definition's maxSteps is exceeded", () => {
    const result = simulate(loopingSystem(10), {});
    const error = expectError(result, "STEP_LIMIT_EXCEEDED");
    expect(error.message).toContain("step limit of 10");
    expect(result.trace).toHaveLength(10);
    expect(result.steps).toBe(10);
    expect(result.trace.some((e) => e.nodeType === "outcome")).toBe(false);
    expect(result.finalState).toEqual({ counter: 5 });
  });

  it("uses the engine default when maxSteps is not declared", () => {
    const result = simulate(loopingSystem(), {});
    expectError(result, "STEP_LIMIT_EXCEEDED");
    expect(result.trace).toHaveLength(100);
  });

  it("allows the caller to override the limit", () => {
    const result = simulate(loopingSystem(10), {}, { maxSteps: 3 });
    expectError(result, "STEP_LIMIT_EXCEEDED");
    expect(result.trace).toHaveLength(3);
  });

  it("does not trip when an outcome is reached exactly at the limit", () => {
    const result = simulate(minimalSystem(), {}, { maxSteps: 3 });
    expect(result.status).toBe("completed");
    expect(result.steps).toBe(3);
  });
});

describe("state isolation", () => {
  it("does not leak state between executions", () => {
    const definition = loadReferenceSystem();
    const first = simulate(definition, { input: { amount: 2500 } });
    const second = simulate(definition, { input: { amount: 4000 } });
    const third = simulate(definition, { input: { amount: 2500 } });

    expect(first.finalState).toMatchObject({ availableBalance: 7500, reservedAmount: 2500 });
    expect(second.finalState).toMatchObject({ availableBalance: 6000, reservedAmount: 4000 });
    expect(third).toEqual(first);
  });

  it("does not mutate the definition or scenario", () => {
    const definition = loadReferenceSystem();
    const scenario = { input: { amount: 2500 }, mocks: { getBalance: { availableBalance: 5000 } } };
    const definitionBefore = structuredClone(definition);
    const scenarioBefore = structuredClone(scenario);

    simulate(definition, scenario);

    expect(definition).toEqual(definitionBefore);
    expect(scenario).toEqual(scenarioBefore);
  });

  it("returns results that cannot affect later executions", () => {
    const definition = loadReferenceSystem();
    const first = simulate(definition, {});
    first.finalState!.availableBalance = 999;
    const getBalance = first.trace.find((e) => e.nodeType === "service");
    if (getBalance?.nodeType === "service") getBalance.response.availableBalance = 1;

    const second = simulate(definition, {});
    expect(second.finalState).toMatchObject({ availableBalance: 7500 });
  });

  it("isolates scenario mocks to their own run", () => {
    const definition = loadReferenceSystem();
    const failed = simulate(definition, { mocks: { screenTransaction: { status: "failed" } } });
    const passed = simulate(definition, {});
    expect(failed.status === "completed" && failed.outcome.reason).toBe("compliance_failed");
    expect(passed.status === "completed" && passed.outcome.result).toBe("accepted");
  });
});

describe("input resolution", () => {
  it("applies declared defaults and reports the resolved input", () => {
    const result = simulate(loadReferenceSystem(), { input: { amount: 100 } });
    expect(result.input).toEqual({ amount: 100, currency: "GBP", accountId: "acc-001" });
  });

  it("rejects missing required inputs, wrong types and unknown fields", () => {
    const def = minimalSystem();
    def.input = {
      n: { type: "integer", label: "N" },
      flag: { type: "boolean", label: "Flag" },
      ratio: { type: "number", label: "Ratio", default: 0.5 },
    };
    const error = expectError(simulate(def, { input: { flag: "yes", ratio: "0.5", extra: 1 } }), "INVALID_INPUT");
    expect(error.issues).toEqual(
      expect.arrayContaining([
        { path: "input.extra", message: 'unknown input field "extra"' },
        { path: "input.n", message: 'required input "n" (N) is missing' },
        { path: "input.flag", message: 'expected boolean, got "yes"' },
        { path: "input.ratio", message: 'expected number, got "0.5"' },
      ]),
    );
  });

  it("rejects non-integer and unsafe integer amounts", () => {
    for (const amount of [10.5, Number.MAX_SAFE_INTEGER + 1, "2500"]) {
      expectError(simulate(loadReferenceSystem(), { input: { amount } }), "INVALID_INPUT");
    }
  });

  it("rejects malformed scenarios", () => {
    expectError(simulate(minimalSystem(), { input: "n=1" }), "INVALID_SCENARIO");
    expectError(simulate(minimalSystem(), { mocks: { lookup: "ok" } }), "INVALID_SCENARIO");
    expectError(simulate(minimalSystem(), JSON.parse('{"input":{"__proto__":{"n":1}}}')), "INVALID_SCENARIO");
  });
});

describe("comparison semantics", () => {
  const strings = { s: { type: "string", label: "S", default: "10" } };

  it("does not coerce types in eq/neq", () => {
    const error = expectError(
      simulate(decisionSystem({ left: { ref: "input.s" }, op: "eq", right: { value: 10 } }, strings), {}),
      "TYPE_MISMATCH",
    );
    expect(error.nodeId).toBe("check");
    expect(error.message).toContain('Cannot compare string "10" with number 10');
  });

  it("allows eq/neq against null", () => {
    const def = decisionSystem({ left: { ref: "state.counter" }, op: "neq", right: { value: null } });
    const result = simulate(def, {});
    expect(result.status === "completed" && result.outcome.result).toBe("yes");
  });

  it("requires numbers for ordering operators", () => {
    for (const op of ["gt", "gte", "lt", "lte"]) {
      expectError(
        simulate(decisionSystem({ left: { ref: "input.s" }, op, right: { value: "5" } }, strings), {}),
        "TYPE_MISMATCH",
      );
    }
  });

  it("evaluates each operator correctly", () => {
    const cases: Array<[string, unknown, unknown, boolean]> = [
      ["eq", 5, 5, true],
      ["eq", 5, 6, false],
      ["neq", 5, 6, true],
      ["gt", 6, 5, true],
      ["gt", 5, 5, false],
      ["gte", 5, 5, true],
      ["lt", 4, 5, true],
      ["lte", 6, 5, false],
    ];
    for (const [op, n, right, expected] of cases) {
      const def = decisionSystem({ left: { ref: "input.n" }, op, right: { value: right } });
      const result = simulate(def, { input: { n } });
      expect(result.status === "completed" && result.outcome.result, `${n} ${op} ${right}`).toBe(expected ? "yes" : "no");
    }
  });

  it("evaluates in with strict membership", () => {
    const def = decisionSystem({ left: { ref: "input.s" }, op: "in", right: { value: [10, "20"] } }, strings);
    expect(simulate(def, {}).status === "completed" && (simulate(def, {}) as any).outcome.result).toBe("no");
    expect((simulate(def, { input: { s: "20" } }) as any).outcome.result).toBe("yes");
  });
});

describe("references at runtime", () => {
  it("reports references to operations not yet called", () => {
    const def = minimalSystem();
    def.nodes[1].condition.left = { ref: "responses.lookup.value" };
    const error = expectError(simulate(def, {}), "INVALID_REFERENCE");
    expect(error.message).toContain('operation "lookup" has not been called');
    expect(error.nodeId).toBe("check");
  });

  function systemReading(ref: string) {
    const def = minimalSystem();
    def.nodes[0].next = "call";
    def.nodes.push({ id: "call", type: "service", label: "Call", target: "svc", operation: "lookup", next: "check" });
    def.nodes[1].condition.left = { ref };
    return def;
  }

  it("rejects references to response fields the contract does not declare, before running", () => {
    for (const ref of ["responses.lookup.missing", "responses.lookup.toString", "responses.lookup.hasOwnProperty", "responses.lookup.value.toFixed"]) {
      const error = expectError(simulate(systemReading(ref), {}), "INVALID_DEFINITION");
      expect(error.issues?.[0]?.path, ref).toBe("nodes[1] (check).condition.left");
    }
  });

  /** lookup answers "ok" with a required score and an optional note, or "down" with neither. */
  function variantSystem(ref: string) {
    const def = systemReading(ref);
    def.operations[0].response = {
      status: { ok: { fields: { score: { type: "integer" }, note: { type: "string", optional: true } } }, down: {} },
    };
    def.operations[0].default = { status: "ok", score: 1 };
    def.nodes[1].condition = { left: { ref }, op: "eq", right: { value: "x" } };
    if (ref.endsWith("score")) def.nodes[1].condition.right = { value: 1 };
    return def;
  }

  it("explains a field read while the response has another status", () => {
    const error = expectError(simulate(variantSystem("responses.lookup.score"), { mocks: { lookup: { status: "down" } } }), "INVALID_REFERENCE");
    expect(error.message).toContain('"score" is only part of a "lookup" response with status "ok", and the latest response has status "down"');
    expect(error.nodeId).toBe("check");
  });

  it("explains an absent optional field", () => {
    const error = expectError(simulate(variantSystem("responses.lookup.note"), {}), "INVALID_REFERENCE");
    expect(error.message).toContain('the optional field "note" is absent');
  });

  it("rejects contracts whose fields are not primitives", () => {
    const def = systemReading("responses.lookup.value");
    def.operations[0].response = { fields: { value: { type: "object" } } };
    expectError(simulate(def, {}), "INVALID_DEFINITION");
  });
});

describe("computed values", () => {
  /** A stateUpdate "calc" that writes `value` to state.counter; extra keys go to an outcome set. */
  function computedSystem(value: unknown, extraState: Record<string, unknown> = {}) {
    const def = minimalSystem();
    def.initialState = { ...def.initialState, ...extraState };
    def.nodes[0].next = "calc";
    def.nodes.push({ id: "calc", type: "stateUpdate", label: "Calc", set: { counter: value }, next: "check" });
    return def;
  }
  const add = (a: unknown, b: unknown) => ({ add: [a, b] });
  const subtract = (a: unknown, b: unknown) => ({ subtract: [a, b] });

  it("computes add and subtract on safe integers", () => {
    expect(simulate(computedSystem(add({ value: 2 }, { value: 3 })), {}).finalState).toEqual({ counter: 5 });
    expect(simulate(computedSystem(subtract({ value: 2 }, { value: 3 })), {}).finalState).toEqual({ counter: -1 });
  });

  it("nests computations and records the whole tree in the trace", () => {
    // counter = (counter + 10) − 4, with counter 0.
    const def = computedSystem(subtract(add({ ref: "state.counter" }, { value: 10 }), { value: 4 }));
    const result = simulate(def, {});
    expect(result.finalState).toEqual({ counter: 6 });
    expect(result.trace.find((e) => e.nodeId === "calc")).toMatchObject({
      nodeType: "stateUpdate",
      values: {
        counter: {
          fn: "subtract",
          value: 6,
          args: [{ fn: "add", value: 10, args: [{ ref: "state.counter", value: 0 }, { value: 10 }] }, { value: 4 }],
        },
      },
      stateChanges: [{ key: "counter", before: 0, after: 6 }],
    });
  });

  it("can be used in conditions", () => {
    const def = minimalSystem();
    def.nodes[1].condition = { left: add({ ref: "input.n" }, { value: 1 }), op: "eq", right: { value: 2 } };
    const result = simulate(def, {});
    expect(result.status === "completed" && result.outcome.result).toBe("yes");
  });

  it("rejects unsafe arithmetic results without changing state", () => {
    const result = simulate(computedSystem(add({ ref: "state.counter" }, { ref: "state.big" }), { big: Number.MAX_SAFE_INTEGER - 0 }), {});
    // counter 0 + MAX is safe; MAX + 1 is not.
    expect(result.status).toBe("completed");
    const unsafe = simulate(computedSystem(add({ ref: "state.big" }, { value: 1 }), { big: Number.MAX_SAFE_INTEGER }), {});
    expectError(unsafe, "UNSAFE_ARITHMETIC");
    expect(unsafe.finalState).toEqual({ counter: 0, big: Number.MAX_SAFE_INTEGER });
  });

  it("rejects non-integer operands at run time when only the run can tell", () => {
    expectError(simulate(computedSystem(add({ ref: "state.x" }, { value: 1 }), { x: 1.5 }), {}), "TYPE_MISMATCH");
    expectError(simulate(computedSystem(add({ ref: "state.x" }, { value: 1 }), { x: "1" }), {}), "TYPE_MISMATCH");
  });

  it("rejects non-integer literals, wrong arity and deep nesting at validation", () => {
    expectError(simulate(computedSystem(add({ value: 1.5 }, { value: 1 })), {}), "INVALID_DEFINITION");
    expectError(simulate(computedSystem({ add: [{ value: 1 }] }), {}), "INVALID_DEFINITION");
    const deep = add(add(add(add({ value: 1 }, { value: 1 }), { value: 1 }), { value: 1 }), { value: 1 });
    expectError(simulate(computedSystem(deep), {}), "INVALID_DEFINITION");
  });

  it("writes an outcome's set as the run ends", () => {
    const def = minimalSystem();
    const yes = def.nodes.find((n: any) => n.id === "yes");
    yes.set = { counter: add({ ref: "state.counter" }, { ref: "input.n" }) };
    const result = simulate(def, {});
    expect(result.finalState).toEqual({ counter: 1 });
    expect(result.trace.at(-1)).toMatchObject({ nodeType: "outcome", values: { counter: { fn: "add", value: 1 } }, stateChanges: [{ key: "counter", before: 0, after: 1 }] });
    expect(result.stateChanges.at(-1)).toMatchObject({ nodeId: "yes", key: "counter", after: 1 });
  });
});

describe("outcome extensibility", () => {
  it("supports arbitrary outcome results such as pending_review without engine changes", () => {
    const def = loadReferenceSystem();
    // Route compliance failures to manual review instead of rejection.
    const passed = def.nodes.find((n: any) => n.id === "check-compliance-passed");
    passed.onFalse = "mark-pending-review";
    def.nodes.push(
      {
        id: "mark-pending-review",
        type: "stateUpdate",
        label: "Mark pending review",
        set: { status: { value: "pending_review" } },
        next: "pending-review",
      },
      { id: "pending-review", type: "outcome", label: "Pending review", result: "pending_review", reason: { value: "manual_check" } },
      // reject-compliance-failed is now unreachable; that is a warning, not an error.
    );

    const result = simulate(def, { mocks: { screenTransaction: { status: "failed" } } });
    expect(result.status).toBe("completed");
    if (result.status !== "completed") return;
    expect(result.outcome).toMatchObject({ result: "pending_review", reason: "manual_check" });
    expect(result.finalState).toMatchObject({ status: "pending_review", reservedAmount: 0 });
    expect(result.warnings.map((w) => w.nodeId)).toEqual(["reject-compliance-failed"]);
  });
});

describe("checkExpectations", () => {
  it("reports each unmet expectation", () => {
    const result = simulate(loadReferenceSystem(), { mocks: { screenTransaction: { status: "timeout" } } });
    expect(
      checkExpectations(result, {
        outcome: { result: "accepted" },
        state: { reservedAmount: 2500 },
        visited: ["reserve-funds"],
        notVisited: ["screen-compliance"],
      }),
    ).toEqual([
      'expected outcome "accepted", got outcome "rejected"',
      "expected state.reservedAmount = 2500, got 0",
      'expected node "reserve-funds" to be visited',
      'expected node "screen-compliance" not to be visited',
    ]);
  });

  it("checks operation call counts and the exact call order", () => {
    const result = simulate(loadReferenceSystem(), {});
    const called = result.trace.flatMap((e) => (e.nodeType === "service" ? [e.operation.id] : []));
    expect(checkExpectations(result, { outcome: { result: "accepted" }, calls: { reserveFunds: 1 }, callOrder: called })).toEqual([]);
    expect(
      checkExpectations(result, { outcome: { result: "accepted" }, calls: { reserveFunds: 0, getBalance: 2 }, callOrder: ["reserveFunds"] }),
    ).toEqual([
      'expected 0 calls to "reserveFunds", got 1',
      'expected 2 calls to "getBalance", got 1',
      `expected calls in order [reserveFunds], got [${called.join(", ")}]`,
    ]);
  });
});

describe("execution trace content", () => {
  // Moved here from the system scenario tests: the trace is a framework contract,
  // so it is pinned against the frozen fixture rather than an editable system.
  const definition = loadReferenceSystem();
  const success = simulate(definition, { input: { amount: 2500, currency: "GBP", accountId: "acc-001" } });
  if (success.status !== "completed") throw new Error("reference fixture happy path did not complete");
  const byId = (id: string) => success.trace.find((e) => e.nodeId === id)!;

  it("records a consistent, ordered execution path", () => {
    success.trace.forEach((entry, i) => {
      expect(entry.step).toBe(i + 1);
      const next = success.trace[i + 1];
      if (next) expect(entry.transition?.to).toBe(next.nodeId);
    });
    const last = success.trace.at(-1);
    expect(last?.nodeType).toBe("outcome");
    expect(last?.transition).toBeNull();
    expect(success.steps).toBe(success.trace.length);
  });

  it("records labels and owning components", () => {
    expect(byId("check-funds")).toMatchObject({
      label: "Sufficient funds?",
      component: { id: "transaction-service", label: "Transaction Service" },
    });
  });

  it("records service target, operation and mocked response", () => {
    expect(byId("get-balance")).toMatchObject({
      nodeType: "service",
      target: { id: "ledger", label: "Ledger" },
      operation: { id: "getBalance", label: "Get available balance" },
      response: { availableBalance: 10000 },
      responseSource: "default",
      transition: { via: "next", to: "record-balance" },
    });
  });

  it("records resolved decision operands, result and selected transition", () => {
    expect(byId("check-funds")).toMatchObject({
      nodeType: "decision",
      form: "binary",
      condition: { evaluated: true, left: { ref: "state.availableBalance", value: 10000 }, op: "gte", right: { ref: "input.amount", value: 2500 }, result: true },
      result: true,
      transition: { via: "onTrue", to: "screen-compliance" },
    });
    expect(byId("check-currency")).toMatchObject({
      condition: { left: { ref: "input.currency", value: "GBP" }, op: "in", right: { value: ["GBP", "EUR", "USD"] }, result: true },
      result: true,
    });
  });

  it("records computed values and state changes", () => {
    expect(byId("calculate-remaining-balance")).toMatchObject({
      nodeType: "stateUpdate",
      values: {
        availableBalance: {
          fn: "subtract",
          args: [
            { ref: "state.availableBalance", value: 10000 },
            { ref: "input.amount", value: 2500 },
          ],
          value: 7500,
        },
      },
      stateChanges: [{ key: "availableBalance", before: 10000, after: 7500 }],
    });
    expect(success.stateChanges.map((c) => `${c.nodeId}:${c.key}`)).toEqual([
      "record-balance:availableBalance",
      "calculate-remaining-balance:availableBalance",
      "mark-accepted:reservedAmount",
      "mark-accepted:status",
    ]);
  });

  it("marks scenario-provided mock responses", () => {
    const result = simulate(definition, { mocks: { reserveFunds: { status: "failed" } } });
    expect(result.trace.find((e) => e.nodeId === "reserve-funds")).toMatchObject({
      responseSource: "scenario",
      response: { status: "failed" },
    });
  });
});

describe("hasType operator", () => {
  /** start → set state.probe to a literal → check: state.probe hasType <type> → yes / no */
  function stateTypeSystem(value: unknown, type: string) {
    const def = minimalSystem();
    def.initialState.probe = null;
    def.nodes[0].next = "set-probe";
    def.nodes.push({ id: "set-probe", type: "stateUpdate", label: "Set probe", set: { probe: { value } }, next: "check" });
    def.nodes[1].condition = { left: { ref: "state.probe" }, op: "hasType", right: { value: type } };
    return def;
  }
  /** start → call lookup, whose contract has an optional "value" → check: responses.lookup.value hasType <type> */
  function optionalFieldSystem(type: string) {
    const def = minimalSystem();
    def.operations[0].response = { fields: { value: { type: "integer", optional: true } } };
    def.nodes[0].next = "call";
    def.nodes.push({ id: "call", type: "service", label: "Call", target: "svc", operation: "lookup", next: "check" });
    def.nodes[1].condition = { left: { ref: "responses.lookup.value" }, op: "hasType", right: { value: type } };
    return def;
  }
  const outcomeOf = (result: SimulationResult) => (result.status === "completed" ? result.outcome.result : result.status === "error" ? `error:${result.error.code}` : "suspended");

  it("matches each primitive type exactly, without coercion", () => {
    const values: Array<[unknown, string]> = [
      [42, "number"],
      [79.99, "number"],
      ["85", "string"],
      [true, "boolean"],
      [null, "null"],
    ];
    for (const [value, actual] of values) {
      for (const type of ["number", "string", "boolean", "null", "missing"]) {
        expect(outcomeOf(simulate(stateTypeSystem(value, type), {})), `${JSON.stringify(value)} hasType ${type}`).toBe(type === actual ? "yes" : "no");
      }
    }
  });

  it("reports an absent optional response field as missing instead of failing", () => {
    expect(outcomeOf(simulate(optionalFieldSystem("missing"), { mocks: { lookup: {} } }))).toBe("yes");
    expect(outcomeOf(simulate(optionalFieldSystem("number"), { mocks: { lookup: {} } }))).toBe("no");
    expect(outcomeOf(simulate(optionalFieldSystem("missing"), { mocks: { lookup: { value: 3 } } }))).toBe("no");
  });

  it("records the actual type in the trace", () => {
    const present = simulate(optionalFieldSystem("number"), { mocks: { lookup: { value: 7 } } });
    expect(present.trace.find((e) => e.nodeId === "check")).toMatchObject({
      nodeType: "decision",
      condition: { left: { ref: "responses.lookup.value", value: 7, type: "number" }, op: "hasType", right: { value: "number" }, result: true },
      result: true,
      transition: { via: "onTrue", to: "yes" },
    });
    const missing = simulate(optionalFieldSystem("number"), { mocks: { lookup: {} } });
    expect(missing.trace.find((e) => e.nodeId === "check")).toMatchObject({
      condition: { left: { ref: "responses.lookup.value", value: null, type: "missing" }, result: false },
      result: false,
    });
  });

  it("still fails when the operation has not been called (a definition mistake, not data)", () => {
    const def = minimalSystem();
    def.nodes[1].condition = { left: { ref: "responses.lookup.value" }, op: "hasType", right: { value: "missing" } };
    const error = expectError(simulate(def, {}), "INVALID_REFERENCE");
    expect(error.message).toContain('operation "lookup" has not been called');
  });

  it("works on input and state references", () => {
    const def = minimalSystem();
    def.nodes[1].condition = { left: { ref: "state.counter" }, op: "hasType", right: { value: "number" } };
    expect(outcomeOf(simulate(def, {}))).toBe("yes");
    def.nodes[1].condition = { left: { ref: "input.n" }, op: "hasType", right: { value: "string" } };
    expect(outcomeOf(simulate(def, {}))).toBe("no");
  });

  it("adds a type only to hasType operands", () => {
    const result = simulate(minimalSystem(), {});
    const check = result.trace.find((e) => e.nodeId === "check");
    expect(check?.nodeType === "decision" && check.form === "binary" && "left" in check.condition && "type" in check.condition.left).toBe(false);
  });

  it("is never routed through compare()", () => {
    expect(() => compare("hasType", 1, "number")).toThrow(/typed operand/);
  });
});
