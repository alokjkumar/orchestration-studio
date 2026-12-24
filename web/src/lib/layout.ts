/**
 * Automatic layered layout with dagre. Definitions carry no coordinates. Edges are
 * laid out in a multigraph, so two branches between the same pair of nodes keep
 * separate routes and separate label positions. Expanded subprocesses do not change the
 * layout: an expanded graph is laid out exactly like the original system, and frames are
 * drawn afterwards only where they would enclose nothing but members (placeFrames).
 */
import dagre from "@dagrejs/dagre";
import type { Frame, PresentedNode } from "./collapse";
import type { GraphEdge, GraphNode } from "./graph";

export type Direction = "LR" | "TB";

/** "full": every technical detail (Workspace). "compact": business labels only (Presenter). */
export type Density = "full" | "compact";

export interface Point {
  x: number;
  y: number;
}

export type PositionedNode<N extends { id: string } = PresentedNode> = N & {
  /** Top-left corner, as React Flow expects. */
  x: number;
  y: number;
  width: number;
  height: number;
};

export type RoutedEdge<E extends GraphEdge = GraphEdge> = E & {
  points: Point[];
  labelPosition: Point | null;
};

export interface LaidOutGraph<N extends { id: string } = PresentedNode, E extends GraphEdge = GraphEdge> {
  nodes: PositionedNode<N>[];
  edges: RoutedEdge<E>[];
  width: number;
  height: number;
}

export const NODE_WIDTH = 236;
const CHARS_PER_LINE = 27;
const LINE_HEIGHT = 18;
const LABEL_SIZE = { width: 44, height: 22 };
const EXIT_LABEL_CHARS_PER_LINE = 22;

const lines = (text: string | undefined, perLine = CHARS_PER_LINE) => (text ? Math.ceil(text.length / perLine) : 0);

/** Height estimate from content, so wrapped labels are never clipped. */
export function estimateNodeHeight(node: GraphNode | PresentedNode, density: Density = "full"): number {
  // Glyph inline with a large label; no header row.
  const merged = node.nodeType !== "subprocess" && "merged" in node ? node.merged : undefined;
  if (density === "compact") return Math.max(1, lines(node.label, 18)) * 24 + 24 + (merged ? 20 : 0);
  if (node.nodeType === "subprocess") {
    let height = 30;
    height += lines(node.label) * 20;
    height += lines(node.description, 32) * 16;
    height += node.calls.length * LINE_HEIGHT;
    height += 3 * 16 + 10; // run summary ("k of n steps ran", "left via …" may wrap)
    if (node.component) height += 24;
    return height + 20;
  }
  let height = 30; // type header
  height += lines(node.label) * 20;
  if (node.condition) height += lines(node.condition, 32) * 16;
  if (node.computation) height += lines(node.computation, 32) * 16;
  if (node.operation) height += LINE_HEIGHT;
  if (node.writes?.length) height += lines(node.writes.join(", "), 32) * 16;
  if (node.result && !merged) height += LINE_HEIGHT;
  if (merged) height += merged.reduce((h, m) => h + lines(m.reason ?? m.label, 32) * 16, 0) + 8;
  if (node.component) height += 24;
  return height + 16;
}

export function edgeLabelSize(label: string | null): { width: number; height: number } {
  if (!label) return { width: 0, height: 0 };
  if (label.length <= 5) return LABEL_SIZE;
  const rows = lines(label, EXIT_LABEL_CHARS_PER_LINE);
  return { width: Math.min(label.length, EXIT_LABEL_CHARS_PER_LINE) * 7 + 18, height: rows * 16 + 8 };
}

export interface LayoutOptions {
  density?: Density;
}

export function layoutGraph<N extends GraphNode | PresentedNode, E extends GraphEdge>(
  graph: { nodes: N[]; edges: E[] },
  direction: Direction,
  options: LayoutOptions = {},
): LaidOutGraph<N, E> {
  const density = options.density ?? "full";
  const g = new dagre.graphlib.Graph({ multigraph: true });
  g.setGraph({
    rankdir: direction,
    nodesep: direction === "LR" ? 22 : 28,
    ranksep: direction === "LR" ? 64 : density === "compact" ? 40 : 48,
    edgesep: 18,
    marginx: 24,
    marginy: 24,
  });
  g.setDefaultEdgeLabel(() => ({}));

  for (const node of graph.nodes) g.setNode(node.id, { width: NODE_WIDTH, height: estimateNodeHeight(node, density) });
  for (const edge of graph.edges) {
    const size = edgeLabelSize(edge.label);
    g.setEdge(edge.source, edge.target, edge.label ? { ...size, labelpos: "c" } : { width: 0, height: 0 }, edge.id);
  }

  dagre.layout(g);

  const nodes = graph.nodes.map((node) => {
    const n = g.node(node.id) as { x: number; y: number; width: number; height: number };
    return { ...node, x: n.x - n.width / 2, y: n.y - n.height / 2, width: n.width, height: n.height } as PositionedNode<N>;
  });
  const edges = graph.edges.map((edge) => {
    const e = g.edge({ v: edge.source, w: edge.target, name: edge.id }) as { points?: Point[]; x?: number; y?: number };
    return {
      ...edge,
      points: e.points ?? [],
      labelPosition: edge.label && e.x !== undefined && e.y !== undefined ? { x: e.x, y: e.y } : null,
    } as RoutedEdge<E>;
  });
  const size = g.graph() as { width?: number; height?: number };
  return { nodes, edges, width: size.width ?? 0, height: size.height ?? 0 };
}

// ---------------------------------------------------------------------------
// Subprocess frames
// ---------------------------------------------------------------------------

export interface Rect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface PlacedFrame extends Frame {
  /**
   * "frame": a box around the members (nothing else inside it).
   * "tag": the box would also cover a non-member, so only a header tag is drawn at the
   * entry node, never a box that suggests a non-member belongs to the subprocess.
   */
  style: "frame" | "tag";
  rect: Rect;
}

const FRAME_PADDING = 12;
const FRAME_HEADER = 26;

/** Frame rectangles from member positions; obstacles are every other laid-out item. */
export function placeFrames(frames: readonly Frame[], items: ReadonlyArray<{ id: string } & Rect>): PlacedFrame[] {
  const byId = new Map(items.map((i) => [i.id, i]));
  return frames.flatMap((frame): PlacedFrame[] => {
    const members = frame.members.map((m) => byId.get(m)).filter((m): m is { id: string } & Rect => !!m);
    if (members.length === 0) return [];
    const x0 = Math.min(...members.map((m) => m.x)) - FRAME_PADDING;
    const y0 = Math.min(...members.map((m) => m.y)) - FRAME_PADDING - FRAME_HEADER;
    const x1 = Math.max(...members.map((m) => m.x + m.width)) + FRAME_PADDING;
    const y1 = Math.max(...members.map((m) => m.y + m.height)) + FRAME_PADDING;
    const rect = { x: x0, y: y0, width: x1 - x0, height: y1 - y0 };
    const memberIds = new Set(frame.members);
    const covered = items.some((i) => !memberIds.has(i.id) && intersects(rect, i));
    if (!covered) return [{ ...frame, style: "frame", rect }];
    const entry = byId.get(frame.entry) ?? members[0]!;
    return [{ ...frame, style: "tag", rect: { x: entry.x, y: entry.y - FRAME_HEADER - 2, width: entry.width, height: FRAME_HEADER } }];
  });
}

export function intersects(a: Rect, b: Rect): boolean {
  return a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height;
}
