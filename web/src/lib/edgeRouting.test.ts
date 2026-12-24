import { describe, expect, it } from "vitest";
import { orthogonalRoute, roundedPath } from "./edgeRouting";
import { layoutGraph, type Point } from "./layout";
import { buildGraph } from "./graph";
import { presentGraph } from "./collapse";
import { modellingConstructsRaw, referenceRaw, validated } from "./test-fixtures";

const axisAligned = (route: Point[]) => route.slice(1).every((p, i) => p.x === route[i]!.x || p.y === route[i]!.y);

describe("orthogonalRoute", () => {
  const source = { x: 0, y: 0, width: 200, height: 60 };
  const below = { x: 150, y: 160, width: 200, height: 60 };

  it("runs down, across and down between two waypoints in a vertical layout", () => {
    const route = orthogonalRoute([{ x: 100, y: 60 }, { x: 250, y: 160 }], "TB", source, below);
    expect(route).toEqual([
      { x: 100, y: 60 },
      { x: 100, y: 110 },
      { x: 250, y: 110 },
      { x: 250, y: 160 },
    ]);
  });

  it("is a straight line when the ends are aligned", () => {
    const aligned = { ...below, x: 0 };
    expect(orthogonalRoute([{ x: 100, y: 60 }, { x: 100, y: 110 }, { x: 100, y: 160 }], "TB", source, aligned)).toEqual([
      { x: 100, y: 60 },
      { x: 100, y: 160 },
    ]);
  });

  it("moves a forward edge's ends onto the bottom of the source and the top of the target", () => {
    // dagre clipped this start to the source's right side; the route leaves from the bottom.
    const route = orthogonalRoute([{ x: 200, y: 50 }, { x: 260, y: 120 }, { x: 300, y: 160 }], "TB", source, below);
    expect(route[0]).toEqual({ x: 186, y: 60 }); // inset from the corner
    expect(route[route.length - 1]).toEqual({ x: 300, y: 160 });
    expect(onRoute(route, { x: 260, y: 120 })).toBe(true); // the interior waypoint stays on the route
    expect(axisAligned(route)).toBe(true);
  });

  it("runs right, across and right in a horizontal layout", () => {
    const right = { x: 300, y: 100, width: 200, height: 60 };
    const route = orthogonalRoute([{ x: 200, y: 30 }, { x: 300, y: 130 }], "LR", source, right);
    expect(route).toEqual([
      { x: 200, y: 30 },
      { x: 250, y: 30 },
      { x: 250, y: 130 },
      { x: 300, y: 130 },
    ]);
  });

  it("keeps dagre's ends for a backward edge (a cycle)", () => {
    const route = orthogonalRoute([{ x: 340, y: 160 }, { x: 380, y: 110 }, { x: 190, y: 60 }], "TB", below, source);
    expect(route[0]).toEqual({ x: 340, y: 160 });
    expect(route[route.length - 1]).toEqual({ x: 190, y: 60 });
    expect(axisAligned(route)).toBe(true);
  });

  it("keeps every real layout's routes right-angled, through their label positions", () => {
    for (const raw of [referenceRaw(), modellingConstructsRaw()]) {
      for (const direction of ["TB", "LR"] as const) {
        const laid = layoutGraph(presentGraph(buildGraph(validated(raw)), [], new Set()), direction);
        const boxes = new Map(laid.nodes.map((n) => [n.id, n]));
        for (const edge of laid.edges) {
          const route = orthogonalRoute(edge.points, direction, boxes.get(edge.source), boxes.get(edge.target));
          expect(axisAligned(route), `${edge.id} ${direction}`).toBe(true);
          if (edge.labelPosition) expect(onRoute(route, edge.labelPosition), `${edge.id} label ${direction}`).toBe(true);
        }
      }
    }
  });
});

describe("roundedPath", () => {
  it("draws straight runs with a rounded corner at each bend", () => {
    expect(roundedPath([{ x: 0, y: 0 }, { x: 0, y: 50 }, { x: 100, y: 50 }])).toBe("M0,0 L0,42 Q0,50 8,50 L100,50");
  });

  it("shrinks the corner when a run is shorter than two radii", () => {
    expect(roundedPath([{ x: 0, y: 0 }, { x: 0, y: 6 }, { x: 100, y: 6 }])).toBe("M0,0 L0,3 Q0,6 3,6 L100,6");
  });

  it("is a plain line for two points and empty for fewer", () => {
    expect(roundedPath([{ x: 0, y: 0 }, { x: 0, y: 10 }])).toBe("M0,0 L0,10");
    expect(roundedPath([{ x: 0, y: 0 }])).toBe("");
  });
});

/** Whether a point lies on one of the route's segments. */
function onRoute(route: Point[], p: Point): boolean {
  return route.slice(1).some((b, i) => {
    const a = route[i]!;
    const within = (v: number, lo: number, hi: number) => v >= Math.min(lo, hi) - 0.5 && v <= Math.max(lo, hi) + 0.5;
    return (Math.abs(a.x - b.x) < 0.5 && Math.abs(p.x - a.x) < 0.5 && within(p.y, a.y, b.y)) || (Math.abs(a.y - b.y) < 0.5 && Math.abs(p.y - a.y) < 0.5 && within(p.x, a.x, b.x));
  });
}
