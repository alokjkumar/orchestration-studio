import { describe, expect, it } from "vitest";
import { simulate } from "../../../engine/simulator";
import { callExecuted, presentGraph } from "./collapse";
import { mapExecution } from "./execution";
import { buildGraph } from "./graph";
import { intersects, placeFrames } from "./layout";
import { validatePresentation } from "./presentation";
import { layoutSwimlanes, NO_COMPONENT_LANE } from "./swimlanes";
import { referencePresentation, referenceRaw, sameTargetSystem, validated } from "./test-fixtures";

const raw = referenceRaw();
const system = validated(raw);
const graph = buildGraph(system);
const { subprocesses } = validatePresentation(system, referencePresentation());

const centreIn = (lane: { x: number; y: number; width: number; height: number }, r: { x: number; y: number; width: number; height: number }) => {
  const cx = r.x + r.width / 2;
  const cy = r.y + r.height / 2;
  return cx > lane.x && cx < lane.x + lane.width && cy > lane.y && cy < lane.y + lane.height;
};

describe.each([
  ["expanded", new Set<string>()],
  ["collapsed", new Set(subprocesses.map((s) => s.id))],
])("layoutSwimlanes (%s)", (_name, collapsed) => {
  const presented = presentGraph(graph, subprocesses, collapsed);
  for (const direction of ["TB", "LR"] as const) {
    const laid = layoutSwimlanes(presented, direction);
    const lane = (id: string) => laid.lanes.find((l) => l.id === id)!;

    it(`${direction}: has one lane per registry component, in order`, () => {
      expect(laid.lanes.map((l) => l.id)).toEqual(system.components.map((c) => c.id));
    });

    it(`${direction}: places every node in its owning component's lane`, () => {
      for (const n of laid.nodes) expect(centreIn(lane(n.component!.id), n), n.id).toBe(true);
    });

    it(`${direction}: places a call stub in the TARGET lane, joined from the caller`, () => {
      expect(laid.stubs.length).toBeGreaterThan(0);
      for (const stub of laid.stubs) {
        expect(centreIn(lane(stub.call.target!.id), stub), stub.id).toBe(true);
        const edge = laid.callEdges.find((e) => e.target === stub.id)!;
        expect(edge.source).toBe(stub.callerId);
      }
    });

    it(`${direction}: never overlaps nodes or stubs`, () => {
      const items = [...laid.nodes, ...laid.stubs];
      for (let i = 0; i < items.length; i++) for (let j = i + 1; j < items.length; j++) expect(intersects(items[i]!, items[j]!), `${items[i]!.id} / ${items[j]!.id}`).toBe(false);
    });

    it(`${direction}: keeps routes of edges within a lane inside that lane`, () => {
      for (const e of laid.edges) {
        if (e.anchors) continue;
        const l = lane(laid.nodes.find((n) => n.id === e.edge.source)!.component!.id);
        for (const p of e.points) {
          if (direction === "TB") expect(p.x >= l.x && p.x <= l.x + l.width, e.edge.id).toBe(true);
          else expect(p.y >= l.y && p.y <= l.y + l.height, e.edge.id).toBe(true);
        }
      }
    });

    it(`${direction}: draws frames only when they cover nothing but members`, () => {
      const placed = placeFrames(presented.frames, [...laid.nodes, ...laid.stubs]);
      for (const f of placed.filter((p) => p.style === "frame")) {
        for (const item of [...laid.nodes, ...laid.stubs]) if (!f.members.includes(item.id)) expect(intersects(f.rect, item), `${f.id} covers ${item.id}`).toBe(false);
      }
    });
  }
});

describe("layoutSwimlanes stubs and lanes", () => {
  it("omits stubs filtered out (e.g. calls that did not run in the executed-path view)", () => {
    const overlay = mapExecution(simulate(raw, { input: { amount: -1 } }));
    const presented = presentGraph(graph, subprocesses, new Set(subprocesses.map((s) => s.id)));
    const laid = layoutSwimlanes(presented, "TB", { includeCall: (c) => callExecuted(c, overlay) });
    expect(laid.stubs).toEqual([]);
    const all = layoutSwimlanes(presented, "TB");
    expect(all.stubs.map((s) => s.call.operationId).sort()).toEqual(["getBalance", "reserveFunds", "screenTransaction"]);
  });

  it("adds a 'No component' lane only when a node has no owner", () => {
    const sys = validated(sameTargetSystem()); // "check" and "done" have no component
    const laid = layoutSwimlanes(presentGraph(buildGraph(sys), [], new Set()), "TB");
    expect(laid.lanes.map((l) => l.id)).toEqual(["svc", NO_COMPONENT_LANE]);
    expect(layoutSwimlanes(presentGraph(graph, [], new Set()), "TB").lanes.some((l) => l.id === NO_COMPONENT_LANE)).toBe(false);
  });

  it("keeps a self-call's stub clear of its caller", () => {
    const sys = validated(sameTargetSystem()); // svc calls svc
    const laid = layoutSwimlanes(presentGraph(buildGraph(sys), [], new Set()), "TB");
    const stub = laid.stubs[0]!;
    expect(intersects(stub, laid.nodes.find((n) => n.id === "call")!)).toBe(false);
  });
});

describe("placeFrames", () => {
  const frame = { id: "f", label: "F", members: ["a", "b"], entry: "a" };
  const a = { id: "a", x: 0, y: 0, width: 100, height: 40 };
  const b = { id: "b", x: 0, y: 200, width: 100, height: 40 };

  it("draws a box around the members when nothing else is inside it", () => {
    const [placed] = placeFrames([frame], [a, b]);
    expect(placed!.style).toBe("frame");
    expect(intersects(placed!.rect, a) && intersects(placed!.rect, b)).toBe(true);
  });

  it("falls back to a header tag at the entry when a box would enclose a non-member", () => {
    const intruder = { id: "x", x: 10, y: 100, width: 80, height: 40 };
    const [placed] = placeFrames([frame], [a, b, intruder]);
    expect(placed!.style).toBe("tag");
    expect(intersects(placed!.rect, intruder)).toBe(false);
    expect(placed!.rect.y + placed!.rect.height).toBeLessThanOrEqual(a.y);
  });
});
