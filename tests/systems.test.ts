/**
 * SYSTEM SCENARIO TESTS (generic). Data-driven over every editable system in
 * systems/: each definition must be valid and warning-free, and every scenario in
 * its scenarios.json must meet its declared expectations.
 *
 * Nothing here is specific to one system, so adding or changing a system needs
 * no change to this file. Business invariants for a particular system live in
 * tests/systems/<name>.test.ts.
 */
import { describe, expect, it } from "vitest";
import { validateScenarioFile, validateSystem } from "../engine/schema";
import { simulate } from "../engine/simulator";
import { assertExpectations } from "./helpers";
import { listSystems, loadScenarios, loadSystem } from "./system-helpers";

const systems = listSystems();

it("finds at least one system under systems/", () => {
  expect(systems.length).toBeGreaterThan(0);
});

describe.each(systems)("system: %s", (name) => {
  const definition = loadSystem(name);
  const validation = validateSystem(definition);

  it("is valid with no warnings", () => {
    expect(validation.ok ? [] : validation.errors).toEqual([]);
    expect(validation.warnings).toEqual([]);
  });

  it("has a scenarios.json with at least one scenario", () => {
    const raw = loadScenarios(name) as { scenarios?: unknown[] } | undefined;
    expect(raw?.scenarios?.length ?? 0).toBeGreaterThan(0);
  });

  if (!validation.ok) return;
  const scenarioFile = validateScenarioFile(validation.system, loadScenarios(name) ?? { scenarios: [] });

  it("has valid scenarios", () => {
    expect(scenarioFile.ok ? [] : scenarioFile.errors).toEqual([]);
  });

  if (!scenarioFile.ok) return;

  describe.each(scenarioFile.scenarios.map((s) => [s.name, s] as const))("scenario: %s", (_scenarioName, scenario) => {
    const result = simulate(definition, scenario);

    it("meets its declared expectations", () => {
      assertExpectations(result, scenario.expect);
    });

    it("records a consistent, ordered execution path", () => {
      result.trace.forEach((entry, i) => {
        expect(entry.step).toBe(i + 1);
        const next = result.trace[i + 1];
        if (!next) return;
        // A suspension (a wait node's visit) is followed by its resumption at the same node.
        if (entry.nodeType === "wait") expect([next.nodeType, next.nodeId]).toEqual(["resume", entry.nodeId]);
        else expect(entry.transition?.to).toBe(next.nodeId);
      });
      const last = result.trace.at(-1);
      if (result.status === "suspended") {
        expect(last?.nodeType).toBe("wait");
        expect(last?.nodeId).toBe(result.waiting.nodeId);
      }
      if (result.status === "completed") {
        expect(last?.nodeType).toBe("outcome");
        expect(last?.transition).toBeNull();
        expect(result.steps).toBe(result.trace.length);
      }
    });
  });
});
