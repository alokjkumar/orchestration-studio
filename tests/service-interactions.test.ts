/**
 * FRAMEWORK TESTS: service request payloads and sequential mock responses.
 *
 * Uses the frozen tests/fixtures/service-interactions.json and small inline systems only.
 * The fixture's retry policies are ordinary orchestration logic (a state counter, a
 * decision and a loop): the engine itself never retries.
 */
import { describe, expect, it } from "vitest";
import { validateScenarioFile, validateSystem } from "../engine/schema";
import { simulate } from "../engine/simulator";
import type { JsonObject, SimulationResult, TraceEntry } from "../engine/types";
import { loadReferenceSystem, loadServiceInteractionsSystem, minimalSystem } from "./helpers";

type ServiceEntry = Extract<TraceEntry, { nodeType: "service" }>;

const definition = loadServiceInteractionsSystem();

function serviceCalls(result: SimulationResult, operation?: string): ServiceEntry[] {
  return result.trace.filter((e): e is ServiceEntry => e.nodeType === "service" && (!operation || e.operation.id === operation));
}

/** Calls per node id, e.g. { "submit-request": 1, "resubmit-request": 2 }. */
function callsPerNode(result: SimulationResult, operation: string): Record<string, number> {
  const out: Record<string, number> = {};
  for (const e of serviceCalls(result, operation)) out[e.nodeId] = (out[e.nodeId] ?? 0) + 1;
  return out;
}

function outcomeOf(result: SimulationResult) {
  return result.status === "completed" ? { result: result.outcome.result, reason: result.outcome.reason } : result.status === "error" ? { error: result.error.code } : { suspended: result.waiting.nodeId };
}

function deepFreeze<T>(value: T): T {
  if (value && typeof value === "object") {
    for (const child of Object.values(value)) deepFreeze(child);
    Object.freeze(value);
  }
  return value;
}

describe("service-interactions fixture", () => {
  it("is a valid definition with no unreachable nodes", () => {
    const validation = validateSystem(definition);
    expect(validation.ok).toBe(true);
    expect(validation.warnings).toEqual([]);
  });
});

// ---------------------------------------------------------------------------
// Request payloads
// ---------------------------------------------------------------------------

describe("service request payloads", () => {
  it("resolves the request from input, state, a prior response and literals at call time", () => {
    const result = simulate(definition, {
      input: { subjectId: "subject-042" },
      mocks: { lookup: { status: "found", token: "tok-42" }, submit: [{ status: "timeout" }, { status: "accepted", receiptId: "r-2" }] },
    });
    const [first, second] = serviceCalls(result, "submit");
    expect(first!.request).toEqual({
      subjectId: { ref: "input.subjectId", value: "subject-042" },
      token: { ref: "responses.lookup.token", value: "tok-42" },
      attempt: { ref: "state.submitAttempts", value: 1 },
      mode: { value: "standard" },
    });
    // Resolved again at the second call: state has moved on, and this node sends "retry".
    expect(second!.request).toMatchObject({ attempt: { value: 2 }, mode: { value: "retry" } });
    expect(serviceCalls(result, "lookup")[0]!.request).toEqual({
      subjectId: { ref: "input.subjectId", value: "subject-042" },
      attempt: { ref: "state.lookupAttempts", value: 1 },
    });
  });

  it("records no request for a service node that declares none, leaving its trace unchanged", () => {
    const result = simulate(loadReferenceSystem(), {});
    const call = serviceCalls(result)[0]!;
    expect(call).not.toHaveProperty("request");
    expect(call).not.toHaveProperty("sequenceLength");
    expect(Object.keys(call).sort()).toEqual(
      ["component", "invocation", "label", "nodeId", "nodeType", "operation", "response", "responseSource", "stateChanges", "step", "target", "transition"].sort(),
    );
  });

  it("can reference the same operation's previous response on a repeat call", () => {
    const system = selfReferencingSystem();
    const result = simulate(system, { mocks: { ping: [{ token: "t1" }, { token: "t2" }] } });
    const [, second] = serviceCalls(result, "ping");
    expect(second!.request).toEqual({ previous: { ref: "responses.ping.token", value: "t1" } });
  });
});

