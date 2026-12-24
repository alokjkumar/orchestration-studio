/**
 * OPTIONAL custom test: business invariants checked across every scenario in this
 * system's scenarios.json. Declarative scenarios are the main way to test a system;
 * use a file like this only for rules that span scenarios.
 *
 * Custom tests are code in your workspace: `orchestration-studio test` runs them with
 * vitest, with your user's permissions. Opening the workspace in the browser never
 * runs them.
 */
import { describe, expect, it } from "vitest";
import { simulate } from "orchestration-studio";
import { loadSystemDir } from "orchestration-studio/testing";

const { name: SYSTEM, definition, warnings, scenarios } = loadSystemDir(import.meta.dirname);

describe(`${SYSTEM}`, () => {
  it("is warning-free", () => {
    expect(warnings).toEqual([]);
  });
});

describe.each(scenarios.map((s) => [s.name, s] as const))(`${SYSTEM} invariants: %s`, (_name, scenario) => {
  const result = simulate(definition, scenario);

  it("records an approved amount only when the claim is approved", () => {
    if (result.status !== "completed") return;
    const approved = result.outcome.result === "approved";
    expect(result.finalState?.approvedAmount).toBe(approved ? scenario.input?.amount : 0);
  });
});
