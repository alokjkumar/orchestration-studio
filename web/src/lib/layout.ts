/**
 * Automatic layered layout with dagre. Definitions carry no coordinates. Edges are
 * laid out in a multigraph, so two branches between the same pair of nodes keep
 * separate routes and separate label positions.
 */
import dagre from "@dagrejs/dagre";
import type { GraphEdge, GraphNode, WorkflowGraph } from "./graph";

export type Direction = "LR" | "TB";

export interface Point {
  x: number;
  y: number;
}

export interface PositionedNode extends GraphNode {
  /** Top-left corner, as React Flow expects. */
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface RoutedEdge extends GraphEdge {
  points: Point[];
  labelPosition: Point | null;
}

export interface LaidOutGraph {
  nodes: PositionedNode[];
  edges: RoutedEdge[];
  width: number;
  height: number;
}

export const NODE_WIDTH = 236;
const CHARS_PER_LINE = 27;
const LINE_HEIGHT = 18;
const LABEL_SIZE = { width: 44, height: 22 };

/** Height estimate from content, so wrapped labels are never clipped. */
export function estimateNodeHeight(node: GraphNode): number {
  const lines = (text: string | undefined, perLine = CHARS_PER_LINE) => (text ? Math.ceil(text.length / perLine) : 0);
  let height = 30; // type header
  height += lines(node.label) * 20;
  if (node.condition) height += lines(node.condition, 32) * 16;
  if (node.computation) height += lines(node.computation, 32) * 16;
  if (node.operation) height += LINE_HEIGHT;
  if (node.writes?.length) height += lines(node.writes.join(", "), 32) * 16;
  if (node.result) height += LINE_HEIGHT;
  if (node.component) height += 24;
  return height + 16;
}

export function layoutGraph(graph: WorkflowGraph, direction: Direction): LaidOutGraph {
  const g = new dagre.graphlib.Graph({ multigraph: true });
  g.setGraph({
    rankdir: direction,
    nodesep: direction === "LR" ? 22 : 28,
    ranksep: direction === "LR" ? 64 : 44,
    edgesep: 18,
    marginx: 24,
    marginy: 24,
  });
  g.setDefaultEdgeLabel(() => ({}));

  for (const node of graph.nodes) g.setNode(node.id, { width: NODE_WIDTH, height: estimateNodeHeight(node) });
  for (const edge of graph.edges) {
    g.setEdge(edge.source, edge.target, edge.label ? { ...LABEL_SIZE, labelpos: "c" } : { width: 0, height: 0 }, edge.id);
  }

  dagre.layout(g);

  const nodes = graph.nodes.map((node): PositionedNode => {
    const n = g.node(node.id) as { x: number; y: number; width: number; height: number };
    return { ...node, x: n.x - n.width / 2, y: n.y - n.height / 2, width: n.width, height: n.height };
  });
  const edges = graph.edges.map((edge): RoutedEdge => {
    const e = g.edge({ v: edge.source, w: edge.target, name: edge.id }) as { points?: Point[]; x?: number; y?: number };
    return {
      ...edge,
      points: e.points ?? [],
      labelPosition: edge.label && e.x !== undefined && e.y !== undefined ? { x: e.x, y: e.y } : null,
    };
  });
  const size = g.graph() as { width?: number; height?: number };
  return { nodes, edges, width: size.width ?? 0, height: size.height ?? 0 };
}