describe("invalid request references", () => {
  const issuesFor = (mutate: (system: any) => void) => {
    const system = loadServiceInteractionsSystem();
    mutate(system);
    const validation = validateSystem(system);
    return validation.ok ? [] : validation.errors;
  };
  const submitIndex = definition.nodes.findIndex((n: any) => n.id === "submit-request");
  const at = `nodes[${submitIndex}] (submit-request).request`;
  const submitNode = (s: any) => s.nodes[submitIndex];

  it("rejects an undeclared input with its exact path", () => {
    expect(issuesFor((s) => (submitNode(s).request.subjectId = { ref: "input.subjectID" }))).toEqual([
      { path: `${at}.subjectId`, message: 'input field "subjectID" is not declared' },
    ]);
  });

  it("rejects an undeclared state key", () => {
    expect(issuesFor((s) => (submitNode(s).request.attempt = { ref: "state.tries" }))).toEqual([
      { path: `${at}.attempt`, message: 'state key "tries" is not declared in initialState' },
    ]);
  });

  it("rejects an undeclared operation and a response reference without a field", () => {
    expect(issuesFor((s) => (submitNode(s).request.token = { ref: "responses.fetch.token" }))).toEqual([
      { path: `${at}.token`, message: 'operation "fetch" is not declared' },
    ]);
    expect(issuesFor((s) => (submitNode(s).request.token = { ref: "responses.lookup" }))[0]?.path).toBe(`${at}.token`);
  });

  it("rejects malformed request schemas", () => {
    expect(issuesFor((s) => (submitNode(s).request = {}))[0]).toMatchObject({ path: `nodes[${submitIndex}].request`, message: "must declare at least one field" });
    expect(issuesFor((s) => (submitNode(s).request.nested = { value: { a: 1 } }))[0]?.path).toBe(`nodes[${submitIndex}].request.nested.value`);
    expect(issuesFor((s) => (submitNode(s).request["bad key"] = { value: 1 }))[0]?.path).toContain(`nodes[${submitIndex}].request`);
    expect(issuesFor((s) => (submitNode(s).request.subjectId = { ref: "input.__proto__" }))[0]?.message).toMatch(/reserved/);
  });

  it("stops with INVALID_REFERENCE when a referenced response field is absent at call time", () => {
    const result = simulate(definition, { mocks: { lookup: { status: "found" } } }); // no token
    expect(result.status).toBe("error");
    if (result.status !== "error") return;
    expect(result.error).toMatchObject({ code: "INVALID_REFERENCE", nodeId: "submit-request" });
    expect(result.error.message).toContain("responses.lookup.token");
    expect(serviceCalls(result, "submit")).toEqual([]); // the call was never made
  });

  it("stops with INVALID_REFERENCE when the request uses an operation not yet called", () => {
    // first-ping now references ping's previous response, but ping has not been called yet.
    const system = selfReferencingSystem();
    system.nodes[1].request = { previous: { ref: "responses.ping.token" } };
    const result = simulate(system, {});
    expect(result.status === "error" && result.error).toMatchObject({ code: "INVALID_REFERENCE", nodeId: "first-ping" });
    expect(serviceCalls(result)).toEqual([]);
  });

  it("stops with CONTRACT_VIOLATION when a value only known at run time breaks the request contract", () => {
    // attempt comes from state, which is untyped, so only the call can check it (min 0).
    const system = loadServiceInteractionsSystem();
    system.initialState.lookupAttempts = -5;
    const result = simulate(system, {});
    expect(result.status === "error" && result.error).toMatchObject({ code: "CONTRACT_VIOLATION", nodeId: "lookup-subject" });
    expect(result.status === "error" && result.error.message).toContain('Request field "attempt" of "lookup" (state.lookupAttempts = -4)');
    expect(serviceCalls(result)).toEqual([]); // no call was made and no mock consumed
  });

  it("does not consume a sequence entry when request resolution fails", () => {
    // first-ping (no request) consumes entry 1. second-ping's request references a field
    // entry 1 lacks. If resolution ran after consumption, the 1-entry sequence would be
    // exhausted first; instead the run stops on the reference, with no second call recorded.
    const result = simulate(selfReferencingSystem(), { mocks: { ping: [{}] } });
    expect(result.status === "error" && result.error).toMatchObject({ code: "INVALID_REFERENCE", nodeId: "second-ping" });
    expect(serviceCalls(result).map((e) => [e.nodeId, e.invocation])).toEqual([["first-ping", 1]]);
  });
});

// ---------------------------------------------------------------------------
// Sequential mock responses and bounded retries
// ---------------------------------------------------------------------------

