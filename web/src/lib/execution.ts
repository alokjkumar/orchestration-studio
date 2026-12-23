/**
 * Maps an engine SimulationResult onto graph node and edge ids. It reads the trace
 * only and never re-evaluates conditions, so the UI shows exactly what the engine did.
 */
import type { SimulationResult } from "../../../engine/types";
import { edgeId } from "./graph";

export interface ExecutionOverlay {
  /** Node id → the steps at which it ran (several when the flow loops). */
  stepsByNode: Map<string, number[]>;
  /** Edge ids of every transition the engine selected, in order. */
  executedEdges: Set<string>;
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
  for (const entry of result.trace) {
    stepsByNode.set(entry.nodeId, [...(stepsByNode.get(entry.nodeId) ?? []), entry.step]);
    if (entry.transition) executedEdges.add(edgeId(entry.nodeId, entry.transition.via, entry.transition.to));
  }
  const errorNodeId = result.status === "error" ? (result.error.nodeId ?? null) : null;
  const pathNodes = new Set(stepsByNode.keys());
  if (errorNodeId) pathNodes.add(errorNodeId);
  return {
    stepsByNode,
    executedEdges,
    outcomeNodeId: result.status === "completed" ? result.outcome.nodeId : null,
    errorNodeId,
    pathNodes,
  };
}

export const EMPTY_OVERLAY: ExecutionOverlay = {
  stepsByNode: new Map(),
  executedEdges: new Set(),
  outcomeNodeId: null,
  errorNodeId: null,
  pathNodes: new Set(),
};
