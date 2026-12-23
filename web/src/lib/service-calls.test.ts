/**
 * Repeated service calls in the interface: three distinct counts, never mixed.
 * - operation-level: the trace's run-wide `invocation` (selects mock sequence entries);
 * - node-level: how many times one node ran;
 * - call-level: the runs of the service nodes behind one stub or subprocess call.
 * Uses the frozen service-interactions fixture, where two nodes call operation "submit".
 */
import { describe, expect, it } from "vitest";
import { simulate } from "../../../engine/simulator";
import type { SimulationResult } from "../../../engine/types";
import { callExecuted, callsOf, presentGraph, presentOverlay } from "./collapse";
import { describeResponseSource, mapExecution, nodeRunCount, operationCallCounts, serviceNodesRunCount } from "./execution";
import { buildGraph } from "./graph";
import { validatePresentation } from "./presentation";
import { layoutSwimlanes } from "./swimlanes";
import { serviceInteractionsPresentation, serviceInteractionsRaw, validated } from "./test-fixtures";

const raw = serviceInteractionsRaw();
const system = validated(raw);
const graph = buildGraph(system);
const presentation = validatePresentation(system, serviceInteractionsPresentation());

// submit: call 1 from submit-request, calls 2 and 3 from resubmit-request.
const result = simulate(raw, { mocks: { submit: [{ status: "timeout" }, { status: "timeout" }, { status: "accepted", receiptId: "r-3" }] } });
const overlay = mapExecution(result);

function serviceEntries(r: SimulationResult) {
  return r.trace.flatMap((e) => (e.nodeType === "service" ? [e] : []));
}

describe("call counts", () => {
  it("the run completes after three submit calls from two nodes", () => {
    expect(result.status === "completed" && result.outcome.result).toBe("completed");
    expect(serviceEntries(result).filter((e) => e.operation.id === "submit").map((e) => [e.nodeId, e.invocation])).toEqual([
      ["submit-request", 1],
      ["resubmit-request", 2],
      ["resubmit-request", 3],
    ]);
  });

  it("separates operation-level totals from node-level counts", () => {
    expect(operationCallCounts(result).get("submit")).toBe(3);
    expect(nodeRunCount(overlay, "submit-request")).toBe(1);
    expect(nodeRunCount(overlay, "resubmit-request")).toBe(2);
    expect(nodeRunCount(overlay, "lookup-subject")).toBe(1);
  });

  it("gives each node's swimlane stub only that node's calls", () => {
    const laid = layoutSwimlanes(presentGraph(graph, presentation.subprocesses, new Set()), "TB");
    const stub = (caller: string) => laid.stubs.find((s) => s.callerId === caller && s.call.operationId === "submit")!;
    expect(laid.stubs.filter((s) => s.call.operationId === "submit")).toHaveLength(2);
    expect(serviceNodesRunCount(overlay, stub("submit-request").call.serviceNodeIds)).toBe(1);
    expect(serviceNodesRunCount(overlay, stub("resubmit-request").call.serviceNodeIds)).toBe(2);
    expect(stub("submit-request").lane).toBe("submit-service");
    expect(callExecuted(stub("resubmit-request").call, overlay)).toBe(true);
  });

  it("derives a collapsed subprocess's call count from its executed member service nodes", () => {
    expect(presentation.problems).toEqual([]);
    const presented = presentGraph(graph, presentation.subprocesses, new Set(["submit-with-retries"]));
    const sub = presented.nodes.find((n) => n.id === "submit-with-retries")!;
    const [call] = callsOf(sub);
    expect(call).toMatchObject({ operationId: "submit", serviceNodeIds: ["submit-request", "resubmit-request"] });
    expect(serviceNodesRunCount(overlay, call!.serviceNodeIds)).toBe(3);

    const laid = layoutSwimlanes(presented, "LR");
    const stubs = laid.stubs.filter((s) => s.call.operationId === "submit");
    expect(stubs.map((s) => s.callerId)).toEqual(["submit-with-retries"]);
    // The subprocess node's own lifted steps include its non-service members too: they are
    // node visits, not calls, and must not be used as the call count.
    expect(presentOverlay(overlay, presented).stepsByNode.get("submit-with-retries")!.length).toBeGreaterThan(3);
  });

  it("does not attribute another node's calls when one node did not run", () => {
    const once = simulate(raw, {});
    const o = mapExecution(once);
    expect(operationCallCounts(once).get("submit")).toBe(1);
    expect(nodeRunCount(o, "resubmit-request")).toBe(0);
    expect(nodeRunCount(o, "submit-request")).toBe(1);
  });

  it("maps every repeated call onto the workflow", () => {
    expect(overlay.stepsByNode.get("resubmit-request")).toEqual(
      serviceEntries(result)
        .filter((e) => e.nodeId === "resubmit-request")
        .map((e) => e.step),
    );
    // The retry loop's edges are all marked executed.
    expect(overlay.executedEdges.has("check-submit-attempts-left:onTrue:count-resubmit-attempt")).toBe(true);
    expect(overlay.executedEdges.has("resubmit-request:next:check-submit-readable")).toBe(true);
  });
});

describe("describeResponseSource", () => {
  it("names default, fixed and sequence responses", () => {
    const [lookup, firstSubmit] = serviceEntries(result);
    expect(describeResponseSource(lookup!)).toBe("default response");
    expect(describeResponseSource(firstSubmit!)).toBe("sequence response 1 of 3");
    const fixed = serviceEntries(simulate(raw, { mocks: { lookup: { status: "found", token: "t" } } }))[0]!;
    expect(describeResponseSource(fixed)).toBe("fixed scenario response");
  });
});
