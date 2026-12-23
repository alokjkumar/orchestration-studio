/**
 * Swimlane layout: one lane per component in the registry, nodes placed in the lane of
 * their OWNING component. A service call is drawn as a call stub in the TARGET
 * component's lane, joined to the calling node by a dashed "calls" edge. The stub only
 * says the operation exists and who called it; it is not a workflow node, so nothing
 * suggests that processing happens inside the target unless the model has nodes there.
 *
 * Placement starts from the ordinary dagre layout. Each lane keeps dagre's arrangement of
 * its own nodes, shifted as one block, so edges between nodes of the same lane keep
 * dagre's routes (which avoid nodes). Call stubs are packed in columns after the lane's
 * nodes, at their caller's position along the flow, so nothing collides. Only edges
 * between lanes are routed afresh.
 */
import { callsOf, type CallRef, type PresentedNode } from "./collapse";
import type { ComponentInfo, GraphEdge } from "./graph";
import { edgeLabelSize, layoutGraph, type Density, type Direction, type Point, type PositionedNode, type Rect } from "./layout";

export const NO_COMPONENT_LANE = "__no-component__";

export type Side = "top" | "bottom" | "left" | "right";

export interface Lane extends Rect {
  id: string;
  label: string;
  /** Palette index, or null for the "No component" lane. */
  colorIndex: number | null;
  empty: boolean;
}

export interface CallStub extends Rect {
  id: string;
  callerId: string;
  lane: string;
  call: CallRef;
}

export interface SwimlaneEdge<E extends GraphEdge = GraphEdge> {
  edge: E;
  /** Within one lane: dagre's routed points, moved with the lane. */
  points: Point[];
  labelPosition: Point | null;
  /** Between lanes: endpoints for a fresh step route. */
  anchors: { source: Point; target: Point; sourceSide: Side; targetSide: Side } | null;
}

export interface CallEdge {
  id: string;
  source: string;
  target: string;
  stub: CallStub;
  from: Point;
  to: Point;
  sourceSide: Side;
  targetSide: Side;
}

export interface SwimlaneLayout<E extends GraphEdge = GraphEdge> {
  lanes: Lane[];
  nodes: PositionedNode<PresentedNode>[];
  stubs: CallStub[];
  edges: SwimlaneEdge<E>[];
  callEdges: CallEdge[];
  width: number;
  height: number;
}

export interface SwimlaneOptions {
  density?: Density;
  /** Which calls get a stub (e.g. only executed calls in the executed-path view). Default: all. */
  includeCall?: (call: CallRef) => boolean;
}

export const STUB_SIZE = { width: 168, height: 44 };
const LANE_PADDING = 18;
const SLOT_GAP = 24;
const FLOW_GAP = 12;
const EMPTY_LANE = 150;
export const LANE_HEADER = 44;

