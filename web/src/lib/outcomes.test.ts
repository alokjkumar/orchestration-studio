/**
 * Presenter: merging outcomes by result. Display only: the trace, the definition and
 * Workspace mode keep every outcome; the merged view keeps the reached reason and path.
 */
import { describe, expect, it } from "vitest";
import { simulate } from "../../../engine/simulator";
import { presentGraph, presentOverlay, presentedSubgraph } from "./collapse";
import { mapExecution } from "./execution";
import { buildGraph } from "./graph";
import { layoutGraph } from "./layout";
import { mergeOutcomes, mergedOutcomeId } from "./outcomes";
import { layoutSwimlanes } from "./swimlanes";
import { modellingConstructsRaw, referenceRaw, validated } from "./test-fixtures";

const raw = modellingConstructsRaw();
const graph = buildGraph(validated(raw));
const unmerged = presentGraph(graph, [], new Set());
const merged = mergeOutcomes(unmerged);

describe("mergeOutcomes", () => {
  it("draws one terminal per result that has several outcomes, listing their reasons", () => {
    const terminals = merged.nodes.filter((n) => n.nodeType === "outcome").map((n) => [n.id, n.label, "merged" in n ? n.merged?.map((m) => m.reason) : undefined]);
    expect(terminals).toEqual([
      ["fulfilled", "Order fulfilled", undefined], // the only "fulfilled": left as it is
      ["outcome:rejected", "rejected", ["invalid_quantity", "out_of_stock", "insufficient_funds", "card_expired"]],
      ["outcome:review", "review", ["large_order", "no_warehouse"]],
      ["outcome:failed", "failed", ["inventory_unavailable", "payment_timeout"]],
    ]);
    expect(merged.nodes.filter((n) => n.nodeType !== "outcome")).toEqual(unmerged.nodes.filter((n) => n.nodeType !== "outcome"));
  });

  it("keeps each incoming edge's own label alone and records the reason it leads to", () => {
    const into = (target: string) => merged.edges.filter((e) => e.target === target).map((e) => [e.source, e.label, e.reasons, e.underlying]);
    expect(into(mergedOutcomeId("rejected"))).toEqual([
      ["validate-order", "Invalid quantity", ["invalid_quantity"], ["validate-order:rule-0:rejected-invalid-quantity"]],
      ["route-stock", "Out of stock", ["out_of_stock"], ["route-stock:case-1:rejected-out-of-stock"]],
      ["check-available", "false", ["out_of_stock"], ["check-available:onFalse:rejected-out-of-stock"]],
      ["route-decline", "insufficient_funds", ["insufficient_funds"], ["route-decline:case-0:rejected-insufficient-funds"]],
      ["route-decline", "card_expired", ["card_expired"], ["route-decline:case-1:rejected-card-expired"]],
    ]);
    // Every original edge is represented exactly once.
    const represented = merged.edges.flatMap((e) => e.underlying).sort();
    expect(represented).toEqual(graph.edges.map((e) => e.id).sort());
    expect(new Set(merged.edges.map((e) => e.id)).size).toBe(merged.edges.length);
  });

  it("labels an edge that has no label of its own with the reason it leads to", () => {
    const raw = {
      id: "unlabelled",
      name: "Unlabelled",
      components: [{ id: "svc", label: "Service" }],
      operations: [],
      input: { n: { type: "integer", label: "N", default: 1 } },
      initialState: { seen: 0 },
      nodes: [
        { id: "start", type: "trigger", label: "Start", next: "check" },
        { id: "check", type: "decision", label: "N positive?", condition: { left: { ref: "input.n" }, op: "gt", right: { value: 0 } }, onTrue: "record", onFalse: "rejected-negative" },
        { id: "record", type: "stateUpdate", label: "Record", set: { seen: { ref: "input.n" } }, next: "rejected-recorded" },
        { id: "rejected-negative", type: "outcome", label: "Negative", result: "rejected", reason: { value: "negative" } },
        { id: "rejected-recorded", type: "outcome", label: "Recorded", result: "rejected", reason: { value: "recorded" } },
      ],
    };
    const g = mergeOutcomes(presentGraph(buildGraph(validated(raw)), [], new Set()));
    const into = g.edges.filter((e) => e.target === mergedOutcomeId("rejected")).map((e) => [e.source, e.label, e.reasons]);
    expect(into).toEqual([
      ["check", "false", ["negative"]],
      ["record", "recorded", ["recorded"]],
    ]);
  });

  it("leaves a graph with one outcome per result unchanged", () => {
    const reference = presentGraph(buildGraph(validated(referenceRaw())), [], new Set());
    expect(mergeOutcomes(reference)).toBe(reference);
  });

  it("merges coinciding exits of a collapsed subprocess into one edge standing for both", () => {
    const sp = [{ id: "payment", label: "Take payment", nodes: ["charge-card", "route-charge", "route-decline"], entry: "charge-card", component: "orders", exits: [] }];
    const collapsed = mergeOutcomes(presentGraph(graph, sp as never, new Set(["payment"])));
    const exit = collapsed.edges.filter((e) => e.source === "payment" && e.target === mergedOutcomeId("rejected"));
    expect(exit).toHaveLength(1);
    expect(exit[0]!.underlying.sort()).toEqual(["route-decline:case-0:rejected-insufficient-funds", "route-decline:case-1:rejected-card-expired"]);
    expect(exit[0]!.reasons).toEqual(["insufficient_funds", "card_expired"]);
  });

  describe("runs on the merged view", () => {
    const runs: Array<[string, object, string, string]> = [
      ["insufficient funds", { mocks: { chargeCard: { status: "declined", declineReason: "insufficient_funds" } } }, "rejected-insufficient-funds", "route-decline:case-0:rejected-insufficient-funds"],
      ["out of stock", { mocks: { checkStock: { status: "in_stock", available: 1 } } }, "rejected-out-of-stock", "check-available:onFalse:rejected-out-of-stock"],
      ["no warehouse", { mocks: { checkStock: { status: "in_stock", available: 5 } } }, "review-no-warehouse", "route-warehouse:case-1:review-no-warehouse"],
    ];

    it.each(runs)("keeps the reached reason and path for %s", (_name, scenario, outcomeId, lastEdge) => {
      const result = simulate(raw, scenario);
      const overlay = mapExecution(result);
      const lifted = presentOverlay(overlay, merged);
      // The trace still names the original outcome; the overlay lifts it onto the terminal.
      expect(result.status === "completed" && result.outcome.nodeId).toBe(outcomeId);
      expect(overlay.outcomeNodeId).toBe(outcomeId);
      const terminal = merged.ownerOf.get(outcomeId)!;
      expect(lifted.outcomeNodeId).toBe(terminal);
      const node = merged.nodes.find((n) => n.id === terminal)!;
      expect("merged" in node && node.merged?.some((m) => m.id === outcomeId)).toBe(true);
      // The edge actually taken is highlighted, not its siblings into the same terminal.
      const taken = merged.edges.filter((e) => lifted.executedEdges.has(e.id) && e.target === terminal);
      expect(taken.map((e) => e.underlying)).toEqual([[lastEdge]]);
      for (const id of lifted.executedEdges) expect(merged.edges.some((e) => e.id === id), id).toBe(true);
      for (const id of lifted.pathNodes) expect(merged.nodes.some((n) => n.id === id), id).toBe(true);
      // The executed-path view keeps the terminal and the edge into it.
      const path = presentedSubgraph(merged, lifted.pathNodes, lifted.executedEdges);
      expect(path.nodes.map((n) => n.id)).toContain(terminal);
      expect(path.edges.some((e) => e.target === terminal)).toBe(true);
    });
  });

  it("lays out as a flow and as swimlanes in both directions", () => {
    for (const dir of ["LR", "TB"] as const) {
      expect(layoutGraph(merged, dir).nodes).toHaveLength(merged.nodes.length);
      expect(layoutSwimlanes(merged, dir).nodes).toHaveLength(merged.nodes.length);
    }
  });
});
