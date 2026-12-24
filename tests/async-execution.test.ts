/**
 * FRAMEWORK TESTS: asynchronous execution (wait nodes, events, suspend and resume).
 * Uses the frozen fixture tests/fixtures/async-flow.json and inline systems only.
 */
import { describe, expect, it } from "vitest";
import { validateScenarioFile, validateSystem } from "../engine/schema";
import { checkExpectations, isNodeVisit, resume, simulate } from "../engine/simulator";
import type { Checkpoint, DeliveredEvent, ResumeResult, SimulationResult } from "../engine/types";
import { loadAsyncFlowSystem, loadReferenceSystem, loadServiceInteractionsSystem, minimalSystem } from "./helpers";

const approve = (ref = "A-1"): DeliveredEvent => ({ event: "approvalReceived", payload: { decision: "approved", ref } });
const retry = (ref = "A-0"): DeliveredEvent => ({ event: "approvalReceived", payload: { decision: "retry", ref } });
const decline = (ref = "A-1"): DeliveredEvent => ({ event: "approvalReceived", payload: { decision: "declined", ref } });
const signal = (ok = true): DeliveredEvent => ({ event: "secondSignal", payload: { ok } });

function suspended(result: SimulationResult): Extract<SimulationResult, { status: "suspended" }> {
  if (result.status !== "suspended") throw new Error(`expected a suspended run, got ${result.status}`);
  return result;
}

function accepted(r: ResumeResult): SimulationResult {
  if (!r.accepted) throw new Error(`expected the event to be accepted: ${r.rejection.code} ${r.rejection.message}`);
  return r.result;
}

function rejection(r: ResumeResult) {
  if (r.accepted) throw new Error("expected the event to be rejected");
  return r.rejection;
}

function deepFreeze<T>(value: T): T {
  if (value && typeof value === "object") {
    Object.values(value).forEach(deepFreeze);
    Object.freeze(value);
  }
  return value;
}

/** Visits (not lifecycle entries) per node id. */
function visits(result: SimulationResult): Record<string, number> {
  const counts: Record<string, number> = {};
  for (const entry of result.trace) if (isNodeVisit(entry)) counts[entry.nodeId] = (counts[entry.nodeId] ?? 0) + 1;
  return counts;
}

const system = loadAsyncFlowSystem();
const start = () => suspended(simulate(system, {}));

describe("async-flow fixture", () => {
  it("is valid with no warnings", () => {
    const v = validateSystem(system);
    expect(v.ok ? [] : v.errors).toEqual([]);
    expect(v.warnings).toEqual([]);
  });
});

describe("suspension", () => {
  it("suspends at the first wait node, with a self-describing visit entry", () => {
    const result = start();
    expect(result.waiting).toEqual({ nodeId: "await-approval", label: "Wait for approval", event: { id: "approvalReceived", label: "Approval received" } });
    expect(result.trace.map((e) => e.nodeId)).toEqual(["start", "submit", "await-approval"]);
    expect(result.trace.at(-1)).toMatchObject({ nodeType: "wait", event: { id: "approvalReceived" }, transition: null, step: 3 });
    expect(result.steps).toBe(3);
    expect(result.finalState).toEqual({ status: "received", reason: null, rounds: 0, approvalRef: null });
    expect(result.checkpoint).toMatchObject({ version: 2, systemId: "async-flow", waitingAt: "await-approval", step: 3 });
  });

  it("is expressible as a scenario expectation", () => {
    expect(checkExpectations(start(), { suspended: { node: "await-approval" }, notVisited: ["record-approval"] })).toEqual([]);
    expect(checkExpectations(start(), { suspended: { node: "await-signal" } })).toEqual([
      'expected to be suspended at "await-signal", got suspended at "await-approval"',
    ]);
    expect(checkExpectations(start(), { outcome: { result: "completed" } })).toEqual(['expected outcome "completed", got suspended at "await-approval"']);
  });
});

