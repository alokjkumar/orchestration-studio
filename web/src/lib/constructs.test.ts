/**
 * Interface tests against the frozen modelling-constructs fixture: N-way decisions,
 * a retried service node, computed values and an outcome set draw and map correctly.
 */
import { describe, expect, it } from "vitest";
import { simulate } from "../../../engine/simulator";
import { presentGraph, presentOverlay } from "./collapse";
import { mapExecution } from "./execution";
import { buildGraph } from "./graph";
import { layoutGraph } from "./layout";
import { layoutSwimlanes } from "./swimlanes";
import { modellingConstructsRaw, validated } from "./test-fixtures";

const raw = modellingConstructsRaw();
const graph = buildGraph(validated(raw));
const scenarios: Array<[string, object]> = [
  ["default", {}],
  ["large order", { input: { quantity: 60 } }],
  ["retried then in stock", { mocks: { checkStock: [{ status: "timeout" }, { status: "in_stock", available: 5, warehouse: "south" }] } }],
  ["retries exhausted", { mocks: { checkStock: [{ status: "timeout" }, { status: "timeout" }, { status: "timeout" }] } }],
  ["no warehouse", { mocks: { checkStock: { status: "in_stock", available: 5 } } }],
  ["declined", { mocks: { chargeCard: { status: "declined", declineReason: "card_expired" } } }],
];

describe("modelling-constructs fixture in the interface", () => {
  it("summarises every construct on its node", () => {
    const byId = (id: string) => graph.nodes.find((n) => n.id === id)!;
    expect(byId("check-stock").retry?.text).toBe("↻ up to 3 attempts on unavailable, timeout");
    expect(byId("route-stock").condition).toBe("match responses.checkStock.status");
    expect(byId("check-available").condition).toBe("responses.checkStock.available ≥ input.quantity and responses.checkStock.available > 0");
    expect(byId("reserve-stock")).toMatchObject({ writes: ["reserved", "stockLeft"], computation: "stockLeft = responses.checkStock.available − input.quantity" });
    expect(byId("fulfilled")).toMatchObject({ writes: ["charged"], computation: "charged = input.total + input.shippingFee" });
  });

  it("labels every branch from the definition", () => {
    const labels = (id: string) => graph.edges.filter((e) => e.source === id).map((e) => e.label);
    expect(labels("validate-order")).toEqual(["Invalid quantity", "Large order", "Standard order"]);
    expect(labels("route-warehouse")).toEqual(["Assigned", "No warehouse assigned"]);
    expect(labels("route-decline")).toEqual(["insufficient_funds", "card_expired"]);
  });

  it("lays out as a flow and as swimlanes in both directions", () => {
    const presented = presentGraph(graph, [], new Set());
    for (const dir of ["LR", "TB"] as const) {
      expect(layoutGraph(graph, dir).nodes).toHaveLength(graph.nodes.length);
      expect(layoutSwimlanes(presented, dir).nodes).toHaveLength(graph.nodes.length);
    }
  });

  it.each(scenarios)("maps the %s run onto the graph", (_name, scenario) => {
    const result = simulate(raw, scenario);
    expect(result.status).toBe("completed");
    const overlay = mapExecution(result);
    const ids = new Set(graph.edges.map((e) => e.id));
    for (const id of overlay.executedEdges) expect(ids.has(id), id).toBe(true);
    const presented = presentGraph(graph, [], new Set());
    const lifted = presentOverlay(overlay, presented);
    for (const id of lifted.executedEdges) expect(presented.edges.some((e) => e.id === id), id).toBe(true);
  });
});
