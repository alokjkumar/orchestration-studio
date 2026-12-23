/**
 * Generic smoke test over every editable system in systems/: the graph builds, both
 * layouts succeed, every scenario converts through the run-config model unchanged,
 * and every trace maps onto existing graph nodes and edges. No system-specific
 * assertions, so new systems are covered automatically.
 */
import { readdirSync, readFileSync, existsSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { simulate } from "../../../engine/simulator";
import { discoverSystems } from "./discovery";
import { mapExecution } from "./execution";
import { buildGraph } from "./graph";
import { layoutGraph } from "./layout";
import { configFromScenario, toEngineScenario } from "./runConfig";

const ROOT = new URL("../../../systems/", import.meta.url);
const files: Record<string, string> = {};
for (const dir of readdirSync(ROOT)) {
  for (const file of ["system.json", "scenarios.json"]) {
    const url = new URL(`${dir}/${file}`, ROOT);
    if (existsSync(url)) files[`${dir}/${file}`] = readFileSync(url, "utf8");
  }
}
const entries = discoverSystems(files);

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
});