describe("resumption", () => {
  it("continues from the wait node without re-executing completed steps", () => {
    const first = start();
    const second = suspended(accepted(resume(system, first.checkpoint, approve())));
    expect(second.waiting.nodeId).toBe("await-signal");
    // The history before the suspension is carried over unchanged.
    expect(second.trace.slice(0, 3)).toEqual(first.trace);
    expect(second.trace[3]).toMatchObject({
      step: 4,
      nodeId: "await-approval",
      nodeType: "resume",
      lifecycle: true,
      event: { id: "approvalReceived" },
      payload: { decision: "approved", ref: "A-1" },
      suspendedAtStep: 3,
      transition: { via: "next", to: "record-approval" },
    });
    expect(second.trace.map((e) => e.step)).toEqual(second.trace.map((_, i) => i + 1));
    expect(visits(second)).toEqual({ start: 1, submit: 1, "await-approval": 1, "record-approval": 1, "check-retry": 1, "check-approved": 1, "await-signal": 1 });

    const done = accepted(resume(system, second.checkpoint, signal()));
    expect(done).toMatchObject({ status: "completed", outcome: { result: "completed" } });
    expect(done.finalState).toEqual({ status: "completed", reason: null, rounds: 0, approvalRef: "A-1" });
    expect(done.stateChanges.map((c) => `${c.step}:${c.key}`)).toEqual(["5:approvalRef", "11:status"]);
  });

  it("preserves state, responses and invocation counters: a mock sequence continues at its next entry", () => {
    const mocks = { submit: [{ status: "accepted", ref: "first" }, { status: "accepted", ref: "second" }] };
    const first = suspended(simulate(system, { mocks }));
    const second = suspended(accepted(resume(system, first.checkpoint, retry())));
    expect(second.waiting.nodeId).toBe("await-approval");
    const calls = second.trace.filter((e) => e.nodeType === "service");
    expect(calls.map((c) => [c.invocation, c.response.ref, c.request?.round?.value])).toEqual([
      [1, "first", 0],
      [2, "second", 1],
    ]);
    expect(second.finalState).toMatchObject({ rounds: 1, approvalRef: "A-0" });
    expect(second.checkpoint.invocations).toEqual({ submit: 2 });
    expect(second.checkpoint.responses).toEqual({ submit: { status: "accepted", ref: "second" } });
  });

  it("gives the same result step by step as a scenario delivering the same events in one call", () => {
    const events = [retry("A-0"), approve("A-1"), signal(false)];
    const oneCall = simulate(system, { events });
    let result: SimulationResult = start();
    for (const event of events) result = accepted(resume(system, suspended(result).checkpoint, event));
    expect(result).toEqual(oneCall);
    expect(oneCall).toMatchObject({ status: "completed", outcome: { result: "declined", reason: "declined" } });
  });

  it("checkpoints are plain JSON", () => {
    const cp = start().checkpoint;
    const roundTripped = JSON.parse(JSON.stringify(cp)) as Checkpoint;
    expect(roundTripped).toEqual(cp);
    expect(accepted(resume(system, roundTripped, approve()))).toEqual(accepted(resume(system, cp, approve())));
  });

  it("is pure: the checkpoint and event are never mutated, and resuming twice gives the same result", () => {
    const cp = deepFreeze(start().checkpoint);
    const event = deepFreeze(approve());
    const a = accepted(resume(system, cp, event));
    const b = accepted(resume(system, cp, event));
    expect(a).toEqual(b);
    expect(cp.trace).toHaveLength(3);
  });

  it("explores alternative outcomes from the same checkpoint independently", () => {
    const cp = start().checkpoint;
    const approved = suspended(accepted(resume(system, cp, approve())));
    const declined = accepted(resume(system, cp, decline()));
    const resubmitted = suspended(accepted(resume(system, cp, retry())));
    expect(approved.waiting.nodeId).toBe("await-signal");
    expect(declined).toMatchObject({ status: "completed", outcome: { result: "declined" } });
    expect(resubmitted.waiting.nodeId).toBe("await-approval");
    // Each branch starts from the same history.
    for (const r of [approved, declined, resubmitted]) expect(r.trace.slice(0, 3)).toEqual(cp.trace);
  });
});

describe("successive waits for the same event", () => {
  it("a previous event never satisfies a later wait", () => {
    const first = start();
    const again = suspended(accepted(resume(system, first.checkpoint, retry("A-0"))));
    // Back at the same wait node: suspended again although approvalReceived was already received.
    expect(again.waiting.nodeId).toBe("await-approval");
    expect(again.trace.at(-1)).toMatchObject({ nodeType: "wait", nodeId: "await-approval", step: again.steps });
    expect(visits(again)["await-approval"]).toBe(2);
    expect(again.trace.filter((e) => e.nodeType === "resume")).toHaveLength(1);
  });

  it("payload references resolve to the latest event received", () => {
    const result = simulate(system, { events: [retry("A-0"), retry("A-1"), approve("A-2"), signal()] });
    expect(result).toMatchObject({ status: "completed", finalState: { approvalRef: "A-2", rounds: 2 } });
  });

  it("the definition's own bound ends repeated waits (more events than the bound allows are reported)", () => {
    const bounded = simulate(system, { events: [retry(), retry(), retry()] });
    expect(bounded).toMatchObject({ status: "completed", outcome: { result: "failed", reason: "too_many_rounds" }, finalState: { rounds: 3 } });
    const extra = simulate(system, { events: [retry(), retry(), retry(), approve()] });
    expect(extra).toMatchObject({ status: "error", error: { code: "UNEXPECTED_EVENT", nodeId: "failed" } });
  });
});

