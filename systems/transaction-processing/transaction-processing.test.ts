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
  const at = (id: string) => result.trace.findIndex((e) => e.nodeId === id);
  const response = (id: string) => {
    const entry = result.trace.find((e) => e.nodeId === id);
    return entry?.nodeType === "service" ? entry.response : undefined;
  };

  it("records the terminal result only as the outcome: the state holds business data only (BR-7)", () => {
    expect(Object.keys(definition.initialState as object).sort()).toEqual(["availableBalance", "reservedAmount"]);
  });

  it("only reserves funds when the transaction is accepted (BR-5, BR-8, BR-12)", () => {
    const reservations = result.stateChanges.filter((c) => c.key === "reservedAmount");
    if (result.status === "completed" && result.outcome.result === "accepted") {
      expect(response("reserve-funds")?.status).toBe("reserved");
      expect(response("screen-compliance")?.status).toBe("passed");
      expect(reservations).toHaveLength(1);
      expect(reservations[0]!.step).toBeGreaterThan(at("reserve-funds") + 1);
      // BR-6: the balance is reduced by the amount.
      const balance = response("get-balance")?.availableBalance as number;
      expect(result.finalState).toMatchObject({ reservedAmount: scenario.input?.amount ?? 2500, availableBalance: balance - ((scenario.input?.amount as number) ?? 2500) });
    } else {
      expect(reservations).toEqual([]);
      if (result.finalState) expect(result.finalState.reservedAmount).toBe(0);
    }
  });

  it("checks the account status after validating the request and before the balance; only OPEN continues (BR-17 to BR-20)", () => {
    const account = response("get-account-status");
    if (at("get-balance") !== -1) {
      expect(at("get-account-status")).toBeGreaterThan(at("validate-request"));
      expect(at("get-account-status")).toBeLessThan(at("get-balance"));
      expect(account?.status).toBe("OPEN");
    }
    if (!account) return;
    // Whatever the account service returns, the run ends in a business outcome, never a simulation error.
    expect(result.status).toBe("completed");
    if (result.status !== "completed" || account.status === "OPEN") return;
    const reason = ["CLOSED", "IN_CLOSURE", "SEIZED"].includes(account.status as string) ? "account_invalid_status" : "account_status_unknown";
    expect(result.outcome).toMatchObject({ result: "rejected", reason });
    expect(at("get-balance")).toBe(-1);
  });

  it("scores fraud risk after the funds check and before compliance, and holds high risk for review (BR-9 to BR-11, BR-13)", () => {
    const fraud = response("score-fraud-risk");
    if (at("screen-compliance") !== -1) {
      // Compliance only ever runs after a lower-risk fraud score.
      expect(at("score-fraud-risk")).toBeGreaterThan(at("check-funds"));
      expect(at("score-fraud-risk")).toBeLessThan(at("screen-compliance"));
      expect(fraud?.riskScore).toBeLessThan(80);
    }
    if (fraud?.status === "ok" && (fraud.riskScore as number) >= 80) {
      expect(result.status === "completed" && result.outcome).toMatchObject({ result: "pending_review", reason: "high_fraud_risk" });
      expect(at("screen-compliance")).toBe(-1);
    }
  });

  it("routes every fraud response to exactly one business outcome, never an error (BR-10, BR-15, BR-16)", () => {
    const fraud = response("score-fraud-risk");
    if (!fraud) return;
    expect(result.status).toBe("completed");
    if (result.status !== "completed") return;
    const expectedReview =
      fraud.status === "unavailable" || fraud.status === "timeout" ? "fraud_service_unavailable" : (fraud.riskScore as number) >= 80 ? "high_fraud_risk" : null;
    if (expectedReview) {
      expect(result.outcome).toMatchObject({ result: "pending_review", reason: expectedReview });
      expect(result.finalState?.reservedAmount).toBe(0);
      expect(at("screen-compliance")).toBe(-1);
    } else {
      expect(at("screen-compliance")).not.toBe(-1);
    }
  });
});
