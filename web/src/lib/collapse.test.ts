import { describe, expect, it } from "vitest";
import { simulate } from "../../../engine/simulator";
import { callExecuted, callsOf, isSubprocess, presentedSubgraph, presentGraph, presentOverlay, subprocessRun } from "./collapse";
import { mapExecution } from "./execution";
import { buildGraph, edgeId } from "./graph";
import { validatePresentation } from "./presentation";
import { referencePresentation, referenceRaw, sameTargetSystem, validated } from "./test-fixtures";

const raw = referenceRaw();
const system = validated(raw);
const graph = buildGraph(system);
const { subprocesses } = validatePresentation(system, referencePresentation());
const ALL = new Set(subprocesses.map((s) => s.id));
const collapsedAll = presentGraph(graph, subprocesses, ALL);

describe("presentGraph", () => {
  it("with nothing collapsed, represents the original graph exactly", () => {
    const expanded = presentGraph(graph, subprocesses, new Set());
    expect(expanded.nodes.map((n) => { const { frame: _f, ...rest } = n as typeof n & { frame?: string }; return rest; })).toEqual(graph.nodes);
    expect(expanded.edges.map(({ kind: _k, labelKind: _l, underlying, ...e }) => ({ e, underlying }))).toEqual(
      graph.edges.map((e) => ({ e, underlying: [e.id] })),
    );
    expect(expanded.frames.map((f) => f.id)).toEqual(["validate", "funds", "compliance", "settle"]);
    expect(expanded.nodes.find((n) => n.id === "check-amount")).toMatchObject({ frame: "validate" });
  });

  it("with no subprocesses at all, is the original graph", () => {
    const plain = presentGraph(graph, [], ALL);
    expect(plain.nodes).toEqual(graph.nodes);
    expect(plain.frames).toEqual([]);
  });

  it("replaces each collapsed subprocess by one node, in its first member's place", () => {
    expect(collapsedAll.nodes.map((n) => n.id)).toEqual(["receive-transaction", "validate", "funds", "compliance", "settle", "accepted", "rejected"]);
    const settle = collapsedAll.nodes.find((n) => n.id === "settle")!;
    expect(isSubprocess(settle) && settle.entry).toBe("reserve-funds");
    expect(callsOf(settle).map((c) => [c.operationId, c.target?.id, c.serviceNodeIds])).toEqual([["reserveFunds", "ledger", ["reserve-funds"]]]);
  });

  it("accounts for every original edge exactly once, internal or presented", () => {
    const presentedUnderlying = collapsedAll.edges.flatMap((e) => e.underlying);
    expect(new Set(presentedUnderlying).size).toBe(presentedUnderlying.length);
    for (const e of graph.edges) {
      const internal = collapsedAll.ownerOf.get(e.source) === collapsedAll.ownerOf.get(e.target) && collapsedAll.ownerOf.get(e.source) !== e.source;
      expect(internal !== presentedUnderlying.includes(e.id), e.id).toBe(true);
    }
  });

  it("keeps entry edges and their branch labels, and merges exits per target with labels from metadata only", () => {
    const view = Object.fromEntries(collapsedAll.edges.map((e) => [e.id, [e.kind, e.label, e.underlying]]));
    expect(view).toEqual({
      [edgeId("receive-transaction", "next", "validate")]: ["entry", null, [edgeId("receive-transaction", "next", "check-amount")]],
      "validate:exit:funds": ["exit", null, [edgeId("check-currency", "onTrue", "get-balance")]],
      "validate:exit:rejected": ["exit", "Invalid request", [edgeId("reject-invalid-amount", "next", "rejected"), edgeId("reject-unsupported-currency", "next", "rejected")]],
      "funds:exit:compliance": ["exit", null, [edgeId("check-funds", "onTrue", "screen-compliance")]],
      "funds:exit:rejected": ["exit", null, [edgeId("reject-insufficient-funds", "next", "rejected")]],
      "compliance:exit:settle": ["exit", null, [edgeId("check-compliance-passed", "onTrue", "reserve-funds")]],
      "compliance:exit:rejected": [
        "exit",
        "Compliance failed",
        [edgeId("reject-compliance-failed", "next", "rejected"), edgeId("reject-compliance-timeout", "next", "rejected")],
      ],
      "settle:exit:accepted": ["exit", null, [edgeId("mark-accepted", "next", "accepted")]],
      "settle:exit:rejected": ["exit", null, [edgeId("reject-ledger-failure", "next", "rejected")]],
    });
  });

  it("keeps a decision's branch labels into a collapsed group, including both branches to the same target", () => {
    const raw2 = sameTargetSystem();
    raw2.nodes[1].component = "svc";
    raw2.nodes.splice(3, 0,
      { id: "a", type: "stateUpdate", label: "A", component: "svc", set: { counter: { value: 1 } }, next: "b" },
      { id: "b", type: "stateUpdate", label: "B", component: "svc", set: { counter: { value: 2 } }, next: "done" },
    );
    raw2.nodes[2].onTrue = "a";
    raw2.nodes[2].onFalse = "a";
    const sys = validated(raw2);
    const pres = validatePresentation(sys, { subprocesses: [{ id: "g", label: "G", nodes: ["a", "b"] }] });
    expect(pres.problems).toEqual([]);
    const p = presentGraph(buildGraph(sys), pres.subprocesses, new Set(["g"]));
    expect(p.edges.filter((e) => e.target === "g").map((e) => [e.id, e.label])).toEqual([
      ["check:onTrue:g", "true"],
      ["check:onFalse:g", "false"],
    ]);
  });

  it("joins two collapsed groups with one group-to-group edge", () => {
    expect(collapsedAll.edges.find((e) => e.id === "validate:exit:funds")).toMatchObject({ source: "validate", target: "funds" });
  });

  it("collapses only the requested subprocesses", () => {
    const p = presentGraph(graph, subprocesses, new Set(["funds"]));
    expect(p.nodes.some((n) => n.id === "check-amount")).toBe(true);
    expect(p.edges.find((e) => e.id === edgeId("check-currency", "onTrue", "funds"))).toMatchObject({ kind: "entry", label: "true" });
    expect(p.frames.map((f) => f.id)).toEqual(["validate", "compliance", "settle"]);
  });
});