describe("event validation", () => {
  const cp = start().checkpoint;

  it("rejects an event other than the one awaited, leaving the checkpoint resumable", () => {
    const r = rejection(resume(system, cp, signal()));
    expect(r).toMatchObject({ code: "UNEXPECTED_EVENT", nodeId: "await-approval" });
    expect(r.message).toBe('"Wait for approval" is waiting for event "approvalReceived", not "secondSignal".');
    expect(accepted(resume(system, cp, approve())).status).toBe("suspended");
  });

  it("rejects an undeclared event", () => {
    expect(rejection(resume(system, cp, { event: "nope", payload: {} }))).toMatchObject({
      code: "INVALID_EVENT",
      issues: [{ path: "event", message: 'event "nope" is not declared' }],
    });
  });

  it("rejects a declared event awaited elsewhere as unexpected", () => {
    expect(rejection(resume(system, cp, { event: "unusedSignal" })).code).toBe("UNEXPECTED_EVENT");
  });

  it.each([
    ["an unknown field", { decision: "approved", ref: "A", extra: 1 }, "payload.extra", 'unknown payload field "extra"'],
    ["a missing field", { decision: "approved" }, "payload.ref", 'required payload field "ref" (Reference) is missing'],
    ["a wrong type (no coercion)", { decision: "approved", ref: 1 }, "payload.ref", "expected string, got 1"],
    ["a null value", { decision: null, ref: "A" }, "payload.decision", "expected string, got null"],
    ["a nested value", { decision: { v: "approved" }, ref: "A" }, "payload.decision", 'expected string, got {"v":"approved"}'],
  ])("rejects a payload with %s", (_name, payload, path, message) => {
    const r = rejection(resume(system, cp, { event: "approvalReceived", payload }));
    expect(r.code).toBe("INVALID_EVENT");
    expect(r.issues).toContainEqual({ path, message });
  });

  it("rejects a missing payload when fields are declared", () => {
    expect(rejection(resume(system, cp, { event: "approvalReceived" })).code).toBe("INVALID_EVENT");
  });

  it.each([
    ["not an object", "approvalReceived"],
    ["no event id", { payload: {} }],
    ["an unknown key", { event: "approvalReceived", payload: {}, at: 1 }],
    ["a reserved key", JSON.parse('{"event":"approvalReceived","payload":{"__proto__":{"x":1}}}')],
  ])("rejects a malformed event (%s)", (_name, event) => {
    expect(rejection(resume(system, cp, event)).code).toBe("INVALID_EVENT");
  });
});

