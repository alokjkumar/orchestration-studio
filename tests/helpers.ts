/**
 * Helpers for FRAMEWORK tests (engine, validation).
 *
 * This module must never read from systems/. Framework tests use only the frozen
 * fixtures in tests/fixtures/ or small inline systems, so business changes to
 * systems/ cannot break them. Helpers for system scenario tests live in
 * system-helpers.ts. tests/boundaries.test.ts enforces this split.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { expect } from "vitest";
import { checkExpectations } from "../engine/simulator";
import type { ScenarioExpectation, SimulationResult } from "../engine/types";

export const FIXTURES_DIR = join(import.meta.dirname, "fixtures");

export function loadJson(path: string): unknown {
  return JSON.parse(readFileSync(path, "utf8"));
}

/**
 * A fresh, mutable copy of the frozen reference fixture: a realistic multi-step
 * flow that uses every node type. Tests may mutate the returned copy freely.
 */
export function loadReferenceSystem(): any {
  return loadJson(join(FIXTURES_DIR, "reference-flow.json"));
}

/**
 * A fresh copy of the frozen service-interactions fixture: request payloads, a lookup
 * retried on the same node, and a submit retried through a second node that calls the
 * same operation (max 2 lookup and 3 submit attempts).
 */
export function loadServiceInteractionsSystem(): any {
  return loadJson(join(FIXTURES_DIR, "service-interactions.json"));
}

/**
 * A fresh copy of the frozen async-flow fixture: a submission that suspends for an
 * approval event (which can ask for a resubmission, so the same event is awaited
 * again, at most 3 rounds) and then for a second signal.
 */
export function loadAsyncFlowSystem(): any {
  return loadJson(join(FIXTURES_DIR, "async-flow.json"));
}

/**
 * A fresh copy of the frozen modelling-constructs fixture: an order flow that uses
 * service contracts, every decision form, a declarative retry, computed values and an
 * outcome set.
 */
export function loadModellingConstructsSystem(): any {
  return loadJson(join(FIXTURES_DIR, "modelling-constructs.json"));
}

/** A small valid system for engine tests that need only a trigger, a decision and two outcomes. */
export function minimalSystem(): any {
  return {
    id: "minimal",
    name: "Minimal",
    components: [{ id: "svc", label: "Service" }],
    operations: [{ id: "lookup", component: "svc", label: "Lookup", response: { fields: { value: { type: "integer" } } }, default: { value: 1 } }],
    input: { n: { type: "integer", label: "N", default: 1 } },
    initialState: { counter: 0 },
    nodes: [
      { id: "start", type: "trigger", label: "Start", next: "check" },
      {
        id: "check",
        type: "decision",
        label: "N positive?",
        condition: { left: { ref: "input.n" }, op: "gt", right: { value: 0 } },
        onTrue: "yes",
        onFalse: "no",
      },
      { id: "yes", type: "outcome", label: "Yes", result: "yes" },
      { id: "no", type: "outcome", label: "No", result: "no" },
    ],
  };
}

/** Assert a simulation result meets a scenario's declared expectations. */
export function assertExpectations(result: SimulationResult, expectation: ScenarioExpectation): void {
  expect(checkExpectations(result, expectation)).toEqual([]);
}
