import { describe, expect, it } from "vitest";
import { nodeTransitions } from "../../../engine/schema";
import { simulate } from "../../../engine/simulator";
import { mapExecution } from "./execution";
import { buildGraph, edgeId, nodeBranches, subgraph } from "./graph";
import { estimateNodeHeight, layoutGraph } from "./layout";
import { multiWaySystem, referenceRaw, sameTargetSystem, validated } from "./test-fixtures";

const reference = validated(referenceRaw());

describe("buildGraph", () => {
  const graph = buildGraph(reference);

  it("creates one graph node per definition node, covering every node type", () => {
    expect(graph.nodes.map((n) => n.id)).toEqual(reference.nodes.map((n) => n.id));
    expect(new Set(graph.nodes.map((n) => n.nodeType))).toEqual(
      new Set(["trigger", "service", "decision", "action", "stateUpdate", "outcome"]),
    );
  });

  it("creates exactly the engine's transitions as edges", () => {
    const expected = reference.nodes.flatMap((n) => nodeTransitions(n).map((to) => `${n.id}->${to}`));
    expect(graph.edges.map((e) => `${e.source}->${e.target}`).sort()).toEqual(expected.sort());
  });

  it("pairs targets with branch names that match the engine for every node", () => {
    for (const node of reference.nodes) {
      expect(nodeBranches(node).map((b) => b.to)).toEqual(nodeTransitions(node));
    }
  });

  it("labels decision branches true/false and leaves next unlabelled", () => {
    const decision = graph.edges.filter((e) => e.source === "check-funds");
    expect(decision.map((e) => [e.via, e.label, e.target])).toEqual([
      ["onTrue", "true", "screen-compliance"],
      ["onFalse", "false", "reject-insufficient-funds"],
    ]);
    expect(graph.edges.find((e) => e.source === "get-balance")?.label).toBeNull();
  });

  it("assigns owning and target components with stable colour indexes", () => {
    expect(graph.components.map((c) => [c.id, c.colorIndex])).toEqual([
      ["transaction-service", 0],
      ["ledger", 1],
      ["compliance", 2],
    ]);
    const service = graph.nodes.find((n) => n.id === "get-balance")!;
    expect(service.component?.id).toBe("transaction-service");
    expect(service.target).toEqual({ id: "ledger", label: "Ledger", colorIndex: 1 });
    expect(service.operation).toEqual({ id: "getBalance", label: expect.any(String) });
  });

  it("summarises conditions, computations, writes and outcomes", () => {
    const byId = (id: string) => graph.nodes.find((n) => n.id === id)!;
    expect(byId("check-funds").condition).toBe("state.availableBalance ≥ input.amount");
    expect(byId("check-currency").condition).toBe('input.currency in ["GBP","EUR","USD"]');
    expect(byId("calculate-remaining-balance").computation).toBe(
      "availableBalance = subtract(state.availableBalance, input.amount)",
    );
    expect(byId("mark-accepted").writes).toEqual(expect.arrayContaining(["reservedAmount", "status"]));
    expect(byId("rejected")).toMatchObject({ result: "rejected", reason: "state.rejectionReason" });
  });

  it("marks unreachable nodes from validation warnings", () => {
    const g = buildGraph(reference, [{ code: "UNREACHABLE_NODE", nodeId: "accepted", message: "" }]);
    expect(g.nodes.find((n) => n.id === "accepted")?.unreachable).toBe(true);
    expect(g.nodes.filter((n) => n.unreachable)).toHaveLength(1);
  });

  it("keeps distinct edges when both branches reach the same node", () => {
    const g = buildGraph(validated(sameTargetSystem()));
    const fromCheck = g.edges.filter((e) => e.source === "check");
    expect(fromCheck.map((e) => e.id)).toEqual([edgeId("check", "onTrue", "done"), edgeId("check", "onFalse", "done")]);
    expect(new Set(fromCheck.map((e) => e.id)).size).toBe(2);
  });

  it("filters to a subgraph", () => {
    const sub = subgraph(graph, new Set(["receive-transaction", "check-amount"]), new Set([edgeId("receive-transaction", "next", "check-amount")]));
    expect(sub.nodes).toHaveLength(2);
    expect(sub.edges).toHaveLength(1);
  });
});

