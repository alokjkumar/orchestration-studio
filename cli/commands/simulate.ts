/**
 * `orchestration-studio simulate <scenario> [--system <name|dir>] [--json]` and
 * `orchestration-studio list [--system <name|dir>]`: run one scenario and print its
 * execution trace, or list a system's scenarios.
 *
 * Exit codes: 0 the result meets the scenario's expectations, 1 it does not,
 * 2 usage, file or validation errors.
 */
import { existsSync, readFileSync, statSync } from "node:fs";
import { join, resolve } from "node:path";
import { validateScenarioFile, validateSystem } from "../../engine/schema";
import { checkExpectations, simulate } from "../../engine/simulator";
import type { EvaluatedCondition, Operand, ScenarioDefinition, SimulationResult, TraceEntry, ValidationIssue } from "../../engine/types";
import { resolveWorkspace, WorkspaceError } from "../workspace/resolve";
import { SYSTEM_DIR_NAME } from "../workspace/scan";
import { listSystems } from "../../testing/index";

export interface SimulateArgs {
  scenario?: string;
  system?: string;
  json: boolean;
  list: boolean;
  /** Used when --system is not given (the framework repo's `npm run simulate` default). */
  defaultSystemDir?: string;
  /** How to show usage in messages. */
  usageLine?: string;
}

const USAGE = "orchestration-studio simulate <scenario> [--system <name>] [--json] | orchestration-studio list [--system <name>]";

/**
 * Resolve --system to a system directory: a system name in the current workspace, or a
 * path to a directory containing system.json. Without --system, a workspace with exactly
 * one system uses it.
 */
export function resolveSystemDir(system: string | undefined, defaultDir?: string): string {
  if (system === undefined) {
    if (defaultDir) return defaultDir;
    const workspace = resolveWorkspace(".");
    const names = listSystems(workspace.root);
    if (names.length === 1) return join(workspace.systemsDir, names[0]!);
    throw new WorkspaceError(names.length === 0 ? `No systems in ${workspace.systemsDir}.` : `Several systems in this workspace; choose one with --system <name>: ${names.join(", ")}.`);
  }
  if (SYSTEM_DIR_NAME.test(system) && !system.includes(".")) {
    try {
      const workspace = resolveWorkspace(".");
      const dir = join(workspace.systemsDir, system);
      if (existsSync(join(dir, "system.json"))) return dir;
    } catch {
      // Not in a workspace: fall through and treat it as a path.
    }
  }
  const dir = resolve(system);
  if (existsSync(join(dir, "system.json")) && statSync(dir).isDirectory()) return dir;
  throw new WorkspaceError(`No system "${system}": it is neither a system in this workspace's systems/ nor a directory containing system.json.`);
}

export function runSimulate(args: SimulateArgs): number {
  const usageLine = args.usageLine ?? USAGE;
  let systemDir: string;
  try {
    systemDir = resolveSystemDir(args.system, args.defaultSystemDir);
  } catch (err) {
    return usage((err as Error).message, usageLine);
  }

  const definition = readJson(join(systemDir, "system.json"));
  const scenarioJson = readJson(join(systemDir, "scenarios.json"));
  if (definition === undefined || scenarioJson === undefined) return 2;

  const validation = validateSystem(definition);
  if (!validation.ok) return fail("System definition is invalid", validation.errors);
  const scenarioFile = validateScenarioFile(validation.system, scenarioJson);
  if (!scenarioFile.ok) return fail("Scenario file is invalid", scenarioFile.errors);
  const { scenarios } = scenarioFile;

  if (args.list || args.scenario === undefined) {
    console.log(`Scenarios for ${validation.system.name}:`);
    for (const s of scenarios) console.log(`  ${s.name.padEnd(26)} ${s.description ?? ""}`);
    if (!args.list) console.log(`\nUsage: ${usageLine}`);
    return args.list ? 0 : 2;
  }

  const scenario = scenarios.find((s) => s.name === args.scenario);
  if (!scenario) return usage(`Unknown scenario "${args.scenario}". Use --list to see available scenarios.`, usageLine);

  const result = simulate(definition, scenario);
  if (args.json) {
    console.log(JSON.stringify(result, null, 2));
  } else {
    printResult(validation.system.name, scenario, result);
  }
  return checkExpectations(result, scenario.expect).length === 0 ? 0 : 1;
}

// ---------------------------------------------------------------------------
// Output
// ---------------------------------------------------------------------------

function printResult(systemName: string, scenario: ScenarioDefinition, result: SimulationResult): void {
  console.log(`System:    ${systemName}`);
  console.log(`Scenario:  ${scenario.name}${scenario.description ? ` (${scenario.description})` : ""}`);
  if (result.input) console.log(`Input:     ${formatRecord(result.input)}`);
  for (const w of result.warnings) console.log(`Warning:   ${w.message}`);

  if (result.trace.length > 0) {
    console.log("\nExecution trace");
    for (const entry of result.trace) printEntry(entry);
  }

  if (result.stateChanges.length > 0) {
    console.log("\nState changes");
    for (const c of result.stateChanges) {
      console.log(`  step ${String(c.step).padStart(2)}  ${c.nodeId.padEnd(28)} ${c.key}: ${fmt(c.before)} → ${fmt(c.after)}`);
    }
  }

  console.log();
  if (result.status === "completed") {
    const reason = result.outcome.reason ? ` (reason: ${result.outcome.reason})` : "";
    console.log(`Outcome:   ${result.outcome.result.toUpperCase()}${reason} after ${result.steps} steps`);
  } else if (result.status === "suspended") {
    console.log(`Suspended: at node "${result.waiting.nodeId}" after ${result.steps} steps, waiting for event "${result.waiting.event.id}" (${result.waiting.event.label})`);
  } else {
    console.log(`Error:     ${result.error.code}${result.error.nodeId ? ` at node "${result.error.nodeId}"` : ""}`);
    console.log(`           ${result.error.message}`);
    for (const issue of result.error.issues ?? []) console.log(`           - ${issue.path}: ${issue.message}`);
  }
  if (result.finalState) console.log(`Final state: ${formatRecord(result.finalState)}`);

  const unmet = checkExpectations(result, scenario.expect);
  console.log(`Expectation: ${unmet.length === 0 ? "met" : "NOT MET"}`);
  for (const failure of unmet) console.log(`  - ${failure}`);
}

