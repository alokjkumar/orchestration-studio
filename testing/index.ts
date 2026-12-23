/**
 * `orchestration-studio/testing`: helpers for OPTIONAL custom TypeScript tests that sit
 * next to a system (`systems/<name>/<name>.test.ts`).
 *
 * Declarative scenarios in scenarios.json are the default way to test a system;
 * `orchestration-studio test` runs them without any TypeScript. Use these helpers only
 * for cross-scenario business invariants.
 *
 * Typical use, independent of where the workspace or the framework lives:
 *
 *   import { simulate } from "orchestration-studio";
 *   import { loadSystemDir } from "orchestration-studio/testing";
 *   const { name, definition, scenarios } = loadSystemDir(import.meta.dirname);
 *
 * This module does not depend on a test runner.
 */
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { basename, join, resolve } from "node:path";
import { validateScenarioFile, validateSystem } from "../engine/schema";
import type { ScenarioDefinition, SystemDefinition, ValidationIssue, ValidationWarning } from "../engine/types";

export interface LoadedSystem {
  /** The system's directory name (the last path segment). */
  name: string;
  /** Absolute path of the system directory. */
  dir: string;
  /** A fresh, mutable copy of the parsed system.json, exactly as written. */
  definition: any;
  /** The validated definition. */
  system: SystemDefinition;
  /** Validation warnings (e.g. unreachable nodes). */
  warnings: ValidationWarning[];
  /** The validated scenarios from scenarios.json (empty when the file is absent). */
  scenarios: ScenarioDefinition[];
}

export class SystemLoadError extends Error {
  constructor(
    message: string,
    readonly issues: ValidationIssue[] = [],
  ) {
    super(issues.length ? `${message}\n${issues.map((i) => `  - ${i.path}: ${i.message}`).join("\n")}` : message);
    this.name = "SystemLoadError";
  }
}

/** Read and parse a JSON file, naming the file in any error. */
export function readJsonFile(path: string): unknown {
  let text: string;
  try {
    text = readFileSync(path, "utf8");
  } catch (err) {
    throw new SystemLoadError(`Could not read ${path}: ${(err as Error).message}`);
  }
  try {
    return JSON.parse(text);
  } catch (err) {
    throw new SystemLoadError(`${path} is not valid JSON: ${(err as Error).message}`);
  }
}

/**
 * Load and validate the system in `dir` (usually `import.meta.dirname` of a test file in
 * that directory). Throws a SystemLoadError naming every problem when system.json or
 * scenarios.json is invalid.
 */
export function loadSystemDir(dir: string): LoadedSystem {
  const abs = resolve(dir);
  const definition = readJsonFile(join(abs, "system.json")) as any;
  const validation = validateSystem(definition);
  if (!validation.ok) throw new SystemLoadError(`${join(abs, "system.json")} is invalid:`, validation.errors);

  const scenariosPath = join(abs, "scenarios.json");
  let scenarios: ScenarioDefinition[] = [];
  if (existsSync(scenariosPath)) {
    const file = validateScenarioFile(validation.system, readJsonFile(scenariosPath));
    if (!file.ok) throw new SystemLoadError(`${scenariosPath} is invalid:`, file.errors);
    scenarios = file.scenarios;
  }
  return { name: basename(abs), dir: abs, definition, system: validation.system, warnings: validation.warnings, scenarios };
}

/** The names of every directory in `<workspaceRoot>/systems/` that contains a system.json, sorted. */
export function listSystems(workspaceRoot: string): string[] {
  const systemsDir = join(resolve(workspaceRoot), "systems");
  if (!existsSync(systemsDir)) return [];
  return readdirSync(systemsDir, { withFileTypes: true })
    .filter((e) => e.isDirectory() && existsSync(join(systemsDir, e.name, "system.json")))
    .map((e) => e.name)
    .sort();
}
