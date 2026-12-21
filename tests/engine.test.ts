/**
 * Engine behaviour independent of the example system: step limits, isolation,
 * input handling, comparison semantics, arithmetic safety and extensibility.
 */
import { describe, expect, it } from "vitest";
import { checkExpectations, simulate } from "../engine/simulator";
import type { SimulationResult } from "../engine/types";
import { loadExampleSystem, minimalSystem } from "./helpers";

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
        type: "action",
        label: "Increment",
        action: "add",
        args: [{ ref: "state.counter" }, { value: 1 }],
        assignTo: "counter",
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
    const definition = loadExampleSystem();
    const first = simulate(definition, { input: { amount: 2500 } });
    const second = simulate(definition, { input: { amount: 4000 } });
    const third = simulate(definition, { input: { amount: 2500 } });

    expect(first.finalState).toMatchObject({ availableBalance: 7500, reservedAmount: 2500 });
    expect(second.finalState).toMatchObject({ availableBalance: 6000, reservedAmount: 4000 });
    expect(third).toEqual(first);
  });

  it("does not mutate the definition or scenario", () => {
    const definition = loadExampleSystem();
    const scenario = { input: { amount: 2500 }, mocks: { getBalance: { availableBalance: 5000 } } };
    const definitionBefore = structuredClone(definition);
    const scenarioBefore = structuredClone(scenario);

    simulate(definition, scenario);

    expect(definition).toEqual(definitionBefore);
    expect(scenario).toEqual(scenarioBefore);
  });

  it("returns results that cannot affect later executions", () => {
    const definition = loadExampleSystem();
    const first = simulate(definition, {});
    first.finalState!.availableBalance = 999;
    const getBalance = first.trace.find((e) => e.nodeType === "service");
    if (getBalance?.nodeType === "service") getBalance.response.availableBalance = 1;

    const second = simulate(definition, {});
    expect(second.finalState).toMatchObject({ availableBalance: 7500 });
  });

  it("isolates scenario mocks to their own run", () => {
    const definition = loadExampleSystem();
    const failed = simulate(definition, { mocks: { screenTransaction: { status: "failed" } } });
    const passed = simulate(definition, {});
    expect(failed.status === "completed" && failed.outcome.reason).toBe("compliance_failed");
    expect(passed.status === "completed" && passed.outcome.result).toBe("accepted");
  });
});

describe("input resolution", () => {
  it("applies declared defaults and reports the resolved input", () => {
    const result = simulate(loadExampleSystem(), { input: { amount: 100 } });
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
      expectError(simulate(loadExampleSystem(), { input: { amount } }), "INVALID_INPUT");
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

  it("reports missing response fields", () => {
    const error = expectError(simulate(systemReading("responses.lookup.missing"), {}), "INVALID_REFERENCE");
    expect(error.message).toContain('"missing" does not exist');
  });

  it("does not traverse inherited properties", () => {
    for (const ref of ["responses.lookup.toString", "responses.lookup.hasOwnProperty", "responses.lookup.value.toFixed"]) {
      expectError(simulate(systemReading(ref), {}), "INVALID_REFERENCE");
    }
  });

  it("rejects non-primitive reference values", () => {
    const def = systemReading("responses.lookup.nested");
    def.operations[0].response = { nested: { a: 1 } };
    expectError(simulate(def, {}), "TYPE_MISMATCH");
  });
});

describe("arithmetic", () => {
  function arithmeticSystem(action: string, a: unknown, b: unknown) {
    const def = minimalSystem();
    def.nodes[0].next = "calc";
    def.nodes.push({
      id: "calc",
      type: "action",
      label: "Calc",
      action,
      args: [{ value: a }, { value: b }],
      assignTo: "counter",
      next: "check",
    });
    return def;
  }

  it("computes add and subtract on safe integers", () => {
    expect(simulate(arithmeticSystem("add", 2, 3), {}).finalState).toEqual({ counter: 5 });
    expect(simulate(arithmeticSystem("subtract", 2, 3), {}).finalState).toEqual({ counter: -1 });
  });

  it("rejects unsafe arithmetic results without changing state", () => {
    const result = simulate(arithmeticSystem("add", Number.MAX_SAFE_INTEGER, 1), {});
    expectError(result, "UNSAFE_ARITHMETIC");
    expect(result.finalState).toEqual({ counter: 0 });
  });

  it("rejects non-integer operands", () => {
    expectError(simulate(arithmeticSystem("add", 1.5, 1), {}), "TYPE_MISMATCH");
    expectError(simulate(arithmeticSystem("add", "1", 1), {}), "TYPE_MISMATCH");
  });
});

describe("outcome extensibility", () => {
  it("supports arbitrary outcome results such as pending_review without engine changes", () => {
    const def = loadExampleSystem();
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
    const result = simulate(loadExampleSystem(), { mocks: { screenTransaction: { status: "timeout" } } });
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
});
