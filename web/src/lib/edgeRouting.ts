/**
 * Edge shapes for the diagram. Display only: the route's waypoints come from the layout
 * (dagre); this module only decides how to draw a line through them.
 *
 * - "curved": a smooth B-spline through the waypoints (the default).
 * - "rectangular": horizontal and vertical runs through the same waypoints, with small
 *   rounded corners. A forward edge leaves the source's far side and enters the target's
 *   near side (bottom → top for a vertical layout, right → left for a horizontal one).
 */
import type { Direction, Point } from "./layout";

export type EdgeStyle = "curved" | "rectangular";

export interface Box {
  x: number;
  y: number;
  width: number;
  height: number;
}

/** How far an end may sit from a node's corner, so it never lands on the rounded corner. */
const END_INSET = 14;

const clamp = (v: number, lo: number, hi: number) => (lo > hi ? (lo + hi) / 2 : Math.min(hi, Math.max(lo, v)));

/**
 * The vertices of a right-angled route through dagre's waypoints. Every interior waypoint
 * stays on the route (so edge labels stay on their line). For a forward edge the two ends
 * are moved onto the sides the layout direction points along; a backward edge (a cycle)
 * keeps dagre's ends, which already avoid the nodes.
 */
export function orthogonalRoute(points: readonly Point[], direction: Direction, source?: Box, target?: Box): Point[] {
  if (points.length < 2) return [...points];
  const pts = points.map((p) => ({ ...p }));
  const vertical = direction === "TB";
  const first = pts[0]!;
  const last = pts[pts.length - 1]!;

  const forward = source && target && (vertical ? target.y >= source.y + source.height - 1 : target.x >= source.x + source.width - 1);
  if (forward) {
    if (vertical) {
      pts[0] = { x: clamp(first.x, source.x + END_INSET, source.x + source.width - END_INSET), y: source.y + source.height };
      pts[pts.length - 1] = { x: clamp(last.x, target.x + END_INSET, target.x + target.width - END_INSET), y: target.y };
    } else {
      pts[0] = { x: source.x + source.width, y: clamp(first.y, source.y + END_INSET, source.y + source.height - END_INSET) };
      pts[pts.length - 1] = { x: target.x, y: clamp(last.y, target.y + END_INSET, target.y + target.height - END_INSET) };
    }
  }

  // Between consecutive waypoints: along the flow to halfway, across, then along again.
  const out: Point[] = [pts[0]!];
  for (let i = 1; i < pts.length; i++) {
    const a = out[out.length - 1]!;
    const b = pts[i]!;
    if (vertical) {
      if (a.x !== b.x) {
        const midY = (a.y + b.y) / 2;
        out.push({ x: a.x, y: midY }, { x: b.x, y: midY });
      }
    } else if (a.y !== b.y) {
      const midX = (a.x + b.x) / 2;
      out.push({ x: midX, y: a.y }, { x: midX, y: b.y });
    }
    out.push(b);
  }
  return simplify(out);
}

/** Drops repeated vertices and the middle of three collinear ones. */
function simplify(points: Point[]): Point[] {
  const out: Point[] = [];
  for (const p of points) {
    const prev = out[out.length - 1];
    if (prev && prev.x === p.x && prev.y === p.y) continue;
    const before = out[out.length - 2];
    if (prev && before && ((before.x === prev.x && prev.x === p.x) || (before.y === prev.y && prev.y === p.y))) out.pop();
    out.push(p);
  }
  return out;
}

/** An SVG path along the vertices, with each corner rounded by up to `radius`. */
export function roundedPath(vertices: readonly Point[], radius = 8): string {
  if (vertices.length < 2) return "";
  const fmt = (p: Point) => `${round(p.x)},${round(p.y)}`;
  let d = `M${fmt(vertices[0]!)}`;
  for (let i = 1; i < vertices.length - 1; i++) {
    const a = vertices[i - 1]!;
    const b = vertices[i]!;
    const c = vertices[i + 1]!;
    const r = Math.min(radius, dist(a, b) / 2, dist(b, c) / 2);
    d += ` L${fmt(toward(b, a, r))} Q${fmt(b)} ${fmt(toward(b, c, r))}`;
  }
  return d + ` L${fmt(vertices[vertices.length - 1]!)}`;
}

const dist = (a: Point, b: Point) => Math.hypot(b.x - a.x, b.y - a.y);
const round = (v: number) => Math.round(v * 100) / 100;

/** The point `r` from `from` in the direction of `to`. */
function toward(from: Point, to: Point, r: number): Point {
  const d = dist(from, to);
  return d === 0 ? from : { x: from.x + ((to.x - from.x) / d) * r, y: from.y + ((to.y - from.y) / d) * r };
}
