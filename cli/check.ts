/**
 * Validation and scenario checks for the CLI. Uses the same discovery code as the
 * interface (web/src/lib/discovery.ts), so the CLI reports exactly the problems the
 * interface shows.
 */
import { checkExpectations, simulate } from "../engine/simulator";
import { discoverSystems, type Problem, type SystemEntry } from "../web/src/lib/discovery";
import type { Workspace } from "./workspace/resolve";
import { scanSystems } from "./workspace/scan";

export class UsageError extends Error {}

/** Every system in the workspace (or only `only`), discovered exactly as the interface does. */
export async function loadEntries(workspace: Workspace, only?: string): Promise<SystemEntry[]> {
  const scan = await scanSystems(workspace.systemsDir);
  const entries = discoverSystems(scan.files, scan.unreadable);
  if (only === undefined) return entries;
  const entry = entries.find((e) => e.dir === only);
  if (!entry) {
    const names = entries.map((e) => e.dir).join(", ") || "none";
    throw new UsageError(`No system "${only}" in ${workspace.systemsDir}. Systems: ${names}.`);
  }
  return [entry];
}

export interface EntryReport {
  dir: string;
  problems: Problem[];
  warnings: string[];
}

/** Everything that makes a system fail validation: errors, warnings and presentation problems. */
export function validationReport(entry: SystemEntry): EntryReport {
  return {
    dir: entry.dir,
    problems: [...entry.systemProblems, ...entry.scenarioProblems, ...entry.presentationProblems],
    warnings: entry.warnings.map((w) => w.message),
  };
}

export interface ScenarioReport {
  name: string;
  failures: string[];
}

export function runScenarios(entry: SystemEntry): ScenarioReport[] {
  return entry.scenarios.map((scenario) => ({
    name: scenario.name,
    failures: checkExpectations(simulate(entry.definition, scenario), scenario.expect),
  }));
}

export function printValidation(report: EntryReport, log: (line: string) => void): boolean {
  const ok = report.problems.length === 0 && report.warnings.length === 0;
  log(`${ok ? "✓" : "✗"} ${report.dir}`);
  for (const p of report.problems) log(`    ${p.file}  ${p.path}  ${p.message}`);
  for (const w of report.warnings) log(`    warning  ${w}`);
  return ok;
}
