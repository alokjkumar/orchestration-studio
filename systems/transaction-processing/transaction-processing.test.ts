/**
 * SYSTEM SCENARIO TESTS: business invariants of this system, checked across every
 * scenario in its scenarios.json. These encode the business rules in its
 * requirements.md, so they are expected to change when those rules do.
 *
 * This file lives in the system's own directory and loads the system from that
 * directory through the package's public API, so the directory can be renamed, or
 * copied into any workspace, as a unit.
 */
import { describe, expect, it } from "vitest";
import { simulate } from "orchestration-studio";
import { loadSystemDir } from "orchestration-studio/testing";

// Throws, naming every problem, if system.json or scenarios.json is invalid.
const { name: SYSTEM, definition, scenarios } = loadSystemDir(import.meta.dirname);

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
      "fraud-service-unavailable",
      "account-closed",
      "account-in-closure",
      "account-seized",
      "account-service-unavailable",
    ]) {
      expect(names).toContain(required);
    }
  });
});

describe(`${SYSTEM} service contracts`, () => {
  // These responses break a service's declared contract. They are scenario configuration
  // errors (INVALID_SCENARIO), never business outcomes: a workflow can rely on the contract.
  // Each case was a scenario before contracts existed; see requirements.md, "Service contracts".
  const issuesFor = (mocks: Record<string, unknown>) => {
    const result = simulate(definition, { mocks });
    return result.status === "error" && result.error.code === "INVALID_SCENARIO" ? result.error.issues : undefined;
  };

  it.each([
    ["account-status-unrecognised", { getAccountStatus: { status: "FROZEN" } }, "mocks.getAccountStatus.status", '"FROZEN" is not a declared status'],
    ["account-status-lowercase", { getAccountStatus: { status: "open" } }, "mocks.getAccountStatus.status", '"open" is not a declared status'],
    ["account-status-missing", { getAccountStatus: {} }, "mocks.getAccountStatus.status", 'required field "status" is missing'],
    ["account-status-null", { getAccountStatus: { status: null } }, "mocks.getAccountStatus.status", "null is not a declared status"],
    ["account-status-not-text", { getAccountStatus: { status: 1 } }, "mocks.getAccountStatus.status", "1 is not a declared status"],
    ["fraud-score-negative", { scoreTransaction: { status: "ok", riskScore: -0.01 } }, "mocks.scoreTransaction.riskScore", "-0.01 is below the minimum 0"],
    ["fraud-score-above-maximum", { scoreTransaction: { status: "ok", riskScore: 100.01 } }, "mocks.scoreTransaction.riskScore", "100.01 is above the maximum 100"],
    ["fraud-score-null", { scoreTransaction: { status: "ok", riskScore: null } }, "mocks.scoreTransaction.riskScore", "expected number, got null"],
    ["fraud-response-unknown-status", { scoreTransaction: { status: "degraded", riskScore: 10 } }, "mocks.scoreTransaction.status", '"degraded" is not a declared status'],
    ["fraud-score-field-missing", { scoreTransaction: { status: "ok" } }, "mocks.scoreTransaction.riskScore", 'required field "riskScore" is missing'],
    ["fraud-score-not-a-number", { scoreTransaction: { status: "ok", riskScore: "85" } }, "mocks.scoreTransaction.riskScore", 'expected number, got "85"'],
    ["fraud-score-boolean", { scoreTransaction: { status: "ok", riskScore: true } }, "mocks.scoreTransaction.riskScore", "expected number, got true"],
    ["fraud-score-object", { scoreTransaction: { status: "ok", riskScore: { value: 95 } }}, "mocks.scoreTransaction.riskScore", 'expected number, got {"value":95}'],
    ["fraud-status-missing", { scoreTransaction: { riskScore: 95 } }, "mocks.scoreTransaction.status", 'required field "status" is missing'],
    ["fraud-response-empty", { scoreTransaction: {} }, "mocks.scoreTransaction.status", 'required field "status" is missing'],
    ["fraud-status-not-text", { scoreTransaction: { status: 503, riskScore: 10 } }, "mocks.scoreTransaction.status", "503 is not a declared status"],
  ] as const)("rejects %s", (_name, mocks, path, message) => {
    expect(issuesFor(mocks)).toContainEqual({ path, message: expect.stringContaining(message) });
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
