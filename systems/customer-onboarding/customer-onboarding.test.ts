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
  it("covers every required workshop scenario", () => {
    const names = scenarios.map((s) => s.name);
    for (const required of [
      "successful-onboarding",
      "existing-customer",
      "invalid-registration-missing-name",
      "invalid-registration-missing-email",
      "invalid-registration-missing-source-product",
      "directory-unavailable",
      "account-creation-failed",
    ]) {
      expect(names).toContain(required);
    }
  });

  it("has no unreachable nodes", () => {
    expect(validation.ok && validation.warnings).toEqual([]);
  });
});

describe.each(scenarios.map((s) => [s.name, s] as const))(`${SYSTEM} invariants: %s`, (_name, scenario) => {
  const result = simulate(definition, scenario);
  const calls = (operation: string) => result.trace.filter((e) => e.nodeType === "service" && e.operation.id === operation);
  const lookup = calls("findCustomer")[0];
  const directoryStatus = lookup?.nodeType === "service" ? lookup.response.status : undefined;
  const creation = calls("createAccount")[0];
  const creationResponse = creation?.nodeType === "service" ? creation.response : undefined;

  it("keeps the terminal status consistent with the outcome (BR-7)", () => {
    if (result.status !== "completed") return;
    expect(result.finalState?.status).toBe(result.outcome.result);
  });

  it("calls no service for an incomplete registration (BR-1)", () => {
    if (result.status !== "completed" || result.outcome.result !== "rejected") return;
    expect(result.trace.filter((e) => e.nodeType === "service")).toEqual([]);
  });

  it("creates an account only after the directory confirms not_found (BR-2, BR-3)", () => {
    if (calls("createAccount").length > 0) expect(directoryStatus).toBe("not_found");
    if (directoryStatus === "not_found") expect(calls("createAccount")).toHaveLength(1);
  });

  it("directs existing customers to sign in without creating an account (BR-2)", () => {
    if (directoryStatus !== "found") return;
    expect(result.status === "completed" && result.outcome.result).toBe("sign_in_required");
    expect(calls("createAccount")).toEqual([]);
  });

  it("onboards only on 'created' with an account ID, and records exactly that ID (BR-4, BR-7)", () => {
    if (result.status !== "completed") return;
    const onboarded = result.outcome.result === "onboarded";
    const trustworthy = creationResponse?.status === "created" && typeof creationResponse.accountId === "string";
    expect(onboarded).toBe(trustworthy);
    expect(result.finalState?.accountId).toBe(onboarded ? creationResponse!.accountId : null);
    expect(result.finalState?.reason === null).toBe(onboarded);
  });

  it("calls each service at most once (BR-6)", () => {
    expect(calls("findCustomer").length).toBeLessThanOrEqual(1);
    expect(calls("createAccount").length).toBeLessThanOrEqual(1);
  });

  it("represents service failures as business outcomes, never as simulation errors (BR-5)", () => {
    // The only engine error in this system is malformed input, refused before any step.
    if (result.status === "error") {
      expect(result.error.code).toBe("INVALID_INPUT");
      expect(result.trace).toEqual([]);
    }
  });
});
