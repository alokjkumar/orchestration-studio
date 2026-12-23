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
      "high-fraud-risk",
      "fraud-risk-at-threshold",
      "fraud-risk-below-threshold",
      "fraud-risk-fractional-below-threshold",
      "fraud-risk-fractional-at-or-above-threshold",
      "fraud-score-negative",
      "fraud-score-above-maximum",
      "fraud-score-null",
      "fraud-service-unavailable",
      "account-closed",
      "account-in-closure",
      "account-seized",
      "account-status-unrecognised",
      "account-status-missing",
      "account-service-unavailable",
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

  it("checks the account status after the currency and before the balance; only OPEN continues (BR-17 to BR-20)", () => {
    const at = (id: string) => result.trace.findIndex((e) => e.nodeId === id);
    const account = result.trace.find((e) => e.nodeId === "get-account-status");
    if (at("get-balance") !== -1) {
      expect(at("get-account-status")).toBeGreaterThan(at("check-currency"));
      expect(at("get-account-status")).toBeLessThan(at("get-balance"));
      expect(account?.nodeType === "service" && account.response.status).toBe("OPEN");
    }
    if (account?.nodeType !== "service") return;
    // Whatever the account service returns, the run ends in a business outcome, never a simulation error.
    expect(result.status).toBe("completed");
    if (result.status !== "completed") return;

    const status = account.response.status;
    if (status === "OPEN") {
      expect(at("get-balance")).not.toBe(-1);
      return;
    }
    const reason = typeof status === "string" && ["CLOSED", "IN_CLOSURE", "SEIZED"].includes(status) ? "account_invalid_status" : "account_status_unknown";
    expect(result.outcome).toMatchObject({ result: "rejected", reason });
    expect(result.finalState).toMatchObject({ status: "rejected", reservedAmount: 0, rejectionReason: reason, reviewReason: null });
    expect(at("get-balance")).toBe(-1);
  });

  it("scores fraud risk after the funds check and before compliance, and holds high risk for review (BR-9, BR-10, BR-11)", () => {
    const at = (id: string) => result.trace.findIndex((e) => e.nodeId === id);
    const fraud = result.trace.find((e) => e.nodeId === "score-fraud-risk");
    const compliance = at("screen-compliance");
    if (compliance !== -1) {
      // Compliance only ever runs after a lower-risk fraud score.
      expect(at("score-fraud-risk")).toBeGreaterThan(at("check-funds"));
      expect(at("score-fraud-risk")).toBeLessThan(compliance);
      expect(fraud?.nodeType === "service" && fraud.response.riskScore).toBeLessThan(80);
    }
    // A *valid* (0–100) score of 80 or more is high risk. Out-of-range scores are invalid responses (BR-13, BR-14).
    const score = fraud?.nodeType === "service" ? fraud.response.riskScore : undefined;
    if (fraud?.nodeType === "service" && fraud.response.status === "ok" && typeof score === "number" && score >= 80 && score <= 100) {
      expect(result.status === "completed" && result.outcome).toMatchObject({ result: "pending_review", reason: "high_fraud_risk" });
      expect(compliance).toBe(-1);
    }
  });

  it("classifies every fraud response into exactly one route, with no funds reserved on review (BR-10 to BR-16)", () => {
    const fraud = result.trace.find((e) => e.nodeId === "score-fraud-risk");
    if (fraud?.nodeType !== "service") return;
    // A fraud service failure is always a business outcome, never a simulation error.
    expect(result.status).toBe("completed");
    if (result.status !== "completed") return;

    const { status, riskScore } = fraud.response;
    const validScore = status === "ok" && typeof riskScore === "number" && riskScore >= 0 && riskScore <= 100;
    let expectedReview: string | null = null;
    if (status === "unavailable" || status === "timeout") expectedReview = "fraud_service_unavailable";
    else if (!validScore) expectedReview = "invalid_fraud_response";
    else if ((riskScore as number) >= 80) expectedReview = "high_fraud_risk";

    if (expectedReview) {
      expect(result.outcome).toMatchObject({ result: "pending_review", reason: expectedReview });
      expect(result.finalState).toMatchObject({ status: "pending_review", reservedAmount: 0, reviewReason: expectedReview });
      expect(result.trace.some((e) => e.nodeId === "screen-compliance")).toBe(false);
    } else {
      expect(result.trace.some((e) => e.nodeId === "screen-compliance")).toBe(true);
      expect(result.finalState?.reviewReason === null || result.outcome.reason === "compliance_timeout").toBe(true);
    }
  });
});
