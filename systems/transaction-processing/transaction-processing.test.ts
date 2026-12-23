/**
 * SYSTEM SCENARIO TESTS: business invariants of this system, checked across every
 * scenario in its scenarios.json. These encode the business rules in its
 * requirements.md, so they are expected to change when those rules do.
 *
 * This file lives in the system's own directory and finds the system by that
 * directory's name, so the directory can be renamed or copied as a unit.
 */
import { describe, expect, it } from "vitest";
import { basename } from "node:path";
import { validateScenarioFile, validateSystem } from "../../engine/schema";
import { simulate } from "../../engine/simulator";
import { loadScenarios, loadSystem } from "../../tests/system-helpers";

const SYSTEM = basename(import.meta.dirname);
const definition = loadSystem(SYSTEM);
const validation = validateSystem(definition);
if (!validation.ok) throw new Error(`${SYSTEM} invalid: ${JSON.stringify(validation.errors, null, 2)}`);
const scenarioFile = validateScenarioFile(validation.system, loadScenarios(SYSTEM));
if (!scenarioFile.ok) throw new Error(`${SYSTEM} scenarios invalid: ${JSON.stringify(scenarioFile.errors, null, 2)}`);
const scenarios = scenarioFile.scenarios;

describe(`${SYSTEM} coverage`, () => {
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

describe.each(scenarios.map((s) => [s.name, s] as const))(`${SYSTEM} invariants: %s`, (_name, scenario) => {
  const result = simulate(definition, scenario);

  it("keeps the terminal status consistent with the business outcome (BR-7)", () => {
    if (result.status !== "completed") return;
    expect(result.finalState?.status).toBe(result.outcome.result);
  });

  it("only reserves funds when the transaction is accepted (BR-5, BR-8)", () => {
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
