/**
 * Interface logic for asynchronous execution: scenario event drafts, the execution
 * overlay (node visits vs lifecycle entries), collapsed subprocesses, and the session's
 * continuation (injection, duplicate guard, restart, invalidation).
 */
import { describe, expect, it } from "vitest";
import { resume, simulate } from "../../../engine/simulator";
import type { SimulationResult } from "../../../engine/types";
import { presentGraph, presentOverlay, subprocessRun } from "./collapse";
import { discoverSystems } from "./discovery";
import { mapExecution } from "./execution";
import { buildGraph } from "./graph";
import { validatePresentation } from "./presentation";
import { configFromScenario, eventFromDraft, newEventDraft, toEngineScenario } from "./runConfig";
import { injectEvent, isCurrent, openSession, restartSimulation, shownResult, syncSession, withConfig, type Session } from "./session";
import { asyncFlowRaw, validated } from "./test-fixtures";

const approve = { event: "approvalReceived", payload: { decision: "approved", ref: "A-1" } };
const retry = { event: "approvalReceived", payload: { decision: "retry", ref: "A-0" } };

function suspended(result: SimulationResult) {
  if (result.status !== "suspended") throw new Error(`expected suspended, got ${result.status}`);
  return result;
}

function entryOf(mutate?: (raw: any) => void, scenarios?: unknown, presentation?: unknown) {
  const raw = asyncFlowRaw();
  mutate?.(raw);
  return discoverSystems({
    "async/system.json": JSON.stringify(raw),
    "async/scenarios.json": JSON.stringify(scenarios ?? { scenarios: [{ name: "waits", expect: { suspended: { node: "await-approval" } } }] }),
    ...(presentation ? { "async/presentation.json": JSON.stringify(presentation) } : {}),
  })[0]!;
}

/** The live run for a session, exactly as App computes it. */
function live(session: Session): SimulationResult {
  const converted = toEngineScenario(session.system, session.config);
  if (!converted.ok) throw new Error("blocked");
  return simulate(asyncFlowRaw(), converted.scenario);
}

describe("scenario event drafts", () => {
  const system = validated(asyncFlowRaw());

  it("round-trip scenario → drafts → engine scenario", () => {
    const scenario = { name: "s", input: {}, mocks: {}, events: [approve, { event: "secondSignal", payload: { ok: false } }], expect: { outcome: { result: "declined" } } };
    const converted = toEngineScenario(system, configFromScenario(system, scenario as any));
    expect(converted).toEqual({ ok: true, scenario: { input: {}, mocks: {}, events: scenario.events } });
  });

  it("keep wrong types and omitted fields for the engine to reject (no coercion, no defaults)", () => {
    const scenario = { name: "s", input: {}, mocks: {}, events: [{ event: "approvalReceived", payload: { decision: 1 } }], expect: { error: { code: "INVALID_EVENT" } } };
    const config = configFromScenario(system, scenario as any);
    expect(config.events[0]!.payload).toEqual({ decision: { mode: "json", text: "1" }, ref: { mode: "omitted" } });
    const converted = toEngineScenario(system, config);
    expect(converted.ok && converted.scenario.events).toEqual([{ event: "approvalReceived", payload: { decision: 1 } }]);
  });

  it("new drafts are pre-filled from payload defaults; draft syntax problems are located", () => {
    const draft = newEventDraft(system.events.find((e) => e.id === "approvalReceived")!);
    expect(eventFromDraft(system, draft)).toEqual({ ok: true, event: { event: "approvalReceived", payload: { decision: "approved", ref: "A-1" } } });
    const bad = { ...draft, payload: { ...draft.payload, ref: { mode: "json" as const, text: "{" } } };
    const converted = toEngineScenario(system, { ...configFromScenario(system, null), events: [bad] });
    expect(converted.ok ? [] : converted.problems.map((p) => p.where)).toEqual(["event[0].payload.ref"]);
  });
});

describe("execution overlay: visits vs lifecycle entries", () => {
  const system = asyncFlowRaw();
  const first = suspended(simulate(system, {}));

  it("marks the waiting node and counts the wait as one visit", () => {
    const overlay = mapExecution(first);
    expect(overlay.waitingNodeId).toBe("await-approval");
    expect(overlay.stepsByNode.get("await-approval")).toEqual([3]);
    expect(overlay.pathNodes.has("await-approval")).toBe(true);
  });

  it("after resumption: still one visit, a resumption marker, and the outgoing edge is executed", () => {
    const r = resume(system, first.checkpoint, approve);
    if (!r.accepted) throw new Error("rejected");
    const overlay = mapExecution(r.result);
    expect(overlay.stepsByNode.get("await-approval")).toEqual([3]);
    expect(overlay.resumptions.get("await-approval")).toEqual([{ suspendedAt: 3, resumedAt: 4, eventLabel: "Approval received" }]);
    expect(overlay.executedEdges.has("await-approval:next:record-approval")).toBe(true);
    expect(overlay.waitingNodeId).toBe("await-signal");
  });

  it("is lifted onto a collapsed subprocess: waiting inside, visits only", () => {
    const def = validated(system);
    const presentation = validatePresentation(def, {
      subprocesses: [{ id: "approval", label: "Approval", nodes: ["submit", "await-approval", "record-approval"], exits: [{ to: "check-retry", label: "Approval received" }] }],
    });
    expect(presentation.problems).toEqual([]);
    const graph = buildGraph(def);
    const presented = presentGraph(graph, presentation.subprocesses, new Set(["approval"]));
    const r = resume(system, first.checkpoint, retry);
    if (!r.accepted) throw new Error("rejected");
    const overlay = mapExecution(r.result);
    const lifted = presentOverlay(overlay, presented);
    expect(lifted.waitingNodeId).toBe("approval");
    expect(lifted.stepsByNode.get("approval")).toEqual([2, 3, 5, 9, 10]); // step 4 is the resumption: not a visit;
    expect(lifted.resumptions.get("approval")).toHaveLength(1);
    expect(subprocessRun(["submit", "await-approval", "record-approval"], overlay, graph).waitingAt).toBe("await-approval");
  });
});

