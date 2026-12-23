/**
 * Helpers for SYSTEM SCENARIO tests: they load the real, editable definitions in
 * systems/. Framework tests (engine, validation) must not import this module.
 */
import { existsSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { loadJson } from "./helpers";

export const SYSTEMS_DIR = join(import.meta.dirname, "..", "systems");

/** Every directory under systems/ that contains a system.json. */
export function listSystems(): string[] {
  return readdirSync(SYSTEMS_DIR, { withFileTypes: true })
    .filter((entry) => entry.isDirectory() && existsSync(join(SYSTEMS_DIR, entry.name, "system.json")))
    .map((entry) => entry.name)
    .sort();
}

/** A fresh, mutable copy of systems/<name>/system.json. */
export function loadSystem(name: string): any {
  return loadJson(join(SYSTEMS_DIR, name, "system.json"));
}

/** systems/<name>/scenarios.json, or undefined if the system has none. */
export function loadScenarios(name: string): unknown {
  const path = join(SYSTEMS_DIR, name, "scenarios.json");
  return existsSync(path) ? loadJson(path) : undefined;
}