describe("checkpoint integrity", () => {
  const base = start().checkpoint;
  const tamper = (change: (cp: any) => void) => {
    const cp = structuredClone(base) as any;
    change(cp);
    return rejection(resume(system, cp, approve()));
  };

  it("rejects a structurally malformed checkpoint", () => {
    expect(rejection(resume(system, null, approve())).code).toBe("INVALID_CHECKPOINT");
    expect(tamper((cp) => (cp.version = 1)).code).toBe("INVALID_CHECKPOINT"); // checkpoints of another version are never resumed
    expect(tamper((cp) => delete cp.trace).code).toBe("INVALID_CHECKPOINT");
    expect(tamper((cp) => (cp.extra = true)).code).toBe("INVALID_CHECKPOINT");
    const unsafe = JSON.parse(JSON.stringify(base).replace('"state":{', '"state":{"__proto__":{"x":1},'));
    expect(rejection(resume(system, unsafe, approve())).code).toBe("INVALID_CHECKPOINT");
  });

  it("rejects a checkpoint of another system", () => {
    expect(tamper((cp) => (cp.systemId = "other"))).toMatchObject({ code: "INVALID_CHECKPOINT", message: 'The checkpoint belongs to system "other", not "async-flow".' });
  });

  it.each<[string, (cp: any) => void, string]>([
    ["waitingAt is not a wait node", (cp) => (cp.waitingAt = "submit"), "waitingAt"],
    ["the trace does not end at the suspension", (cp) => (cp.waitingAt = "await-signal"), "trace[2]"],
    ["a truncated trace", (cp) => { cp.trace.pop(); cp.step = 2; }, "trace[1]"],
    ["a step count out of step with the trace", (cp) => (cp.step = 4), "step"],
    ["a step beyond the step limit", (cp) => (cp.run.maxSteps = 2), "step"],
    ["renumbered steps", (cp) => (cp.trace[1].step = 5), "trace[1].step"],
    ["a node of another type", (cp) => (cp.trace[1].nodeType = "decision"), "trace[1].nodeType"],
    ["a broken path", (cp) => (cp.trace[0].transition.to = "record-approval"), "trace[1]"],
    ["an invocation counter that does not match the calls", (cp) => (cp.invocations.submit = 2), "invocations.submit"],
    ["a tampered latest response", (cp) => (cp.responses.submit = { status: "rejected" }), "responses.submit"],
    ["an event that was never received", (cp) => (cp.events.approvalReceived = { decision: "approved", ref: "x" }), "events.approvalReceived"],
    ["tampered state", (cp) => (cp.state.status = "completed"), "state.status"],
    ["missing state keys", (cp) => delete cp.state.rounds, "state"],
    ["an incomplete input", (cp) => delete cp.run.input.subjectId, "run.input.subjectId"],
    ["mocks for an unknown operation", (cp) => (cp.run.mocks.nope = { a: 1 }), "run.mocks.nope"],
  ])("rejects an inconsistent checkpoint: %s", (_name, change, path) => {
    const r = tamper(change);
    expect(r.code).toBe("INVALID_CHECKPOINT");
    expect(r.issues?.map((i) => i.path)).toContain(path);
  });

  it("checks recorded state changes against the trace after a resumption", () => {
    const later = suspended(accepted(resume(system, base, approve()))).checkpoint as any;
    const bad = structuredClone(later);
    bad.stateChanges[0].before = "nope";
    expect(rejection(resume(system, bad, signal())).issues?.map((i) => i.path)).toContain("stateChanges[0].before");
    const badEvent = structuredClone(later);
    badEvent.events.approvalReceived.ref = "forged";
    expect(rejection(resume(system, badEvent, signal())).issues?.map((i) => i.path)).toContain("events.approvalReceived");
  });
});

describe("stale checkpoints", () => {
  const cp = start().checkpoint;

  it("is never resumed against a modified definition", () => {
    const edited = loadAsyncFlowSystem();
    edited.nodes.find((n: any) => n.id === "record-approval").label = "Record the approval";
    expect(rejection(resume(edited, cp, approve())).code).toBe("STALE_CHECKPOINT");
  });

  it("ignores key order and formatting", () => {
    const reordered = JSON.parse(JSON.stringify(Object.fromEntries(Object.entries(loadAsyncFlowSystem()).reverse()), null, 4));
    expect(accepted(resume(reordered, cp, approve())).status).toBe("suspended");
  });

  it("rejects an invalid definition", () => {
    expect(rejection(resume({ id: "async-flow" }, cp, approve())).code).toBe("INVALID_DEFINITION");
  });
});

describe("step limits at suspension and resumption boundaries", () => {
  it("suspends when the wait is the last allowed step; resuming then exceeds the limit at the wait node", () => {
    const atLimit = suspended(simulate(system, {}, { maxSteps: 3 }));
    expect(atLimit.steps).toBe(3);
    expect(atLimit.checkpoint.run.maxSteps).toBe(3);
    const resumed = accepted(resume(system, atLimit.checkpoint, approve()));
    expect(resumed).toMatchObject({ status: "error", error: { code: "STEP_LIMIT_EXCEEDED", nodeId: "await-approval" }, steps: 3 });
    expect(resumed.trace.some((e) => e.nodeType === "resume")).toBe(false);
  });

  it("stops before suspending when the wait would exceed the limit", () => {
    expect(simulate(system, {}, { maxSteps: 2 })).toMatchObject({ status: "error", error: { code: "STEP_LIMIT_EXCEEDED", nodeId: "await-approval" } });
  });

  it("an invalid event is checked before the step limit (nothing advances)", () => {
    const atLimit = suspended(simulate(system, {}, { maxSteps: 3 }));
    expect(rejection(resume(system, atLimit.checkpoint, signal())).code).toBe("UNEXPECTED_EVENT");
  });

  it("the resumption consumes a step, and the first node after it can exceed the limit", () => {
    const cp = suspended(simulate(system, {}, { maxSteps: 4 })).checkpoint;
    const r = accepted(resume(system, cp, approve()));
    expect(r).toMatchObject({ status: "error", error: { code: "STEP_LIMIT_EXCEEDED", nodeId: "record-approval" }, steps: 4 });
    expect(r.trace.at(-1)).toMatchObject({ nodeType: "resume", step: 4 });
  });

  it("the step budget is not reset by resumption", () => {
    // Each retry round costs 7 steps (resume, record, check, count, check, submit, wait).
    const result = simulate(system, { events: [retry(), retry()] }, { maxSteps: 12 });
    expect(result).toMatchObject({ status: "error", error: { code: "STEP_LIMIT_EXCEEDED" }, steps: 12 });
  });
});

