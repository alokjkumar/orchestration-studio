/**
 * Presenter view: outcome nodes that share a business `result` are drawn as one terminal
 * (e.g. every "rejected" outcome becomes one "rejected" node). Display only. The
 * definition keeps one outcome node per result and reason, Workspace mode shows them
 * all, and the trace still names the outcome node that was reached.
 *
 * Pure graph transformation over a presented graph: no evaluation of its own. Each
 * merged node lists the outcomes it stands for (with their reasons), every incoming edge
 * keeps its own label and gains the reason of the outcome it originally reached, and
 * `ownerOf` maps each original outcome to the merged node, so presentOverlay() lifts a
 * run onto the merged view exactly as it lifts one onto collapsed subprocesses.
 */
import type { MergedOutcome, PresentedEdge, PresentedGraph, PresentedNode, SubprocessNode } from "./collapse";

type StepNode = Exclude<PresentedNode, SubprocessNode>;

/** The presented id of the merged node for a result. ":" never occurs in a node id. */
export function mergedOutcomeId(result: string): string {
  return `outcome:${result}`;
}

export function mergeOutcomes(graph: PresentedGraph): PresentedGraph {
  // Group outcome nodes by result; only results with two or more outcomes are merged.
  const byResult = new Map<string, StepNode[]>();
  for (const node of graph.nodes) {
    if (node.nodeType !== "outcome") continue;
    const step = node as StepNode;
    if (step.result === undefined) continue;
    byResult.set(step.result, [...(byResult.get(step.result) ?? []), step]);
  }
  const mergedInto = new Map<string, string>();
  const reasonOf = new Map<string, string | undefined>();
  for (const [result, outcomes] of byResult) {
    if (outcomes.length < 2) continue;
    for (const o of outcomes) {
      mergedInto.set(o.id, mergedOutcomeId(result));
      reasonOf.set(o.id, readableReason(o.reason));
    }
  }
  if (mergedInto.size === 0) return graph;

  // Nodes: each merged terminal takes the place of the first outcome with its result.
  const nodes: PresentedNode[] = [];
  const emitted = new Set<string>();
  for (const node of graph.nodes) {
    const target = mergedInto.get(node.id);
    if (!target) {
      nodes.push(node);
      continue;
    }
    if (emitted.has(target)) continue;
    emitted.add(target);
    const first = node as StepNode;
    const outcomes = byResult.get(first.result!)!;
    const members: MergedOutcome[] = outcomes.map((o) => ({ id: o.id, label: o.label, ...(reasonOf.get(o.id) ? { reason: reasonOf.get(o.id) } : {}) }));
    const sameComponent = outcomes.every((o) => o.component?.id === first.component?.id);
    nodes.push({
      id: target,
      nodeType: "outcome",
      label: first.result!,
      component: sameComponent ? first.component : null,
      result: first.result,
      unreachable: outcomes.every((o) => o.unreachable),
      merged: members,
    });
  }

  // Edges: re-target, recording the reason; edges that now coincide (a subprocess's exits to
  // two outcomes with the same result) become one edge standing for both.
  const edges: PresentedEdge[] = [];
  const byId = new Map<string, PresentedEdge & { ownLabel: string | null }>();
  for (const edge of graph.edges) {
    const target = mergedInto.get(edge.target);
    if (!target) {
      edges.push(edge);
      continue;
    }
    const reason = reasonOf.get(edge.target);
    const id = edge.id.slice(0, edge.id.length - edge.target.length) + target;
    const existing = byId.get(id);
    if (existing) {
      existing.underlying = [...existing.underlying, ...edge.underlying];
      existing.reasons = [...new Set([...(existing.reasons ?? []), ...(reason ? [reason] : [])])];
      existing.label = withReasons(existing.ownLabel, existing.reasons);
      continue;
    }
    const reasons = reason ? [reason] : [];
    const merged: PresentedEdge & { ownLabel: string | null } = {
      ...edge,
      id,
      target,
      ownLabel: edge.label,
      label: withReasons(edge.label, reasons),
      labelKind: edge.labelKind ?? (reasons.length > 0 ? "branch" : null),
      ...(reasons.length > 0 ? { reasons } : {}),
    };
    byId.set(id, merged);
    edges.push(merged);
  }
  for (const edge of byId.values()) delete (edge as { ownLabel?: unknown }).ownLabel;

  const ownerOf = new Map(graph.ownerOf);
  for (const [original, owner] of ownerOf) {
    const target = mergedInto.get(owner);
    if (target) ownerOf.set(original, target);
  }
  return { ...graph, nodes, edges, ownerOf };
}

/**
 * An edge's own label (branch or exit) when it has one: the merged terminal already lists
 * every reason, so repeating them on each arrow only crowds the diagram. An unlabelled
 * edge shows the reason(s) it leads to instead. The reasons stay on the edge (`reasons`).
 */
function withReasons(label: string | null, reasons: string[]): string | null {
  if (label || reasons.length === 0) return label;
  return reasons.join(" / ");
}

/** A literal reason as plain text ("insufficient_funds"); a reference stays as its path. */
function readableReason(reason: string | undefined): string | undefined {
  if (reason === undefined) return undefined;
  if (reason.startsWith('"') && reason.endsWith('"')) {
    try {
      return JSON.parse(reason) as string;
    } catch {
      return reason;
    }
  }
  return reason;
}
