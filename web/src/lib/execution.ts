/**
 * Maps an engine SimulationResult onto graph node and edge ids. It reads the trace
 * only and never re-evaluates conditions, so the UI shows exactly what the engine did.
 */
import { isNodeVisit } from "../../../engine/simulator";
import type { SimulationResult } from "../../../engine/types";
import { edgeId } from "./graph";

/** A suspension that was resumed: the wait node's visit step and the step its event arrived. */
export interface Resumption {
  suspendedAt: number;
  resumedAt: number;
  eventLabel: string;
}

export interface ExecutionOverlay {
  /**
   * Node id → the steps at which it ran (several when the flow loops). Node VISITS only:
   * a wait node's resumption is a lifecycle entry, not a second execution.
   */
  stepsByNode: Map<string, number[]>;
  /** The wait node a suspended run is waiting at. */
  waitingNodeId: string | null;
  /** Wait node id → its resumptions, in order. */
  resumptions: Map<string, Resumption[]>;
  /**
   * Edge ids of every transition the engine selected, in order. A retry is not an edge
   * (the graph shows it as a badge on the node): its attempts are in `attemptsByNode`.
   */
  executedEdges: Set<string>;
  /** Service node id → its attempts, in order, for nodes with a retry policy. */
  attemptsByNode: Map<string, Array<{ step: number; attempt: number; maxAttempts: number; status: string | null; exhausted: boolean }>>;
  /** Terminal outcome node, for completed runs. */
  outcomeNodeId: string | null;
  /** Node at which an engine error occurred, if any. */
  errorNodeId: string | null;
  /** Every node the path touches, including the error node. */
  pathNodes: Set<string>;
}

export function mapExecution(result: SimulationResult): ExecutionOverlay {
  const stepsByNode = new Map<string, number[]>();
  const executedEdges = new Set<string>();
  const resumptions = new Map<string, Resumption[]>();
  const attemptsByNode: ExecutionOverlay["attemptsByNode"] = new Map();
  for (const entry of result.trace) {
    if (isNodeVisit(entry)) stepsByNode.set(entry.nodeId, [...(stepsByNode.get(entry.nodeId) ?? []), entry.step]);
    if (entry.nodeType === "resume") {
      resumptions.set(entry.nodeId, [...(resumptions.get(entry.nodeId) ?? []), { suspendedAt: entry.suspendedAtStep, resumedAt: entry.step, eventLabel: entry.event.label }]);
    }
    if (entry.transition && entry.transition.via !== "retry") {
      executedEdges.add(edgeId(entry.nodeId, entry.transition.via, entry.transition.to, entry.transition.index));
    }
    if (entry.nodeType === "service" && entry.retry) {
      const status = typeof entry.response.status === "string" ? entry.response.status : null;
      attemptsByNode.set(entry.nodeId, [...(attemptsByNode.get(entry.nodeId) ?? []), { step: entry.step, ...entry.retry, status }]);
    }
  }
  const errorNodeId = result.status === "error" ? (result.error.nodeId ?? null) : null;
  const pathNodes = new Set(stepsByNode.keys());
  if (errorNodeId) pathNodes.add(errorNodeId);
  return {
    stepsByNode,
    waitingNodeId: result.status === "suspended" ? result.waiting.nodeId : null,
    resumptions,
    executedEdges,
    attemptsByNode,
    outcomeNodeId: result.status === "completed" ? result.outcome.nodeId : null,
    errorNodeId,
    pathNodes,
  };
}

export const EMPTY_OVERLAY: ExecutionOverlay = {
  stepsByNode: new Map(),
  waitingNodeId: null,
  resumptions: new Map(),
  executedEdges: new Set(),
  attemptsByNode: new Map(),
  outcomeNodeId: null,
  errorNodeId: null,
  pathNodes: new Set(),
};

// ---------------------------------------------------------------------------
// Call counts. Three distinct counts, never mixed:
// - operation-level: how many times an operation was called in the run, across every
//   node that calls it (the trace's `invocation`; it selects mock sequence entries);
// - node-level: how many times one node ran (its steps in the overlay);
// - call-level (a stub or a collapsed subprocess's call): the executions of the service
//   nodes that actually make that call.
// ---------------------------------------------------------------------------

type ServiceEntry = Extract<SimulationResult["trace"][number], { nodeType: "service" }>;

/** Operation id → total calls in the run (operation-level). */
export function operationCallCounts(result: SimulationResult): Map<string, number> {
  const counts = new Map<string, number>();
  for (const entry of result.trace) {
    if (entry.nodeType === "service") counts.set(entry.operation.id, (counts.get(entry.operation.id) ?? 0) + 1);
  }
  return counts;
}

/** How many times this node ran (node-level). */
export function nodeRunCount(overlay: ExecutionOverlay | null, nodeId: string): number {
  return overlay?.stepsByNode.get(nodeId)?.length ?? 0;
}

/** How many times any of these service nodes ran (a call stub or a subprocess's call). */
export function serviceNodesRunCount(overlay: ExecutionOverlay | null, serviceNodeIds: readonly string[]): number {
  return serviceNodeIds.reduce((sum, id) => sum + nodeRunCount(overlay, id), 0);
}

/** Where a service call's response came from, in words. */
export function describeResponseSource(entry: ServiceEntry): string {
  switch (entry.responseSource) {
    case "default":
      return "default response";
    case "scenario":
      return "fixed scenario response";
    case "sequence":
      return `sequence response ${entry.invocation} of ${entry.sequenceLength}`;
  }
}
