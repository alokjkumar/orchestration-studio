/**
 * FRAMEWORK TESTS. Declarative retry on a service node: attempts per visit, the run-wide
 * invocation counter, exhaustion, step limits, waits and checkpoint consistency.
 * Inline systems only (never systems/).
 */
import { describe, expect, it } from "vitest";
import { validateSystem } from "../engine/schema";
import { resume, simulate } from "../engine/simulator";
import type { SimulationResult, TraceEntry } from "../engine/types";

type Service = Extract<TraceEntry, { nodeType: "service" }>;

/**
 * verify → route (match on status). "verified" ends; "rejected" fails; after a
 * retried "timeout"/"unavailable" the run ends "unavailable". With `loop`, a rejected
 * verification goes round once more through a business step ("ask again") that re-enters
 * the retried node, bounded by state.rounds.
 */
function system(options: { maxAttempts?: number; on?: string[]; loop?: boolean; wait?: boolean } = {}): any {
  const { maxAttempts = 3, on = ["timeout", "unavailable"], loop = false, wait = false } = options;
  return {
    id: "retry",
    name: "Retry",
    components: [{ id: "verifier", label: "Verifier" }],
    operations: [
      {
        id: "verifyEmail",
        component: "verifier",
        label: "Verify email",
        request: { email: { type: "string" } },
        response: { status: { verified: {}, rejected: {}, timeout: {}, unavailable: {} } },
        default: { status: "verified" },
      },
    ],
    events: wait ? [{ id: "ready", label: "Ready", payload: { ok: { type: "boolean", label: "OK" } } }] : [],
    input: { email: { type: "string", label: "Email", default: "a@example.com" } },
    initialState: { rounds: 0 },
    nodes: [
      { id: "start", type: "trigger", label: "Start", next: wait ? "await-ready" : "verify" },
      ...(wait ? [{ id: "await-ready", type: "wait", label: "Await ready", event: "ready", next: "verify" }] : []),
      {
        id: "verify",
        type: "service",
        label: "Verify email",
        target: "verifier",
        operation: "verifyEmail",
        request: { email: { ref: "input.email" } },
        retry: { on, maxAttempts },
        next: "route",
      },
      {
        id: "route",
        type: "decision",
        label: "Verified?",
        match: { ref: "responses.verifyEmail.status" },
        cases: [
          { is: "verified", to: "verified" },
          { is: "rejected", to: loop ? "rounds-left" : "rejected" },
          { is: ["timeout", "unavailable"], to: "unavailable" },
        ],
      },
      ...(loop
        ? [
            { id: "rounds-left", type: "decision", label: "Ask again?", condition: { left: { ref: "state.rounds" }, op: "lt", right: { value: 1 } }, onTrue: "ask-again", onFalse: "rejected" },
            { id: "ask-again", type: "stateUpdate", label: "Ask again", set: { rounds: { value: 1 } }, next: wait ? "await-ready" : "verify" },
          ]
        : []),
      { id: "verified", type: "outcome", label: "Verified", result: "verified" },
      { id: "rejected", type: "outcome", label: "Rejected", result: "rejected" },
      { id: "unavailable", type: "outcome", label: "Unavailable", result: "unavailable" },
    ],
  };
}

const calls = (r: SimulationResult) => r.trace.filter((e): e is Service => e.nodeType === "service");
const attempts = (r: SimulationResult) => calls(r).map((c) => [c.invocation, c.retry?.attempt, c.response.status, c.retry?.exhausted, c.transition?.via]);
const outcomeOf = (r: SimulationResult) => (r.status === "completed" ? r.outcome.result : r.status === "error" ? `error:${r.error.code}` : "suspended");
const seq = (...statuses: string[]) => ({ verifyEmail: statuses.map((status) => ({ status })) });