describe("scenario events", () => {
  it("an empty list leaves the run suspended", () => {
    expect(simulate(system, { events: [] }).status).toBe("suspended");
  });

  it("a rejected scenario event stops the run with its code at the wait node", () => {
    expect(simulate(system, { events: [signal()] })).toMatchObject({ status: "error", error: { code: "UNEXPECTED_EVENT", nodeId: "await-approval" }, steps: 3 });
    expect(simulate(system, { events: [{ event: "approvalReceived", payload: { decision: 1, ref: "x" } }] })).toMatchObject({
      status: "error",
      error: { code: "INVALID_EVENT", issues: [{ path: "payload.decision" }] },
    });
  });

  it("events left over after an outcome are reported, not ignored", () => {
    const result = simulate(system, { events: [decline(), signal()] });
    expect(result).toMatchObject({ status: "error", error: { code: "UNEXPECTED_EVENT", nodeId: "declined" } });
    if (result.status === "error") expect(result.error.message).toContain('1 scenario event was not delivered: the run reached outcome "Declined"');
  });

  it("an event sent to a system without waits is unexpected", () => {
    expect(simulate(minimalSystem(), { events: [{ event: "x" }] })).toMatchObject({ status: "error", error: { code: "UNEXPECTED_EVENT" } });
  });

  it("scenario files: events must be declared; a suspended expectation must name a wait node", () => {
    const v = validateSystem(system);
    if (!v.ok) throw new Error("invalid");
    const file = validateScenarioFile(v.system, { scenarios: [{ name: "a", events: [{ event: "nope" }], expect: { suspended: { node: "submit" } } }] });
    expect(file.ok ? [] : file.errors.map((e) => e.path)).toEqual(["scenarios[0] (a).events[0].event", "scenarios[0] (a).expect.suspended.node"]);
    const both = validateScenarioFile(v.system, { scenarios: [{ name: "b", expect: { outcome: { result: "completed" }, suspended: { node: "await-approval" } } }] });
    expect(both.ok ? [] : both.errors).toEqual([{ path: "scenarios[0].expect", message: 'must specify exactly one of "outcome", "error" or "suspended"' }]);
  });
});

describe("payload references", () => {
  it("before the event is received, a reference is INVALID_REFERENCE", () => {
    const s = loadAsyncFlowSystem();
    s.nodes.find((n: any) => n.id === "start").next = "check-approved";
    s.nodes.find((n: any) => n.id === "check-approved").onTrue = "await-approval";
    s.nodes.find((n: any) => n.id === "check-rounds").onTrue = "fail-too-many";
    s.nodes = s.nodes.filter((n: any) => n.id !== "submit" && n.id !== "await-signal" && n.id !== "check-signal" && n.id !== "mark-completed" && n.id !== "completed");
    s.nodes.find((n: any) => n.id === "await-approval").next = "record-approval";
    const v = validateSystem(s);
    expect(v.ok ? [] : v.errors).toEqual([]);
    expect(simulate(s, {})).toMatchObject({ status: "error", error: { code: "INVALID_REFERENCE", nodeId: "check-approved" } });
  });
});

describe("backwards compatibility", () => {
  it("systems without wait nodes never suspend and record no lifecycle entries", () => {
    for (const def of [loadReferenceSystem(), loadServiceInteractionsSystem(), minimalSystem()]) {
      const result = simulate(def, {});
      expect(result.status).not.toBe("suspended");
      expect(result.trace.every(isNodeVisit)).toBe(true);
      expect("checkpoint" in result).toBe(false);
    }
  });
});
