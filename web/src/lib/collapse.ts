/**
 * Presents a workflow graph with some subprocesses collapsed into single business-level
 * nodes. Pure graph transformation over buildGraph()'s edges, which come from the
 * engine's nodeTransitions(): no transition logic of its own, no re-evaluation.
 *
 * Every original edge is either internal to one collapsed subprocess (hidden) or
 * represented by exactly one presented edge, whose `underlying` lists the original
 * edge ids it stands for. With nothing collapsed, the presented graph is identical
 * to the original.
 */
import type { ExecutionOverlay, Resumption } from "./execution";
import { edgeId, type ComponentInfo, type GraphEdge, type GraphNode, type WorkflowGraph } from "./graph";
import type { Subprocess } from "./presentation";

/** A service operation called from a presented node. */
export interface CallRef {
  operationId: string;
  operationLabel: string;
  target: ComponentInfo | null;
  /** The original service nodes that make this call (several inside a subprocess). */
  serviceNodeIds: string[];
}

export interface SubprocessNode {
  id: string;
  nodeType: "subprocess";
  label: string;
  description?: string;
  component: ComponentInfo | null;
  members: string[];
  entry: string;
  calls: CallRef[];
  unreachable: boolean;
}

/** One outcome a merged Presenter terminal stands for (see outcomes.ts). */
export interface MergedOutcome {
  id: string;
  label: string;
  reason?: string;
}

export type PresentedNode =
  | (GraphNode & {
      /** Expanded subprocess this node belongs to. */
      frame?: string;
      /** Presenter only: the outcomes (same result) this terminal stands for. */
      merged?: MergedOutcome[];
    })
  | SubprocessNode;

export type PresentedEdgeKind = "edge" | "entry" | "exit";

export interface PresentedEdge extends GraphEdge {
  kind: PresentedEdgeKind;
  /** "branch": a decision's true/false label; "exit": a label from presentation.json. */
  labelKind: "branch" | "exit" | null;
  /** Original edge ids this edge stands for. */
  underlying: string[];
  /** Presenter, merged outcomes only: the reason(s) of the outcome(s) this edge originally reached. */
  reasons?: string[];
}

/** An expanded, valid subprocess: drawn as a frame around its members. */
export interface Frame {
  id: string;
  label: string;
  description?: string;
  members: string[];
  entry: string;
}

export interface PresentedGraph {
  nodes: PresentedNode[];
  edges: PresentedEdge[];
  components: ComponentInfo[];
  frames: Frame[];
  /** Original node id → presented node id (itself, or its collapsed subprocess). */
  ownerOf: Map<string, string>;
}

export function isSubprocess(node: PresentedNode): node is SubprocessNode {
  return node.nodeType === "subprocess";
}

export function presentGraph(graph: WorkflowGraph, subprocesses: readonly Subprocess[], collapsed: ReadonlySet<string>): PresentedGraph {
  const byId = new Map(graph.nodes.map((n) => [n.id, n]));
  const ownerOf = new Map(graph.nodes.map((n) => [n.id, n.id]));
  const groupOf = new Map<string, Subprocess>();
  const frameOf = new Map<string, string>();
  const frames: Frame[] = [];

  for (const sp of subprocesses) {
    if (collapsed.has(sp.id)) {
      for (const id of sp.nodes) {
        ownerOf.set(id, sp.id);
        groupOf.set(id, sp);
      }
    } else {
      frames.push({ id: sp.id, label: sp.label, description: sp.description, members: [...sp.nodes], entry: sp.entry });
      for (const id of sp.nodes) frameOf.set(id, sp.id);
    }
  }

  // Nodes, in definition order; a collapsed subprocess takes its first member's place.
  const emitted = new Set<string>();
  const nodes: PresentedNode[] = [];
  for (const node of graph.nodes) {
    const sp = groupOf.get(node.id);
    if (!sp) {
      const frame = frameOf.get(node.id);
      nodes.push(frame ? { ...node, frame } : node);
      continue;
    }
    if (emitted.has(sp.id)) continue;
    emitted.add(sp.id);
    nodes.push(subprocessNode(sp, byId, graph.components));
  }

  const edges: PresentedEdge[] = [];
  const exits = new Map<string, PresentedEdge>();
  for (const e of graph.edges) {
    const source = ownerOf.get(e.source)!;
    const target = ownerOf.get(e.target)!;
    const fromGroup = groupOf.get(e.source);
    if (fromGroup && source === target) continue; // internal to a collapsed subprocess
    if (!fromGroup) {
      if (target === e.target) edges.push({ ...e, kind: "edge", labelKind: e.label ? "branch" : null, underlying: [e.id] });
      else edges.push({ ...e, id: edgeId(e.source, e.via, target, e.index), target, kind: "entry", labelKind: e.label ? "branch" : null, underlying: [e.id] });
      continue;
    }
    // Leaving a collapsed subprocess: one presented edge per distinct target. A collapsed
    // target has a single entry, so each presented exit stands for one original target.
    const id = `${source}:exit:${target}`;
    const existing = exits.get(id);
    if (existing) {
      existing.underlying.push(e.id);
      continue;
    }
    const label = fromGroup.exits.find((x) => x.to === e.target)?.label ?? null;
    const edge: PresentedEdge = { id, source, target, via: "next", label, kind: "exit", labelKind: label ? "exit" : null, underlying: [e.id] };
    exits.set(id, edge);
    edges.push(edge);
  }

  return { nodes, edges, components: graph.components, frames, ownerOf };
}