describe("retry", () => {
  it("does not retry a status that is not listed", () => {
    const r = simulate(system(), { mocks: seq("rejected") });
    expect(outcomeOf(r)).toBe("rejected");
    expect(attempts(r)).toEqual([[1, 1, "rejected", false, "next"]]);
  });

  it("retries a listed status until another status arrives", () => {
    const r = simulate(system(), { mocks: seq("timeout", "unavailable", "verified") });
    expect(outcomeOf(r)).toBe("verified");
    expect(attempts(r)).toEqual([
      [1, 1, "timeout", false, "retry"],
      [2, 2, "unavailable", false, "retry"],
      [3, 3, "verified", false, "next"],
    ]);
    // Each attempt is a call: it resolves the request again and costs a step.
    expect(calls(r).every((c) => c.request?.email?.value === "a@example.com")).toBe(true);
    expect(r.steps).toBe(1 + 3 + 1 + 1);
  });

  it("continues to next with the last response when the attempts run out, marking it exhausted", () => {
    // A sequence longer than the limit proves the bound: the 4th entry is never used.
    const r = simulate(system(), { mocks: seq("timeout", "timeout", "timeout", "verified") });
    expect(outcomeOf(r)).toBe("unavailable");
    expect(attempts(r)).toEqual([
      [1, 1, "timeout", false, "retry"],
      [2, 2, "timeout", false, "retry"],
      [3, 3, "timeout", true, "next"],
    ]);
    expect(calls(r).at(-1)!.retry).toEqual({ attempt: 3, maxAttempts: 3, exhausted: true });
  });

  it("repeats a fixed mock on every attempt", () => {
    const r = simulate(system({ maxAttempts: 2 }), { mocks: { verifyEmail: { status: "unavailable" } } });
    expect(attempts(r)).toEqual([
      [1, 1, "unavailable", false, "retry"],
      [2, 2, "unavailable", true, "next"],
    ]);
  });

  it("stops with MOCK_SEQUENCE_EXHAUSTED when the scenario runs out before the retries do", () => {
    const r = simulate(system(), { mocks: seq("timeout") });
    expect(outcomeOf(r)).toBe("error:MOCK_SEQUENCE_EXHAUSTED");
  });

  it("counts every attempt against maxSteps", () => {
    const r = simulate(system(), { mocks: seq("timeout", "timeout", "timeout") }, { maxSteps: 3 });
    expect(r.status === "error" && r.error).toMatchObject({ code: "STEP_LIMIT_EXCEEDED" });
    expect(calls(r)).toHaveLength(2);
  });

  describe("visit scope", () => {
    it("restarts the attempts when the node is re-entered by a business transition, while invocations continue", () => {
      // Visit 1: rejected (no retry) → ask again → visit 2: timeout, timeout, verified.
      const r = simulate(system({ loop: true }), { mocks: seq("rejected", "timeout", "timeout", "verified") });
      expect(outcomeOf(r)).toBe("verified");
      expect(attempts(r)).toEqual([
        [1, 1, "rejected", false, "next"],
        [2, 1, "timeout", false, "retry"],
        [3, 2, "timeout", false, "retry"],
        [4, 3, "verified", false, "next"],
      ]);
    });

    it("gives each visit the full allowance", () => {
      // Visit 1 uses one attempt; visit 2 could not have 3 attempts if the count carried over.
      const r = simulate(system({ loop: true, maxAttempts: 2 }), { mocks: seq("rejected", "timeout", "verified") });
      expect(attempts(r).map((a) => a[1])).toEqual([1, 1, 2]);
      expect(outcomeOf(r)).toBe("verified");
    });

    it("never carries attempts across a wait: the visit after a resumption starts at 1", () => {
      const def = system({ loop: true, wait: true });
      const events = [
        { event: "ready", payload: { ok: true } },
        { event: "ready", payload: { ok: true } },
      ];
      const r = simulate(def, { mocks: seq("timeout", "rejected", "unavailable", "verified"), events });
      expect(outcomeOf(r)).toBe("verified");
      expect(attempts(r)).toEqual([
        [1, 1, "timeout", false, "retry"],
        [2, 2, "rejected", false, "next"],
        [3, 1, "unavailable", false, "retry"],
        [4, 2, "verified", false, "next"],
      ]);
    });
  });

  describe("validation", () => {
    const errors = (def: unknown) => {
      const v = validateSystem(def);
      return v.ok ? [] : v.errors.map((e) => `${e.path}: ${e.message}`);
    };

    it("accepts only declared statuses, each once", () => {
      expect(errors(system({ on: ["timeout", "TIMEOUT", "timeout"] }))).toEqual([
        'nodes[1] (verify).retry.on[1]: "TIMEOUT" is not a declared status of "verifyEmail"; expected one of: verified, rejected, timeout, unavailable',
        'nodes[1] (verify).retry.on[2]: "timeout" is listed twice',
      ]);
    });

    it("bounds maxAttempts between 2 and 10", () => {
      expect(errors(system({ maxAttempts: 1 })).join()).toContain("must be at least 2");
      expect(errors(system({ maxAttempts: 11 })).join()).toContain("must be at most 10");
      expect(errors(system({ on: [] })).join()).toContain("must list at least one status");
    });

    it("needs an operation with statuses", () => {
      const def = system();
      def.operations[0].response = { fields: { score: { type: "integer" } } };
      def.operations[0].default = { score: 1 };
      def.nodes[2] = { id: "route", type: "decision", label: "Done", condition: { left: { ref: "responses.verifyEmail.score" }, op: "gt", right: { value: 0 } }, onTrue: "verified", onFalse: "rejected" };
      expect(errors(def)).toContain(
        'nodes[1] (verify).retry: operation "verifyEmail" declares no response statuses, so there is nothing to retry on; declare statuses in its response contract',
      );
    });

    it("warns when every status is retried", () => {
      const v = validateSystem(system({ on: ["verified", "rejected", "timeout", "unavailable"] }));
      expect(v.ok && v.warnings.map((w) => w.code)).toEqual(["RETRIES_EVERY_STATUS"]);
    });
  });

  describe("checkpoints", () => {
    // Wait → verify (timeout, retry; rejected) → ask again → suspended at the wait again,
    // with a retried visit in the checkpoint's trace.
    const def = system({ loop: true, wait: true });
    const ready = { event: "ready", payload: { ok: true } };
    const first = simulate(def, { mocks: seq("timeout", "rejected", "verified") });
    const resumed = first.status === "suspended" ? resume(def, first.checkpoint, ready) : null;
    const suspended = resumed?.accepted && resumed.result.status === "suspended" ? resumed.result : null;

    it("suspends after a retried visit, and resumes into a fresh visit", () => {
      expect(suspended, "expected the run to suspend at the second wait").not.toBeNull();
      expect(attempts(suspended!)).toEqual([
        [1, 1, "timeout", false, "retry"],
        [2, 2, "rejected", false, "next"],
      ]);
      const done = resume(def, suspended!.checkpoint, ready);
      if (!done.accepted) throw new Error(done.rejection.message);
      expect(outcomeOf(done.result)).toBe("verified");
      expect(attempts(done.result).at(-1)).toEqual([3, 1, "verified", false, "next"]);
    });

    const tamper = (change: (cp: any) => void) => {
      const cp = structuredClone(suspended!.checkpoint) as any;
      change(cp);
      const r = resume(def, cp, ready);
      return r.accepted ? null : r.rejection;
    };
    const firstCall = (cp: any) => cp.trace.find((e: any) => e.nodeType === "service" && e.retry.attempt === 1);
    const secondCall = (cp: any) => cp.trace.find((e: any) => e.nodeType === "service" && e.retry.attempt === 2);

    it.each<[string, (cp: any) => void, string]>([
      ["a retry that skips an attempt number", (cp) => (secondCall(cp).retry.attempt = 3), "retry.attempt"],
      ["a first attempt numbered as a retry", (cp) => (firstCall(cp).retry.attempt = 2), "retry.attempt"],
      ["a changed attempt limit", (cp) => (firstCall(cp).retry.maxAttempts = 5), "retry.maxAttempts"],
      ["an exhausted flag on a retried attempt", (cp) => (firstCall(cp).retry.exhausted = true), "retry.exhausted"],
      [
        "a retry after a non-retryable status",
        (cp) => {
          secondCall(cp).transition = { via: "retry", to: "verify" };
        },
        "transition",
      ],
      ["a retryable status that did not retry", (cp) => (firstCall(cp).transition = { via: "next", to: "route" }), "transition"],
      ["a missing attempt record", (cp) => delete firstCall(cp).retry, "retry"],
    ])("rejects %s", (_name, change, field) => {
      const error = tamper(change);
      expect(error?.code).toBe("INVALID_CHECKPOINT");
      expect(error?.issues?.some((i) => i.path.endsWith(field)), JSON.stringify(error?.issues)).toBe(true);
    });

    it("rejects a recorded response that breaks the operation's contract", () => {
      const error = tamper((cp) => {
        firstCall(cp).response = { status: "degraded" };
      });
      expect(error?.code).toBe("INVALID_CHECKPOINT");
      expect(error?.issues?.some((i) => /trace\[\d+\]\.response\.status/.test(i.path) && i.message.includes('"degraded"')), JSON.stringify(error?.issues)).toBe(true);
    });

    it("rejects a retry transition on a node without a retry policy", () => {
      const error = tamper((cp) => {
        const trigger = cp.trace[0];
        trigger.transition = { via: "retry", to: "start" };
      });
      expect(error?.code).toBe("INVALID_CHECKPOINT");
    });
  });
});
