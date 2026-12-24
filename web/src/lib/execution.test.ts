import { describe, expect, it } from "vitest";
import { simulate } from "../../../engine/simulator";
import { buildGraph, edgeId } from "./graph";
import { mapExecution } from "./execution";
import { referenceRaw, sameTargetSystem, validated } from "./test-fixtures";

const raw = referenceRaw();
const graph = buildGraph(validated(raw));
const edgeIds = new Set(graph.edges.map((e) => e.id));
const nodeIds = new Set(graph.nodes.map((n) => n.id));

describe("mapExecution", () => {
  it("maps a completed run onto nodes, steps and selected edges", () => {
    const result = simulate(raw, {});
    const overlay = mapExecution(result);
    expect(result.status).toBe("completed");
    expect(overlay.outcomeNodeId).toBe("accepted");
    expect(overlay.errorNodeId).toBeNull();
    expect(overlay.stepsByNode.get("receive-transaction")).toEqual([1]);
    expect(overlay.executedEdges.has(edgeId("check-funds", "onTrue", "screen-compliance"))).toBe(true);
    expect(overlay.executedEdges.has(edgeId("check-funds", "onFalse", "reject-insufficient-funds"))).toBe(false);
    expect(overlay.executedEdges.size).toBe(result.trace.length - 1);
  });

  it("maps a rejection path and leaves untaken nodes out", () => {
    const overlay = mapExecution(simulate(raw, { mocks: { screenTransaction: { status: "failed" } } }));
    expect(overlay.outcomeNodeId).toBe("rejected");
    expect(overlay.pathNodes.has("reserve-funds")).toBe(false);
    expect(overlay.executedEdges.has(edgeId("check-compliance-passed", "onFalse", "reject-compliance-failed"))).toBe(true);
  });

  it("marks the node where an engine error occurred", () => {
    const broken = referenceRaw();
    broken.nodes.find((n: any) => n.id === "record-balance").set.availableBalance = { ref: "responses.reserveFunds.reservationId" }; // not called yet
    const result = simulate(broken, {});
    const overlay = mapExecution(result);
    expect(result.status).toBe("error");
    expect(overlay.errorNodeId).toBe("record-balance");
    expect(overlay.outcomeNodeId).toBeNull();
    expect(overlay.pathNodes.has("record-balance")).toBe(true);
    expect(overlay.stepsByNode.has("record-balance")).toBe(false);
  });

  it("records several steps for a node visited repeatedly", () => {
    const loop = {
      id: "loop",
      name: "Loop",
      initialState: { counter: 0 },
      nodes: [
        { id: "start", type: "trigger", label: "Start", next: "inc" },
        { id: "inc", type: "action", label: "Inc", action: "add", args: [{ ref: "state.counter" }, { value: 1 }], assignTo: "counter", next: "more" },
        { id: "more", type: "decision", label: "More?", condition: { left: { ref: "state.counter" }, op: "lt", right: { value: 3 } }, onTrue: "inc", onFalse: "end" },
        { id: "end", type: "outcome", label: "End", result: "done" },
      ],
    };
    const overlay = mapExecution(simulate(loop, {}));
    expect(overlay.stepsByNode.get("inc")).toEqual([2, 4, 6]);
    expect(overlay.executedEdges.has(edgeId("more", "onTrue", "inc"))).toBe(true);
    expect(overlay.executedEdges.has(edgeId("more", "onFalse", "end"))).toBe(true);
  });

  it("selects the right branch when both branches share a target", () => {
    const def = sameTargetSystem();
    const truthy = mapExecution(simulate(def, { input: { n: 1, name: "a" } }));
    const falsy = mapExecution(simulate(def, { input: { n: 0, name: "a" } }));
    expect([...truthy.executedEdges]).toContain(edgeId("check", "onTrue", "done"));
    expect([...falsy.executedEdges]).toContain(edgeId("check", "onFalse", "done"));
  });

  it("only produces ids that exist in the graph", () => {
    for (const mocks of [{}, { getBalance: { availableBalance: 1 } }, { reserveFunds: { status: "failed" } }]) {
      const overlay = mapExecution(simulate(raw, { mocks }));
      for (const id of overlay.executedEdges) expect(edgeIds.has(id), id).toBe(true);
      for (const id of overlay.pathNodes) expect(nodeIds.has(id), id).toBe(true);
    }
  });
});