function subprocessNode(sp: Subprocess, byId: Map<string, GraphNode>, components: ComponentInfo[]): SubprocessNode {
  const members = sp.nodes.map((id) => byId.get(id)!);
  return {
    id: sp.id,
    nodeType: "subprocess",
    label: sp.label,
    description: sp.description,
    component: components.find((c) => c.id === sp.component) ?? null,
    members: [...sp.nodes],
    entry: sp.entry,
    calls: mergeCalls(members.flatMap(callsOfGraphNode)),
    unreachable: byId.get(sp.entry)?.unreachable ?? false,
  };
}

function callsOfGraphNode(node: GraphNode): CallRef[] {
  if (node.nodeType !== "service" || !node.operation) return [];
  return [{ operationId: node.operation.id, operationLabel: node.operation.label, target: node.target ?? null, serviceNodeIds: [node.id] }];
}

function mergeCalls(calls: CallRef[]): CallRef[] {
  const out = new Map<string, CallRef>();
  for (const call of calls) {
    const existing = out.get(call.operationId);
    if (existing) existing.serviceNodeIds.push(...call.serviceNodeIds);
    else out.set(call.operationId, { ...call, serviceNodeIds: [...call.serviceNodeIds] });
  }
  return [...out.values()];
}

/** The service calls a presented node makes (one per operation). */
export function callsOf(node: PresentedNode): CallRef[] {
  return isSubprocess(node) ? node.calls : callsOfGraphNode(node);
}

/** Keep only the given presented nodes and edges (the executed-path view). */
export function presentedSubgraph(graph: PresentedGraph, nodeIds: ReadonlySet<string>, edgeIds: ReadonlySet<string>): PresentedGraph {
  const nodes = graph.nodes.filter((n) => nodeIds.has(n.id));
  const kept = new Set(nodes.map((n) => n.id));
  return {
    ...graph,
    nodes,
    edges: graph.edges.filter((e) => edgeIds.has(e.id) && kept.has(e.source) && kept.has(e.target)),
    frames: graph.frames.map((f) => ({ ...f, members: f.members.filter((m) => kept.has(m)) })).filter((f) => f.members.length > 0),
  };
}

// ---------------------------------------------------------------------------
// Execution
// ---------------------------------------------------------------------------

/**
 * Lift an execution overlay (original node and edge ids) onto a presented graph. Reads
 * the overlay only: a subprocess ran if any member ran; a presented edge was taken if
 * any underlying edge was taken.
 */
export function presentOverlay(overlay: ExecutionOverlay, graph: PresentedGraph): ExecutionOverlay {
  const map = (id: string) => graph.ownerOf.get(id) ?? id;
  const stepsByNode = new Map<string, number[]>();
  for (const [id, steps] of overlay.stepsByNode) {
    const pid = map(id);
    stepsByNode.set(pid, [...(stepsByNode.get(pid) ?? []), ...steps].sort((a, b) => a - b));
  }
  const executedEdges = new Set(graph.edges.filter((e) => e.underlying.some((u) => overlay.executedEdges.has(u))).map((e) => e.id));
  const resumptions = new Map<string, Resumption[]>();
  for (const [id, list] of overlay.resumptions) {
    const pid = map(id);
    resumptions.set(pid, [...(resumptions.get(pid) ?? []), ...list].sort((a, b) => a.resumedAt - b.resumedAt));
  }
  return {
    stepsByNode,
    waitingNodeId: overlay.waitingNodeId ? map(overlay.waitingNodeId) : null,
    resumptions,
    executedEdges,
    // Attempts stay with nodes that are still drawn; a collapsed subprocess shows its steps.
    attemptsByNode: new Map([...overlay.attemptsByNode].filter(([id]) => map(id) === id)),
    outcomeNodeId: overlay.outcomeNodeId ? map(overlay.outcomeNodeId) : null,
    errorNodeId: overlay.errorNodeId ? map(overlay.errorNodeId) : null,
    pathNodes: new Set([...overlay.pathNodes].map(map)),
  };
}

export interface SubprocessRun {
  /** Members that ran at least once, in member order. */
  ran: string[];
  /** Every step at which any member ran, ascending (repeat visits included). */
  steps: number[];
  /** Exits actually taken: which member left the subprocess, along which branch, to where. */
  exitsTaken: Array<{ from: string; via: GraphEdge["via"]; label: string | null; to: string }>;
  /** The engine stopped with an error at this member. */
  errorAt: string | null;
  /** The run is suspended at this member (a wait node). */
  waitingAt: string | null;
}

/** How a subprocess's underlying nodes executed, from the original overlay. */
export function subprocessRun(members: readonly string[], overlay: ExecutionOverlay, graph: WorkflowGraph): SubprocessRun {
  const inside = new Set(members);
  return {
    ran: members.filter((id) => overlay.stepsByNode.has(id)),
    steps: members.flatMap((id) => overlay.stepsByNode.get(id) ?? []).sort((a, b) => a - b),
    exitsTaken: graph.edges
      .filter((e) => inside.has(e.source) && !inside.has(e.target) && overlay.executedEdges.has(e.id))
      .map((e) => ({ from: e.source, via: e.via, label: e.label, to: e.target })),
    errorAt: overlay.errorNodeId && inside.has(overlay.errorNodeId) ? overlay.errorNodeId : null,
    waitingAt: overlay.waitingNodeId && inside.has(overlay.waitingNodeId) ? overlay.waitingNodeId : null,
  };
}

/** True when any of the call's underlying service nodes appears in the trace. */
export function callExecuted(call: CallRef, overlay: ExecutionOverlay | null): boolean {
  return !!overlay && call.serviceNodeIds.some((id) => overlay.stepsByNode.has(id));
}
