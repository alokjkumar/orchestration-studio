/**
 * Data-driven tests: every scenario in systems/transaction-processing/scenarios.json,
 * plus business invariants that must hold for every scenario.
 */
import { describe, expect, it } from "vitest";
import { validateScenarioFile, validateSystem } from "../engine/schema";
import { simulate } from "../engine/simulator";
import { assertExpectations, loadExampleScenarios, loadExampleSystem } from "./helpers";

const definition = loadExampleSystem();
const validation = validateSystem(definition);
if (!validation.ok) throw new Error(`Example system invalid: ${JSON.stringify(validation.errors, null, 2)}`);
const scenarioFile = validateScenarioFile(validation.system, loadExampleScenarios());
if (!scenarioFile.ok) throw new Error(`Example scenarios invalid: ${JSON.stringify(scenarioFile.errors, null, 2)}`);
const scenarios = scenarioFile.scenarios;

describe("transaction-processing definition", () => {
  it("is valid with no warnings", () => {
    expect(validation.ok).toBe(true);
    expect(validation.warnings).toEqual([]);
  });

  it("covers every required scenario", () => {
    const names = scenarios.map((s) => s.name);
    for (const required of [
      "successful-transaction",
      "invalid-amount",
      "unsupported-currency",
      "insufficient-funds",
      "compliance-rejection",
      "compliance-timeout",
      "ledger-failure",
    ]) {
      expect(names).toContain(required);
    }
  });
});

describe.each(scenarios.map((s) => [s.name, s] as const))("scenario: %s", (_name, scenario) => {
  const result = simulate(definition, scenario);

  it("meets its declared expectations", () => {
    assertExpectations(result, scenario.expect);
  });

  it("records a consistent, ordered execution path", () => {
    result.trace.forEach((entry, i) => {
      expect(entry.step).toBe(i + 1);
      const next = result.trace[i + 1];
      if (next) expect(entry.transition?.to).toBe(next.nodeId);
    });
    const last = result.trace.at(-1);
    if (result.status === "completed") {
      expect(last?.nodeType).toBe("outcome");
      expect(last?.transition).toBeNull();
      expect(result.steps).toBe(result.trace.length);
    }
  });

  it("keeps the terminal status consistent with the business outcome", () => {
    if (result.status !== "completed") return;
    expect(result.finalState?.status).toBe(result.outcome.result);
  });

  it("only reserves funds when the transaction is accepted", () => {
    const reservations = result.stateChanges.filter((c) => c.key === "reservedAmount");
    if (result.status === "completed" && result.outcome.result === "accepted") {
      const ledger = result.trace.find((e) => e.nodeId === "reserve-funds");
      const compliance = result.trace.find((e) => e.nodeId === "screen-compliance");
      expect(ledger && ledger.nodeType === "service" && ledger.response.status).toBe("reserved");
      expect(compliance && compliance.nodeType === "service" && compliance.response.status).toBe("passed");
      expect(reservations).toHaveLength(1);
      expect(reservations[0]!.step).toBeGreaterThan(ledger!.step);
    } else {
      expect(reservations).toEqual([]);
      if (result.finalState) expect(result.finalState.reservedAmount).toBe(0);
    }
  });
});

describe("execution trace content", () => {
  const success = simulate(definition, scenarios.find((s) => s.name === "successful-transaction")!);
  if (success.status !== "completed") throw new Error("successful-transaction did not complete");
  const byId = (id: string) => success.trace.find((e) => e.nodeId === id)!;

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
      left: { ref: "state.availableBalance", value: 10000 },
      op: "gte",
      right: { ref: "input.amount", value: 2500 },
      result: true,
      transition: { via: "onTrue", to: "screen-compliance" },
    });
    expect(byId("check-currency")).toMatchObject({
      left: { ref: "input.currency", value: "GBP" },
      op: "in",
      right: { value: ["GBP", "EUR", "USD"] },
      result: true,
    });
  });

  it("records actions and state changes", () => {
    expect(byId("calculate-remaining-balance")).toMatchObject({
      nodeType: "action",
      action: "subtract",
      args: [{ value: 10000 }, { value: 2500 }],
      result: 7500,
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
    const result = simulate(definition, scenarios.find((s) => s.name === "ledger-failure")!);
    expect(result.trace.find((e) => e.nodeId === "reserve-funds")).toMatchObject({
      responseSource: "scenario",
      response: { status: "failed" },
    });
  });
});