describe("sequential mock responses", () => {
  it("times out first and succeeds on the second invocation", () => {
    const result = simulate(definition, { mocks: { submit: [{ status: "timeout" }, { status: "accepted", receiptId: "r-2" }] } });
    expect(outcomeOf(result)).toEqual({ result: "completed", reason: null });
    expect(result.finalState).toMatchObject({ submitAttempts: 2, receiptId: "r-2" });
    expect(serviceCalls(result, "submit").map((e) => [e.nodeId, e.invocation, e.responseSource, e.sequenceLength, e.response.status])).toEqual([
      ["submit-request", 1, "sequence", 2, "timeout"],
      ["resubmit-request", 2, "sequence", 2, "accepted"],
    ]);
  });

  it("two nodes calling one operation consume one shared, operation-level sequence", () => {
    const result = simulate(definition, {
      mocks: { submit: [{ status: "timeout" }, { status: "unavailable" }, { status: "accepted", receiptId: "r-3" }] },
    });
    expect(outcomeOf(result)).toEqual({ result: "completed", reason: null });
    // Operation-level invocations run 1..3 across both nodes...
    expect(serviceCalls(result, "submit").map((e) => e.invocation)).toEqual([1, 2, 3]);
    // ...while each node ran only its own share.
    expect(callsPerNode(result, "submit")).toEqual({ "submit-request": 1, "resubmit-request": 2 });
  });

  it("a bounded retry policy stops at its limit even when more responses are available", () => {
    // Five timeouts are available; the definition allows three submit attempts. The bound
    // comes from the definition, so the run ends in a business outcome, not exhaustion.
    const timeouts = Array.from({ length: 5 }, () => ({ status: "timeout" }));
    const result = simulate(definition, { mocks: { submit: timeouts } });
    expect(outcomeOf(result)).toEqual({ result: "failed", reason: "submit_attempts_exhausted" });
    expect(result.finalState).toMatchObject({ submitAttempts: 3, status: "failed", receiptId: null });
    expect(serviceCalls(result, "submit")).toHaveLength(3);
    expect(callsPerNode(result, "submit")).toEqual({ "submit-request": 1, "resubmit-request": 2 });
    expect(serviceCalls(result, "submit").at(-1)).toMatchObject({ invocation: 3, sequenceLength: 5 });
  });

  it("fails on every attempt with a fixed mock, which repeats on every call", () => {
    const result = simulate(definition, { mocks: { submit: { status: "timeout" } } });
    expect(outcomeOf(result)).toEqual({ result: "failed", reason: "submit_attempts_exhausted" });
    expect(serviceCalls(result, "submit").map((e) => [e.invocation, e.responseSource])).toEqual([
      [1, "scenario"],
      [2, "scenario"],
      [3, "scenario"],
    ]);
    expect(serviceCalls(result, "submit").every((e) => !("sequenceLength" in e))).toBe(true);
  });

  it("a retry on the same node is counted per node and per operation", () => {
    const result = simulate(definition, { mocks: { lookup: [{ status: "unavailable" }, { status: "found", token: "tok-2" }] } });
    expect(outcomeOf(result)).toEqual({ result: "completed", reason: null });
    expect(callsPerNode(result, "lookup")).toEqual({ "lookup-subject": 2 });
    expect(serviceCalls(result, "lookup").map((e) => e.invocation)).toEqual([1, 2]);
    expect(serviceCalls(result, "submit")[0]!.request?.token).toEqual({ ref: "responses.lookup.token", value: "tok-2" });

    const exhausted = simulate(definition, { mocks: { lookup: { status: "timeout" } } });
    expect(outcomeOf(exhausted)).toEqual({ result: "failed", reason: "lookup_unavailable" });
    expect(callsPerNode(exhausted, "lookup")).toEqual({ "lookup-subject": 2 });
    expect(serviceCalls(exhausted, "submit")).toEqual([]);
  });

  it("advances independent sequences for different operations independently", () => {
    const result = simulate(definition, {
      mocks: {
        lookup: [{ status: "timeout" }, { status: "found", token: "tok-b" }],
        submit: [{ status: "unavailable" }, { status: "accepted", receiptId: "r-b" }],
      },
    });
    expect(outcomeOf(result)).toEqual({ result: "completed", reason: null });
    expect(serviceCalls(result).map((e) => [e.operation.id, e.invocation, e.response.status])).toEqual([
      ["lookup", 1, "timeout"],
      ["lookup", 2, "found"],
      ["submit", 1, "unavailable"],
      ["submit", 2, "accepted"],
    ]);
  });

  it("stops with MOCK_SEQUENCE_EXHAUSTED when a call has no response left", () => {
    const result = simulate(definition, { mocks: { submit: [{ status: "timeout" }] } });
    expect(result.status).toBe("error");
    if (result.status !== "error") return;
    expect(result.error).toMatchObject({ code: "MOCK_SEQUENCE_EXHAUSTED", nodeId: "resubmit-request" });
    expect(result.error.message).toBe('Operation "submit" (Submit request) was called 2 times, but the scenario\'s mock sequence has only 1 response.');
    // The simulated timeout is data in the trace; the missing second response is an engine error.
    expect(serviceCalls(result, "submit").map((e) => [e.invocation, e.response.status])).toEqual([[1, "timeout"]]);
    expect(result.finalState).toMatchObject({ submitAttempts: 2 });
  });

  it("isolates invocation counters and consumed responses between runs", () => {
    const scenario = deepFreeze({ mocks: { submit: [{ status: "timeout" }, { status: "accepted", receiptId: "r-2" }] as JsonObject[] } });
    const first = simulate(definition, scenario);
    const second = simulate(definition, scenario);
    expect(second).toEqual(first);
    expect(serviceCalls(second, "submit").map((e) => e.invocation)).toEqual([1, 2]);
    expect(scenario.mocks.submit).toHaveLength(2); // nothing consumed from the caller's scenario
    // A different scenario in between does not leak counts either.
    simulate(definition, { mocks: { submit: [{ status: "accepted", receiptId: "x" }] } });
    expect(simulate(definition, scenario)).toEqual(first);
  });

  it("keeps default and fixed responses unchanged, counting invocations additively", () => {
    const reference = loadReferenceSystem();
    const result = simulate(reference, { mocks: { reserveFunds: { status: "failed" } } });
    const calls = serviceCalls(result);
    expect(calls.map((e) => [e.operation.id, e.invocation, e.responseSource])).toEqual(
      calls.map((e) => [e.operation.id, 1, e.operation.id === "reserveFunds" ? "scenario" : "default"]),
    );
    const defaultRun = simulate(definition, {});
    expect(serviceCalls(defaultRun).map((e) => [e.nodeId, e.invocation, e.responseSource])).toEqual([
      ["lookup-subject", 1, "default"],
      ["submit-request", 1, "default"],
    ]);
  });
});

