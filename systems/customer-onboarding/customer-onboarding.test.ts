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
const { name: SYSTEM, definition, warnings, scenarios } = loadSystemDir(import.meta.dirname);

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
    expect(warnings).toEqual([]);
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
    ["directory-response-missing-status", { findCustomer: {} }, "mocks.findCustomer.status", 'required field "status" is missing'],
    ["directory-response-unrecognised-status", { findCustomer: { status: "FOUND" } }, "mocks.findCustomer.status", '"FOUND" is not a declared status'],
    ["account-created-without-id", { createAccount: { status: "created" } }, "mocks.createAccount.accountId", 'required field "accountId" is missing'],
    ["account-response-unrecognised-status", { createAccount: { status: "pending", accountId: "acct-0002" } }, "mocks.createAccount.status", '"pending" is not a declared status'],
  ] as const)("rejects %s", (_name, mocks, path, message) => {
    expect(issuesFor(mocks)).toContainEqual({ path, message: expect.stringContaining(message) });
  });
});

describe.each(scenarios.map((s) => [s.name, s] as const))(`${SYSTEM} invariants: %s`, (_name, scenario) => {
  const result = simulate(definition, scenario);
  const calls = (operation: string) => result.trace.filter((e) => e.nodeType === "service" && e.operation.id === operation);
  const lookup = calls("findCustomer")[0];
  const directoryStatus = lookup?.nodeType === "service" ? lookup.response.status : undefined;
  const creation = calls("createAccount")[0];
  const creationResponse = creation?.nodeType === "service" ? creation.response : undefined;

  it("records the terminal result only as the outcome: the state holds the account ID only (BR-7)", () => {
    expect(Object.keys(definition.initialState as object)).toEqual(["accountId"]);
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

  it("onboards only on 'created', and records exactly the returned account ID (BR-4, BR-7)", () => {
    if (result.status !== "completed") return;
    const onboarded = result.outcome.result === "onboarded";
    expect(onboarded).toBe(creationResponse?.status === "created");
    expect(result.finalState?.accountId).toBe(onboarded ? creationResponse!.accountId : null);
    expect(result.outcome.reason === null).toBe(onboarded);
  });

  it("records why onboarding failed, by cause (BR-5)", () => {
    if (result.status !== "completed" || result.outcome.result !== "failed") return;
    const cause =
      directoryStatus === "unavailable" || directoryStatus === "timeout"
        ? "directory_unavailable"
        : creationResponse?.status === "failed"
          ? "account_creation_failed"
          : "account_service_unavailable";
    expect(result.outcome.reason).toBe(cause);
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
