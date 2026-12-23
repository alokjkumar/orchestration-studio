/**
 * Turns the raw file map ("<dir>/system.json" → text) into one entry per system
 * directory: parsed, validated with the engine, ready for the UI. Pure: no Vite,
 * no React, no I/O. A directory is listed even when its files are broken, so the
 * user can see what is wrong while Claude Code is mid-edit.
 */
import { validateScenarioFile, validateSystem } from "../../../engine/schema";
import type { ScenarioDefinition, SystemDefinition, ValidationWarning } from "../../../engine/types";
import { validatePresentation, type Subprocess } from "./presentation";
import type { RawFiles } from "./store";

export interface Problem {
  file: "system.json" | "scenarios.json" | "presentation.json";
  path: string;
  message: string;
}

export interface SystemEntry {
  /** Directory name under systems/; the stable identity used for selection. */
  dir: string;
  /** Display name: the definition's name when it parses, else the directory. */
  name: string;
  /**
   * Changes whenever system.json or scenarios.json changes. presentation.json is
   * deliberately excluded: a grouping edit re-draws the diagram but never touches the
   * simulation session.
   */
  revision: string;
  /** The parsed system.json, when it is valid JSON (it may still fail validation). */
  definition: unknown;
  /** The validated definition, or null when system.json is missing, malformed or invalid. */
  system: SystemDefinition | null;
  warnings: ValidationWarning[];
  /** Problems in system.json; non-empty means the system cannot be simulated. */
  systemProblems: Problem[];
  scenarios: ScenarioDefinition[];
  /** Problems in scenarios.json; the system can still be shown and run with defaults. */
  scenarioProblems: Problem[];
  /** The parsed presentation.json (undefined when absent or not valid JSON). */
  presentationRaw: unknown;
  /** Valid subprocesses (validated against `system`; empty while it is invalid). */
  subprocesses: Subprocess[];
  /** Problems in presentation.json; they never block simulation. */
  presentationProblems: Problem[];
}

/**
 * `unreadable` lists files that exist but could not be read ("<dir>/<file>.json" → why).
 * Such a system is still listed, with those reasons as system problems, so it is shown
 * as broken (keeping its last valid version on screen) rather than as deleted.
 */
export function discoverSystems(files: RawFiles, unreadable: Record<string, string> = {}): SystemEntry[] {
  type Kind = "system" | "scenarios" | "presentation";
  const dirs = new Map<string, { texts: Partial<Record<Kind, string>>; unreadable: [Kind, string][] }>();
  const slot = (dir: string) => dirs.get(dir) ?? dirs.set(dir, { texts: {}, unreadable: [] }).get(dir)!;
  const parseKey = (key: string) => /^([^/]+)\/(system|scenarios|presentation)\.json$/.exec(key) as unknown as [string, string, Kind] | null;
  for (const [key, text] of Object.entries(files)) {
    const match = parseKey(key);
    if (match) slot(match[1]).texts[match[2]] = text;
  }
  for (const [key, reason] of Object.entries(unreadable)) {
    const match = parseKey(key);
    if (match) slot(match[1]).unreadable.push([match[2], reason]);
  }
  return [...dirs.entries()]
    .filter(([, f]) => f.texts.system !== undefined || f.unreadable.length > 0)
    .map(([dir, f]) =>
      f.unreadable.length > 0 ? unreadableEntry(dir, f.unreadable) : buildEntry(dir, f.texts.system!, f.texts.scenarios, f.texts.presentation),
    )
    .sort((a, b) => a.dir.localeCompare(b.dir));
}

/** A system with at least one file that could not be read: listed, not simulated. */
function unreadableEntry(dir: string, reasons: ["system" | "scenarios" | "presentation", string][]): SystemEntry {
  return {
    dir,
    name: dir,
    revision: hash(`unreadable\u0000${reasons.map(([k, r]) => `${k}:${r}`).join("\u0000")}`),
    definition: undefined,
    system: null,
    warnings: [],
    systemProblems: reasons.map(([kind, reason]) => ({ file: `${kind}.json` as Problem["file"], path: "(file)", message: reason })),
    scenarios: [],
    scenarioProblems: [],
    presentationRaw: undefined,
    subprocesses: [],
    presentationProblems: [],
  };
}

function buildEntry(dir: string, systemText: string, scenariosText: string | undefined, presentationText?: string): SystemEntry {
  const entry: SystemEntry = {
    dir,
    name: dir,
    revision: hash(`${systemText}\u0000${scenariosText ?? ""}`),
    definition: undefined,
    system: null,
    warnings: [],
    systemProblems: [],
    scenarios: [],
    scenarioProblems: [],
    presentationRaw: undefined,
    subprocesses: [],
    presentationProblems: [],
  };

  if (presentationText !== undefined) {
    const parsed = parseJson(presentationText);
    if (parsed.ok) entry.presentationRaw = parsed.value;
    else entry.presentationProblems.push({ file: "presentation.json", path: "(file)", message: parsed.message });
  }

  const parsedSystem = parseJson(systemText);
  if (!parsedSystem.ok) {
    entry.systemProblems.push({ file: "system.json", path: "(file)", message: parsedSystem.message });
    return entry;
  }
  entry.definition = parsedSystem.value;
  const name = (parsedSystem.value as { name?: unknown } | null)?.name;
  if (typeof name === "string" && name.trim()) entry.name = name;

  const validation = validateSystem(parsedSystem.value);
  if (!validation.ok) {
    entry.systemProblems.push(...validation.errors.map((e) => ({ file: "system.json" as const, ...e })));
    return entry;
  }
  entry.system = validation.system;
  entry.warnings = validation.warnings;
  if (entry.presentationRaw !== undefined) {
    const presentation = validatePresentation(validation.system, entry.presentationRaw);
    entry.subprocesses = presentation.subprocesses;
    entry.presentationProblems.push(...presentation.problems.map((p) => ({ file: "presentation.json" as const, path: p.path, message: p.message })));
  }

  if (scenariosText === undefined) {
    entry.scenarioProblems.push({ file: "scenarios.json", path: "(file)", message: "No scenarios.json in this directory." });
    return entry;
  }
  const parsedScenarios = parseJson(scenariosText);
  if (!parsedScenarios.ok) {
    entry.scenarioProblems.push({ file: "scenarios.json", path: "(file)", message: parsedScenarios.message });
    return entry;
  }
  const scenarioValidation = validateScenarioFile(validation.system, parsedScenarios.value);
  if (scenarioValidation.ok) entry.scenarios = scenarioValidation.scenarios;
  else entry.scenarioProblems.push(...scenarioValidation.errors.map((e) => ({ file: "scenarios.json" as const, ...e })));
  return entry;
}

type ParseResult = { ok: true; value: unknown } | { ok: false; message: string };

/** JSON.parse with a "line L, column C" location in the error message. */
export function parseJson(text: string): ParseResult {
  try {
    return { ok: true, value: JSON.parse(text) };
  } catch (err) {
    const raw = (err as Error).message;
    const position = /position (\d+)/.exec(raw);
    if (position && !/line \d+/.test(raw)) {
      const before = text.slice(0, Number(position[1]));
      const line = before.split("\n").length;
      const column = before.length - before.lastIndexOf("\n");
      return { ok: false, message: `Invalid JSON at line ${line}, column ${column}: ${raw}` };
    }
    return { ok: false, message: `Invalid JSON: ${raw}` };
  }
}

/** FNV-1a: a short, stable content fingerprint (not a security hash). */
function hash(text: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return (h >>> 0).toString(16).padStart(8, "0");
}