describe("mock sequence validation", () => {
  const errorsFor = (mocks: unknown) => {
    const result = simulate(definition, { mocks });
    return result.status === "error" ? result.error : null;
  };

  it("rejects an empty sequence and a non-object entry with exact paths", () => {
    expect(errorsFor({ submit: [] })).toMatchObject({
      code: "INVALID_SCENARIO",
      issues: [{ path: "mocks.submit", message: "a response sequence must contain at least one response" }],
    });
    expect(errorsFor({ submit: [{ status: "timeout" }, "accepted"] })).toMatchObject({
      code: "INVALID_SCENARIO",
      issues: [{ path: "mocks.submit[1]", message: "each response in a sequence must be a JSON object" }],
    });
    expect(errorsFor({ submit: "accepted" })?.issues?.[0]?.path).toBe("mocks.submit");
  });

  it("accepts sequences in scenario files and lets scenarios expect exhaustion", () => {
    const system = validateSystem(definition);
    if (!system.ok) throw new Error("fixture invalid");
    const file = validateScenarioFile(system.system, {
      scenarios: [
        { name: "retry-then-accept", mocks: { submit: [{ status: "timeout" }, { status: "accepted", receiptId: "r" }] }, expect: { outcome: { result: "completed" } } },
        { name: "runs-out", mocks: { submit: [{ status: "timeout" }] }, expect: { error: { code: "MOCK_SEQUENCE_EXHAUSTED" } } },
      ],
    });
    expect(file.ok).toBe(true);
    const bad = validateScenarioFile(system.system, { scenarios: [{ name: "empty", mocks: { submit: [] }, expect: { outcome: { result: "completed" } } }] });
    expect(bad.ok === false && bad.errors[0]?.path).toBe("scenarios[0].mocks.submit");
  });
});

/**
 * start → first-ping (no request) → second-ping (request: previous ← responses.ping.token) → done.
 * Both nodes call the same operation "ping".
 */
function selfReferencingSystem(): any {
  const system = minimalSystem();
  system.operations = [
    {
      id: "ping",
      component: "svc",
      label: "Ping",
      request: { previous: { type: "string", optional: true } },
      response: { fields: { token: { type: "string", optional: true } } },
      default: { token: "t-default" },
    },
  ];
  system.nodes = [
    { id: "start", type: "trigger", label: "Start", next: "first-ping" },
    { id: "first-ping", type: "service", label: "First ping", target: "svc", operation: "ping", next: "second-ping" },
    { id: "second-ping", type: "service", label: "Second ping", target: "svc", operation: "ping", request: { previous: { ref: "responses.ping.token" } }, next: "done" },
    { id: "done", type: "outcome", label: "Done", result: "done" },
  ];
  return system;
}
