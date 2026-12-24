/**
 * Generic smoke test over every editable system in systems/: the graph builds, both
 * layouts succeed, every scenario converts through the run-config model unchanged,
 * and every trace maps onto existing graph nodes and edges. It also checks the optional
 * presentation.json: it has no problems, it cannot change simulation results, and every
 * trace maps onto the collapsed and expanded presentations in both layouts. No
 * system-specific assertions, so new systems are covered automatically.
 */
import { readdirSync, readFileSync, existsSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { simulate } from "../../../engine/simulator";
import { discoverSystems } from "./discovery";
import { mapExecution } from "./execution";
import { presentGraph, presentOverlay } from "./collapse";
import { mergeOutcomes } from "./outcomes";
import { buildGraph } from "./graph";
import { layoutGraph } from "./layout";
import { validatePresentation } from "./presentation";
import { configFromScenario, toEngineScenario } from "./runConfig";
import { layoutSwimlanes } from "./swimlanes";

const ROOT = new URL("../../../systems/", import.meta.url);
const files: Record<string, string> = {};
for (const dir of readdirSync(ROOT)) {
  for (const file of ["system.json", "scenarios.json", "presentation.json"]) {
    const url = new URL(`${dir}/${file}`, ROOT);
    if (existsSync(url)) files[`${dir}/${file}`] = readFileSync(url, "utf8");
  }
}
const entries = discoverSystems(files);
const withoutPresentation = discoverSystems(Object.fromEntries(Object.entries(files).filter(([k]) => !k.endsWith("/presentation.json"))));

function deepFreeze<T>(value: T): T {
  if (value && typeof value === "object") {
    for (const v of Object.values(value)) deepFreeze(v);
    Object.freeze(value);
  }
  return value;
}

it("discovers at least two systems", () => {
  expect(entries.length).toBeGreaterThanOrEqual(2);
});

describe.each(entries.map((e) => [e.dir, e] as const))("%s", (_dir, entry) => {
  it("is valid and has scenarios", () => {
    expect(entry.systemProblems).toEqual([]);
    expect(entry.scenarioProblems).toEqual([]);
    expect(entry.scenarios.length).toBeGreaterThan(0);
  });
  if (!entry.system) return;
  const system = entry.system;
  const graph = buildGraph(system, entry.warnings);
  const edgeIds = new Set(graph.edges.map((e) => e.id));
  const nodeIds = new Set(graph.nodes.map((n) => n.id));

  it("lays out in both directions", () => {
    for (const dir of ["LR", "TB"] as const) expect(layoutGraph(graph, dir).nodes).toHaveLength(system.nodes.length);
  });

  it.each(entry.scenarios.map((s) => [s.name, s] as const))("scenario %s maps onto the graph", (_name, scenario) => {
    const converted = toEngineScenario(system, configFromScenario(system, scenario));
    expect(converted.ok).toBe(true);
    if (!converted.ok) return;
    expect(converted.scenario.input).toEqual(scenario.input);
    expect(converted.scenario.mocks).toEqual(scenario.mocks);
    const overlay = mapExecution(simulate(entry.definition, converted.scenario));
    for (const id of overlay.executedEdges) expect(edgeIds.has(id), id).toBe(true);
    for (const id of overlay.pathNodes) expect(nodeIds.has(id), id).toBe(true);
  });

  // ---- presentation.json -------------------------------------------------
  const subprocesses = entry.subprocesses;
  const presentations = [
    ["expanded", presentGraph(graph, subprocesses, new Set())],
    ["collapsed", presentGraph(graph, subprocesses, new Set(subprocesses.map((s) => s.id)))],
    // Presenter's "group outcomes by result", over both of the above.
    ["expanded, outcomes merged", mergeOutcomes(presentGraph(graph, subprocesses, new Set()))],
    ["collapsed, outcomes merged", mergeOutcomes(presentGraph(graph, subprocesses, new Set(subprocesses.map((s) => s.id))))],
  ] as const;

  it("has no presentation problems", () => {
    expect(entry.presentationProblems).toEqual([]);
  });

  it("presentation metadata does not affect the definition, revision or simulation", () => {
    const bare = withoutPresentation.find((e) => e.dir === entry.dir)!;
    expect(bare.system).toEqual(entry.system);
    expect(bare.revision).toBe(entry.revision);
    const definition = deepFreeze(structuredClone(entry.definition));
    for (const scenario of entry.scenarios) {
      const before = simulate(definition, scenario);
      validatePresentation(system, entry.presentationRaw);
      for (const [, p] of presentations) layoutSwimlanes(p, "TB");
      expect(simulate(definition, scenario)).toEqual(before);
      expect(simulate(bare.definition, scenario)).toEqual(before);
    }
  });

  it("the expanded presentation is the original graph", () => {
    const [, expanded] = presentations[0];
    expect(expanded.nodes.map((n) => { const { frame: _f, ...rest } = n as typeof n & { frame?: string }; return rest; })).toEqual(graph.nodes);
    expect(expanded.edges.map((e) => e.underlying)).toEqual(graph.edges.map((e) => [e.id]));
  });

  describe.each(presentations)("%s presentation", (_name, presented) => {
    const presentedNodes = new Set(presented.nodes.map((n) => n.id));
    const presentedEdges = new Map(presented.edges.map((e) => [e.id, e]));

    it("lays out as a flow and as swimlanes in both directions", () => {
      for (const dir of ["LR", "TB"] as const) {
        expect(layoutGraph(presented, dir).nodes).toHaveLength(presented.nodes.length);
        const lanes = layoutSwimlanes(presented, dir);
        expect(lanes.nodes).toHaveLength(presented.nodes.length);
        for (const n of lanes.nodes) {
          const lane = lanes.lanes.find((l) => l.id === (n.component?.id ?? "__no-component__"))!;
          const c = dir === "TB" ? n.x + n.width / 2 : n.y + n.height / 2;
          const [start, size] = dir === "TB" ? [lane.x, lane.width] : [lane.y, lane.height];
          expect(c > start && c < start + size, n.id).toBe(true);
        }
      }
    });

    it.each(entry.scenarios.map((s) => [s.name, s] as const))("scenario %s maps onto it", (_name, scenario) => {
      const overlay = mapExecution(simulate(entry.definition, scenario));
      const lifted = presentOverlay(overlay, presented);
      for (const id of lifted.pathNodes) expect(presentedNodes.has(id), id).toBe(true);
      for (const id of lifted.executedEdges) expect(presentedEdges.has(id), id).toBe(true);
      // Every executed transition is either internal to a collapsed subprocess or shown.
      for (const id of overlay.executedEdges) {
        const original = graph.edges.find((e) => e.id === id)!;
        const owner = presented.ownerOf.get(original.source)!;
        const internal = owner !== original.source && owner === presented.ownerOf.get(original.target);
        const shown = presented.edges.some((e) => e.underlying.includes(id) && lifted.executedEdges.has(e.id));
        expect(internal || shown, id).toBe(true);
      }
    });
  });
});