describe("layoutGraph", () => {
  const graph = buildGraph(reference);

  it.each(["LR", "TB"] as const)("positions every node and routes every edge (%s)", (direction) => {
    const laid = layoutGraph(graph, direction);
    expect(laid.nodes).toHaveLength(graph.nodes.length);
    for (const n of laid.nodes) {
      expect(Number.isFinite(n.x) && Number.isFinite(n.y)).toBe(true);
      expect(n.height).toBeGreaterThanOrEqual(estimateNodeHeight(n) - 0.5);
    }
    for (const e of laid.edges) expect(e.points.length).toBeGreaterThanOrEqual(2);
    expect(laid.edges.filter((e) => e.label).every((e) => e.labelPosition !== null)).toBe(true);
  });

  it("lays out the main flow along the chosen axis", () => {
    const at = (dir: "LR" | "TB", id: string) => layoutGraph(graph, dir).nodes.find((n) => n.id === id)!;
    expect(at("LR", "check-amount").x).toBeGreaterThan(at("LR", "receive-transaction").x);
    expect(at("TB", "check-amount").y).toBeGreaterThan(at("TB", "receive-transaction").y);
  });

  it("gives parallel branches to the same node separate label positions", () => {
    const laid = layoutGraph(buildGraph(validated(sameTargetSystem())), "LR");
    const [a, b] = laid.edges.filter((e) => e.source === "check");
    expect(a!.labelPosition).not.toEqual(b!.labelPosition);
  });

  it("needs no coordinates in the definition", () => {
    const raw = referenceRaw();
    expect(JSON.stringify(raw)).not.toMatch(/"(x|y|position)"\s*:/);
  });
});

describe("multi-way decisions", () => {
  const graph = buildGraph(validated(multiWaySystem()));
  const from = (id: string) => graph.edges.filter((e) => e.source === id).map((e) => [e.id, e.via, e.index, e.label, e.target]);

  it("draws one labelled edge per case, with unique ids when cases share a target", () => {
    expect(from("route")).toEqual([
      ["route:case-0:assess", "case", 0, "Found", "assess"],
      ["route:case-1:failed", "case", 1, "missing", "failed"],
      ["route:case-2:failed", "case", 2, "unavailable / timeout", "failed"],
    ]);
    expect(graph.nodes.find((n) => n.id === "route")?.condition).toBe("match responses.lookup.status");
  });

  it("labels rules with their label, or else their condition, and otherwise", () => {
    expect(from("assess")).toEqual([
      ["assess:rule-0:failed", "rule", 0, "responses.lookup.score ≥ 80 and input.amount > 0", "failed"],
      ["assess:rule-1:done", "rule", 1, "Large", "done"],
      ["assess:otherwise:done", "otherwise", undefined, "otherwise", "done"],
    ]);
  });

  it("maps every executed transition onto an edge of the graph", () => {
    const ids = new Set(graph.edges.map((e) => e.id));
    for (const mocks of [{}, { lookup: { status: "timeout" } }, { lookup: { status: "found", score: 90 } }]) {
      const overlay = mapExecution(simulate(multiWaySystem(), { mocks }));
      expect(overlay.executedEdges.size).toBeGreaterThan(0);
      for (const id of overlay.executedEdges) expect(ids.has(id), id).toBe(true);
    }
    const timeout = mapExecution(simulate(multiWaySystem(), { mocks: { lookup: { status: "timeout" } } }));
    expect(timeout.executedEdges.has("route:case-2:failed")).toBe(true);
    expect(timeout.executedEdges.has("route:case-1:failed")).toBe(false);
  });
});

describe("retried service nodes", () => {
  const raw = multiWaySystem();
  raw.nodes[1].retry = { on: ["unavailable", "timeout"], maxAttempts: 3 };
  const graph = buildGraph(validated(raw));

  it("shows the policy as a badge on the node, with no self-edge", () => {
    expect(graph.nodes.find((n) => n.id === "call")?.retry).toEqual({ maxAttempts: 3, on: ["unavailable", "timeout"], text: "↻ up to 3 attempts on unavailable, timeout" });
    expect(graph.edges.some((e) => e.source === e.target)).toBe(false);
  });

  it("maps attempts onto the node, never onto an edge", () => {
    const overlay = mapExecution(simulate(raw, { mocks: { lookup: [{ status: "timeout" }, { status: "unavailable" }, { status: "found", score: 1 }] } }));
    const ids = new Set(graph.edges.map((e) => e.id));
    for (const id of overlay.executedEdges) expect(ids.has(id), id).toBe(true);
    expect(overlay.stepsByNode.get("call")).toEqual([2, 3, 4]);
    expect(overlay.attemptsByNode.get("call")).toEqual([
      { step: 2, attempt: 1, maxAttempts: 3, exhausted: false, status: "timeout" },
      { step: 3, attempt: 2, maxAttempts: 3, exhausted: false, status: "unavailable" },
      { step: 4, attempt: 3, maxAttempts: 3, exhausted: false, status: "found" },
    ]);
  });
});