export function layoutSwimlanes<E extends GraphEdge>(
  graph: { nodes: PresentedNode[]; edges: E[]; components: ComponentInfo[] },
  direction: Direction,
  options: SwimlaneOptions = {},
): SwimlaneLayout<E> {
  const base = layoutGraph(graph, direction, { density: options.density });
  const tb = direction === "TB";
  const flowOf = (r: { x: number; y: number }) => (tb ? r.y : r.x);
  const crossOf = (r: { x: number; y: number }) => (tb ? r.x : r.y);
  const flowLen = (r: { width: number; height: number }) => (tb ? r.height : r.width);
  const crossLen = (r: { width: number; height: number }) => (tb ? r.width : r.height);
  const point = (cross: number, flow: number): Point => (tb ? { x: cross, y: flow } : { x: flow, y: cross });
  const include = options.includeCall ?? (() => true);
  const laneOf = (c: ComponentInfo | null) => c?.id ?? NO_COMPONENT_LANE;

  const laneDefs: Array<{ id: string; label: string; colorIndex: number | null }> = graph.components.map((c) => ({ id: c.id, label: c.label, colorIndex: c.colorIndex }));
  if (base.nodes.some((n) => !n.component)) laneDefs.push({ id: NO_COMPONENT_LANE, label: "No component", colorIndex: null });

  // Each lane's dagre cross-axis extent: its nodes plus the routes and labels of edges
  // that stay inside it (dagre may route an edge around the outside of the nodes).
  const extent = new Map<string, { min: number; max: number }>();
  const grow = (lane: string, min: number, max: number) => {
    const e = extent.get(lane) ?? { min: Infinity, max: -Infinity };
    extent.set(lane, { min: Math.min(e.min, min), max: Math.max(e.max, max) });
  };
  const ownerLane = new Map(base.nodes.map((n) => [n.id, laneOf(n.component)]));
  for (const n of base.nodes) grow(ownerLane.get(n.id)!, crossOf(n), crossOf(n) + crossLen(n));
  for (const e of base.edges) {
    const lane = ownerLane.get(e.source)!;
    if (lane !== ownerLane.get(e.target)) continue;
    for (const p of e.points) grow(lane, crossOf(p) - 4, crossOf(p) + 4);
    if (e.labelPosition) {
      const half = crossLen(edgeLabelSize(e.label)) / 2;
      grow(lane, crossOf(e.labelPosition) - half, crossOf(e.labelPosition) + half);
    }
  }

  // Stubs: one per (presented node, operation), in the target lane, packed in columns
  // after that lane's nodes so they never overlap a node or each other.
  const stubSpecs = base.nodes.flatMap((n) =>
    callsOf(n)
      .filter(include)
      .map((call) => ({ id: `stub:${n.id}:${call.operationId}`, callerId: n.id, lane: laneOf(call.target), call, flowStart: flowOf(n) + flowLen(n) / 2 - flowLen(STUB_SIZE) / 2, slot: 0 })),
  );
  const stubSlots = new Map<string, number>();
  for (const lane of laneDefs) {
    const slots: Array<Array<[number, number]>> = [];
    for (const stub of stubSpecs.filter((s) => s.lane === lane.id).sort((a, b) => a.flowStart - b.flowStart || a.id.localeCompare(b.id))) {
      const start = stub.flowStart - FLOW_GAP;
      const end = stub.flowStart + flowLen(STUB_SIZE) + FLOW_GAP;
      let slot = slots.findIndex((ranges) => ranges.every(([s, e]) => end <= s || start >= e));
      if (slot === -1) slot = slots.push([]) - 1;
      slots[slot]!.push([start, end]);
      stub.slot = slot;
    }
    stubSlots.set(lane.id, slots.length);
  }

  // Lane sizes and offsets.
  const flowEnd = Math.max(0, ...base.nodes.map((n) => flowOf(n) + flowLen(n)), ...base.edges.flatMap((e) => e.points.map(flowOf)), ...stubSpecs.map((s) => s.flowStart + flowLen(STUB_SIZE))) + LANE_HEADER + 24;
  let cursor = 0;
  const shift = new Map<string, number>();
  const stubStart = new Map<string, number>();
  const lanes: Lane[] = laneDefs.map((def) => {
    const e = extent.get(def.id);
    const nodesSize = e ? e.max - e.min : 0;
    const slots = stubSlots.get(def.id) ?? 0;
    const stubsSize = slots === 0 ? 0 : slots * crossLen(STUB_SIZE) + (slots - 1) * SLOT_GAP;
    const empty = !e && slots === 0;
    const size = empty ? EMPTY_LANE : LANE_PADDING * 2 + nodesSize + (e && slots ? SLOT_GAP : 0) + stubsSize;
    const start = cursor;
    cursor += size;
    shift.set(def.id, start + LANE_PADDING - (e ? e.min : 0));
    stubStart.set(def.id, start + LANE_PADDING + nodesSize + (e && slots ? SLOT_GAP : 0));
    return tb ? { ...def, empty, x: start, y: 0, width: size, height: flowEnd } : { ...def, empty, x: 0, y: start, width: flowEnd, height: size };
  });

  const move = (p: Point, lane: string): Point => point(crossOf(p) + shift.get(lane)!, flowOf(p) + LANE_HEADER);
  const nodes = base.nodes.map((n) => ({ ...n, ...move(n, laneOf(n.component)) }));
  const nodeById = new Map(nodes.map((n) => [n.id, n]));
  const stubs: CallStub[] = stubSpecs.map((s) => ({
    id: s.id,
    callerId: s.callerId,
    lane: s.lane,
    call: s.call,
    ...point(stubStart.get(s.lane)! + s.slot * (crossLen(STUB_SIZE) + SLOT_GAP), s.flowStart + LANE_HEADER),
    ...STUB_SIZE,
  }));

  const baseById = new Map(base.nodes.map((n) => [n.id, n]));
  const edges: SwimlaneEdge<E>[] = base.edges.map((routed) => {
    const edge = graph.edges.find((e) => e.id === routed.id)!;
    const sourceLane = laneOf(baseById.get(edge.source)!.component);
    if (sourceLane === laneOf(baseById.get(edge.target)!.component)) {
      return {
        edge,
        points: routed.points.map((p) => move(p, sourceLane)),
        labelPosition: routed.labelPosition ? move(routed.labelPosition, sourceLane) : null,
        anchors: null,
      };
    }
    const s = nodeById.get(edge.source)!;
    const t = nodeById.get(edge.target)!;
    return {
      edge,
      points: [],
      labelPosition: null,
      anchors: tb
        ? { source: { x: s.x + s.width / 2, y: s.y + s.height }, target: { x: t.x + t.width / 2, y: t.y }, sourceSide: "bottom", targetSide: "top" }
        : { source: { x: s.x + s.width, y: s.y + s.height / 2 }, target: { x: t.x, y: t.y + t.height / 2 }, sourceSide: "right", targetSide: "left" },
    };
  });

  const callEdges: CallEdge[] = stubs.map((stub) => {
    const c = nodeById.get(stub.callerId)!;
    const id = `call:${stub.id}`;
    if (tb) {
      const right = stub.x >= c.x + c.width;
      return {
        id, source: c.id, target: stub.id, stub,
        from: { x: right ? c.x + c.width : c.x, y: c.y + c.height / 2 },
        to: { x: right ? stub.x : stub.x + stub.width, y: stub.y + stub.height / 2 },
        sourceSide: right ? "right" : "left",
        targetSide: right ? "left" : "right",
      };
    }
    const below = stub.y >= c.y + c.height;
    return {
      id, source: c.id, target: stub.id, stub,
      from: { x: c.x + c.width / 2, y: below ? c.y + c.height : c.y },
      to: { x: stub.x + stub.width / 2, y: below ? stub.y : stub.y + stub.height },
      sourceSide: below ? "bottom" : "top",
      targetSide: below ? "top" : "bottom",
    };
  });

  return { lanes, nodes, stubs, edges, callEdges, width: tb ? cursor : flowEnd, height: tb ? flowEnd : cursor };
}