describe("presentOverlay (execution at both levels)", () => {
  const accepted = mapExecution(simulate(raw, {}));
  const lifted = presentOverlay(accepted, collapsedAll);

  it("marks a subprocess executed with the union of its members' steps", () => {
    expect(lifted.stepsByNode.get("validate")).toEqual([2, 3]);
    expect(lifted.stepsByNode.has("check-amount")).toBe(false);
    expect(lifted.outcomeNodeId).toBe("accepted");
    expect([...lifted.pathNodes].sort()).toEqual(["accepted", "compliance", "funds", "receive-transaction", "settle", "validate"]);
  });

  it("marks presented edges executed only when an underlying edge ran", () => {
    expect(lifted.executedEdges.has("settle:exit:accepted")).toBe(true);
    expect(lifted.executedEdges.has("validate:exit:rejected")).toBe(false);
    for (const id of lifted.executedEdges) expect(collapsedAll.edges.some((e) => e.id === id)).toBe(true);
  });

  it("attributes a merged exit to the underlying transition that actually ran", () => {
    const overlay = mapExecution(simulate(raw, { mocks: { screenTransaction: { status: "timeout" } } }));
    const p = presentOverlay(overlay, collapsedAll);
    expect(p.executedEdges.has("compliance:exit:rejected")).toBe(true);
    const run = subprocessRun(subprocesses.find((s) => s.id === "compliance")!.nodes, overlay, graph);
    expect(run.exitsTaken).toEqual([{ from: "reject-compliance-timeout", via: "next", label: null, to: "rejected" }]);
    expect(run.ran).toEqual(["screen-compliance", "check-compliance-timeout", "reject-compliance-timeout"]);
  });

  it("maps an engine error inside a subprocess onto the subprocess", () => {
    // The step limit runs out inside "Confirm funds" (steps: trigger, 2 checks, get-balance, record-balance).
    const overlay = mapExecution(simulate(raw, {}, { maxSteps: 5 }));
    expect(overlay.errorNodeId).not.toBeNull();
    const p = presentOverlay(overlay, collapsedAll);
    expect(p.errorNodeId).toBe("funds");
    expect(subprocessRun(subprocesses.find((s) => s.id === "funds")!.nodes, overlay, graph).errorAt).toBe(overlay.errorNodeId);
  });

  it("supports the executed-path-only view at the collapsed level", () => {
    const rejected = presentOverlay(mapExecution(simulate(raw, { input: { amount: -1 } })), collapsedAll);
    const sub = presentedSubgraph(collapsedAll, rejected.pathNodes, rejected.executedEdges);
    expect(sub.nodes.map((n) => n.id)).toEqual(["receive-transaction", "validate", "rejected"]);
    expect(sub.edges.map((e) => e.id)).toEqual([edgeId("receive-transaction", "next", "validate"), "validate:exit:rejected"]);
  });

  it("highlights a call only when its underlying service node ran", () => {
    const rejected = mapExecution(simulate(raw, { input: { amount: -1 } }));
    const settle = collapsedAll.nodes.find((n) => n.id === "settle")!;
    expect(callExecuted(callsOf(settle)[0]!, rejected)).toBe(false);
    expect(callExecuted(callsOf(settle)[0]!, accepted)).toBe(true);
  });

  it("lists every step of repeated visits in ascending order", () => {
    const raw2 = sameTargetSystem();
    raw2.nodes[2].component = "svc";
    raw2.initialState = { counter: 0 };
    raw2.nodes.splice(2, 0, { id: "bump", type: "action", label: "Bump", component: "svc", action: "add", args: [{ ref: "state.counter" }, { value: 1 }], assignTo: "counter", next: "check" });
    raw2.nodes[1].next = "bump";
    raw2.nodes[3].condition = { left: { ref: "state.counter" }, op: "lt", right: { value: 3 } };
    raw2.nodes[3].onTrue = "call";
    const sys = validated(raw2);
    const pres = validatePresentation(sys, { subprocesses: [{ id: "g", label: "G", nodes: ["call", "bump", "check"] }] });
    expect(pres.problems).toEqual([]);
    const overlay = mapExecution(simulate(raw2, { input: { name: "x" } }));
    const p = presentOverlay(overlay, presentGraph(buildGraph(sys), pres.subprocesses, new Set(["g"])));
    // call, bump, check run three times (steps 2–10); the loop exits to "done" at step 11.
    expect(p.stepsByNode.get("g")).toEqual([2, 3, 4, 5, 6, 7, 8, 9, 10]);
    expect(p.stepsByNode.get("done")).toEqual([11]);
  });
});