function responseSourceText(entry: Extract<TraceEntry, { nodeType: "service" }>): string {
  if (entry.responseSource === "sequence") return `mock sequence ${entry.invocation}/${entry.sequenceLength}`;
  return `${entry.responseSource} mock`;
}

function printEntry(entry: TraceEntry): void {
  const component = entry.component ? `  [${entry.component.label}]` : "";
  console.log(`  ${String(entry.step).padStart(2)}. ${entry.nodeType.padEnd(11)} ${entry.label}${component}`);
  const detail = (text: string) => console.log(`        ${text}`);

  switch (entry.nodeType) {
    case "service":
      detail(`call ${entry.target.label}.${entry.operation.id} #${entry.invocation}`);
      if (entry.request) {
        detail(`  request: ${Object.entries(entry.request).map(([field, value]) => `${field}: ${operand(value)}`).join(", ")}`);
      }
      detail(`  → ${JSON.stringify(entry.response)} (${responseSourceText(entry)})`);
      if (entry.retry) detail(`  attempt ${entry.retry.attempt}/${entry.retry.maxAttempts}${entry.retry.exhausted ? " · retries exhausted" : ""}`);
      break;
    case "decision":
      if (entry.form === "binary") {
        for (const line of conditionLines(entry.condition)) detail(line);
      } else if (entry.form === "match") {
        detail(`match ${entry.value.ref} = ${entry.value.missing ? "(absent)" : fmt(entry.value.value)} → ${entry.matched === "otherwise" ? "otherwise" : `case ${entry.matched + 1}`}`);
      } else {
        for (const rule of entry.rules) {
          detail(`rule ${rule.index + 1}:`);
          for (const line of conditionLines(rule.condition)) detail(`  ${line}`);
        }
        if (entry.matched === "otherwise") detail("no rule applied → otherwise");
      }
      break;
    case "stateUpdate":
      for (const [key, value] of Object.entries(entry.values)) if (value.fn) detail(`${key} = ${operand(value)} = ${fmt(value.value)}`);
      break;
    case "wait":
      detail(`⏸ suspended, waiting for event ${entry.event.id} (${entry.event.label})`);
      break;
    case "resume":
      detail(`▶ resumed (suspended at step ${entry.suspendedAtStep}) with event ${entry.event.id} ${JSON.stringify(entry.payload)}`);
      break;
    case "outcome":
      detail(`result: ${entry.result}${entry.reason ? `, reason: ${entry.reason}` : ""}`);
      for (const [key, value] of Object.entries(entry.values ?? {})) if (value.fn) detail(`${key} = ${operand(value)} = ${fmt(value.value)}`);
      break;
    default:
      break;
  }
  for (const c of entry.stateChanges) detail(`state.${c.key}: ${fmt(c.before)} → ${fmt(c.after)}`);
  if (entry.transition) detail(`${entry.transition.via} → ${entry.transition.to}`);
}

/** An evaluated condition, one comparison per line, indented by nesting; skipped parts are marked. */
function conditionLines(c: EvaluatedCondition, depth = 0): string[] {
  const pad = "  ".repeat(depth);
  if (!c.evaluated) return [`${pad}(not evaluated)`];
  if ("all" in c || "any" in c) {
    const parts = "all" in c ? c.all : c.any;
    return [`${pad}${"all" in c ? "all of" : "any of"} → ${c.result}`, ...parts.flatMap((p) => conditionLines(p, depth + 1))];
  }
  if ("not" in c) return [`${pad}not → ${c.result}`, ...conditionLines(c.not, depth + 1)];
  return [`${pad}${operand(c.left)} ${c.op} ${operand(c.right)} → ${c.result}`];
}

function operand(o: Operand, nested = false): string {
  if (o.fn && o.args) {
    const text = `${operand(o.args[0]!, true)} ${o.fn === "add" ? "+" : "-"} ${operand(o.args[1]!, true)}`;
    return nested ? `(${text})` : text;
  }
  if (o.type !== undefined) {
    // Left operand of "hasType": show the actual type, and the value when there is one.
    const shown = o.type === "missing" || o.type === "object" || o.type === "array" ? o.type : `${fmt(o.value)}: ${o.type}`;
    return `${o.ref} (${shown})`;
  }
  return o.ref ? `${o.ref} (${fmt(o.value)})` : fmt(o.value);
}

function fmt(value: unknown): string {
  return JSON.stringify(value);
}

function formatRecord(record: Record<string, unknown>): string {
  return Object.entries(record)
    .map(([k, v]) => `${k}=${fmt(v)}`)
    .join(" ");
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function readJson(path: string): unknown {
  try {
    return JSON.parse(readFileSync(path, "utf8"));
  } catch (err) {
    console.error(`Could not read ${path}: ${(err as Error).message}`);
    return undefined;
  }
}

function fail(title: string, issues: ValidationIssue[]): number {
  console.error(`${title}:`);
  for (const issue of issues) console.error(`  - ${issue.path}: ${issue.message}`);
  return 2;
}

function usage(message: string, usageLine: string): number {
  console.error(message);
  console.error(`Usage: ${usageLine}`);
  return 2;
}
