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
      "sms-delivered",
      "email-delivered",
      "sms-failed-email-fallback",
      "sms-failed-no-email-opt-in",
      "sms-and-email-failed",
      "sms-not-permitted-email-fallback",
      "no-permitted-channel",
      "email-not-permitted",
      "preferences-unavailable",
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
    ["sms-malformed-response-email-fallback", { sendSms: { messageId: "sms-0001" } }, "mocks.sendSms.status", 'required field "status" is missing'],
    ["preferences-malformed", { getPreferences: { status: "found", smsOptIn: "yes", emailOptIn: true } }, "mocks.getPreferences.smsOptIn", 'expected boolean, got "yes"'],
  ] as const)("rejects %s", (_name, mocks, path, message) => {
    expect(issuesFor(mocks)).toContainEqual({ path, message: expect.stringContaining(message) });
  });
});

describe.each(scenarios.map((s) => [s.name, s] as const))(`${SYSTEM} invariants: %s`, (_name, scenario) => {
  const result = simulate(definition, scenario);
  const calls = (operation: string) =>
    result.trace.filter((e) => e.nodeType === "service" && e.operation.id === operation);
  const preferences = calls("getPreferences")[0];
  const prefs = preferences?.nodeType === "service" ? preferences.response : undefined;

  it("records the terminal result only as the outcome: the state holds delivery data only (BR-10)", () => {
    expect(Object.keys(definition.initialState as object).sort()).toEqual(["deliveryChannel", "fallbackReason", "fallbackUsed"]);
  });

  it("rejects without sending when preferences are not found (BR-2, BR-6)", () => {
    if (prefs === undefined || prefs.status === "found" || result.status !== "completed") return;
    expect(result.outcome).toMatchObject({
      result: "rejected",
      reason: prefs.status === "not_found" ? "recipient_not_found" : "preferences_unavailable",
    });
  });

  it("only sends through channels the recipient opted into (BR-2)", () => {
    if (calls("sendSms").length > 0) expect(prefs?.smsOptIn).toBe(true);
    if (calls("sendEmail").length > 0) expect(prefs?.emailOptIn).toBe(true);
  });

  it("never uses SMS unless it was requested (BR-5)", () => {
    if (result.input?.preferredChannel !== "sms") expect(calls("sendSms")).toEqual([]);
  });

  it("attempts each channel at most once (BR-8)", () => {
    expect(calls("sendSms").length).toBeLessThanOrEqual(1);
    expect(calls("sendEmail").length).toBeLessThanOrEqual(1);
  });

  it("sends nothing on rejection, and attempts delivery before failing (BR-6, BR-7)", () => {
    if (result.status !== "completed") return;
    const attempts = calls("sendSms").length + calls("sendEmail").length;
    if (result.outcome.result === "rejected") expect(attempts).toBe(0);
    if (result.outcome.result === "failed") expect(attempts).toBeGreaterThan(0);
  });

  it("records the delivery channel only when that channel delivered (BR-9)", () => {
    if (result.status !== "completed") return;
    const channel = result.finalState?.deliveryChannel;
    if (result.outcome.result !== "delivered") {
      expect(channel).toBeNull();
      return;
    }
    const operation = channel === "sms" ? "sendSms" : "sendEmail";
    const delivery = calls(operation).at(-1);
    expect(delivery?.nodeType === "service" && delivery.response.status).toBe("delivered");
  });

  it("marks a fallback exactly when SMS was requested and email was sent (BR-4)", () => {
    if (result.status !== "completed") return;
    const fellBack = result.input?.preferredChannel === "sms" && calls("sendEmail").length > 0;
    expect(result.finalState?.fallbackUsed).toBe(fellBack);
    expect(result.finalState?.fallbackReason === null).toBe(!fellBack);
  });
});