describe("session continuation", () => {
  const entry = entryOf();
  const open = () => openSession(entry)!;

  it("injects an event into the suspended run on screen", () => {
    const session = open();
    const liveResult = live(session);
    const from = suspended(liveResult).checkpoint;
    const out = injectEvent(session, entry.definition, liveResult, from, approve);
    expect(out.kind).toBe("accepted");
    if (out.kind !== "accepted") return;
    expect(out.session.continuation?.injected).toEqual([approve]);
    expect(shownResult(out.session, liveResult)).toMatchObject({ status: "suspended", waiting: { nodeId: "await-signal" } });
  });

  it("ignores a duplicate send: the run on screen is no longer suspended at that checkpoint", () => {
    const session = open();
    const liveResult = live(session);
    const from = suspended(liveResult).checkpoint;
    const once = injectEvent(session, entry.definition, liveResult, from, retry);
    if (once.kind !== "accepted") throw new Error("not accepted");
    // The resubmission suspends at the same wait node again; a second send of the same click must not be delivered.
    expect(shownResult(once.session, liveResult)).toMatchObject({ status: "suspended", waiting: { nodeId: "await-approval" } });
    expect(injectEvent(once.session, entry.definition, liveResult, from, retry)).toEqual({ kind: "ignored" });
  });

  it("reports a rejection without changing the session", () => {
    const session = open();
    const liveResult = live(session);
    const out = injectEvent(session, entry.definition, liveResult, suspended(liveResult).checkpoint, { event: "secondSignal", payload: { ok: true } });
    expect(out).toMatchObject({ kind: "rejected", rejection: { code: "UNEXPECTED_EVENT" } });
  });

  it("restart discards the continuation and its injected events, keeping the configuration", () => {
    const session = open();
    const liveResult = live(session);
    const out = injectEvent(session, entry.definition, liveResult, suspended(liveResult).checkpoint, approve);
    if (out.kind !== "accepted") throw new Error("not accepted");
    const edited = { ...out.session, config: { ...out.session.config, inputs: { subjectId: { mode: "value" as const, text: "S-9" } } } };
    const restarted = restartSimulation(edited);
    expect(restarted.continuation).toBeNull();
    expect(restarted.config).toBe(edited.config);
    expect(shownResult(restarted, liveResult)).toBe(liveResult);
  });

  it("a configuration change discards the continuation", () => {
    const session = open();
    const liveResult = live(session);
    const out = injectEvent(session, entry.definition, liveResult, suspended(liveResult).checkpoint, approve);
    if (out.kind !== "accepted") throw new Error("not accepted");
    expect(withConfig(out.session, out.session.baseline).continuation).toBeNull();
  });

  it("a definition change discards the continuation, with a notice", () => {
    const session = open();
    const liveResult = live(session);
    const out = injectEvent(session, entry.definition, liveResult, suspended(liveResult).checkpoint, approve);
    if (out.kind !== "accepted") throw new Error("not accepted");
    const changed = entryOf((raw) => (raw.nodes[3].label = "Record the approval"));
    const synced = syncSession(out.session, changed);
    expect(synced.session?.continuation).toBeNull();
    expect(synced.notices.map((n) => n.kind)).toContain("discarded");
    expect(synced.notices.find((n) => n.kind === "discarded")?.message).toContain("after you injected 1 event");
  });

  it("a presentation-only change keeps the continuation", () => {
    const session = open();
    const liveResult = live(session);
    const out = injectEvent(session, entry.definition, liveResult, suspended(liveResult).checkpoint, approve);
    if (out.kind !== "accepted") throw new Error("not accepted");
    const withPresentation = entryOf(undefined, undefined, { subprocesses: [] });
    expect(withPresentation.revision).toBe(entry.revision);
    expect(syncSession(out.session, withPresentation).session).toBe(out.session);
  });

  it("a briefly invalid definition hides the continuation, which is kept only if the file returns unchanged", () => {
    const session = open();
    const liveResult = live(session);
    const out = injectEvent(session, entry.definition, liveResult, suspended(liveResult).checkpoint, approve);
    if (out.kind !== "accepted") throw new Error("not accepted");
    const broken = discoverSystems({ "async/system.json": "{", "async/scenarios.json": "{}" })[0]!;
    const during = syncSession(out.session, broken).session!;
    expect(isCurrent(during, broken)).toBe(false);
    expect(syncSession(during, entry).session?.continuation).not.toBeNull();
  });

  it("the engine refuses a stale checkpoint even if the UI were to pass one", () => {
    const session = open();
    const liveResult = live(session);
    const changed = asyncFlowRaw();
    changed.nodes[3].label = "Changed";
    const out = injectEvent(session, changed, liveResult, suspended(liveResult).checkpoint, approve);
    expect(out).toMatchObject({ kind: "rejected", rejection: { code: "STALE_CHECKPOINT" } });
  });
});
