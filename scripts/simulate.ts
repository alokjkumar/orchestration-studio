/**
 * CLI: run one scenario of a system and print the execution trace.
 *
 *   npm run simulate -- <scenario-name> [--system <dir>] [--json]
 *   npm run simulate -- --list [--system <dir>]
 *
 * Exit codes: 0 result meets the scenario's expectations, 1 it does not, 2 usage, file or validation errors.
 */
import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { validateScenarioFile, validateSystem } from "../engine/schema";
import { checkExpectations, simulate } from "../engine/simulator";
import type { Operand, ScenarioDefinition, SimulationResult, TraceEntry, ValidationIssue } from "../engine/types";

const DEFAULT_SYSTEM = join(import.meta.dirname, "..", "systems", "transaction-processing");

function main(): number {
  let args: ReturnType<typeof parse>;
  try {
    args = parse();
  } catch (err) {
    return usage((err as Error).message);
  }
  const { values, positionals } = args;
  const systemDir = resolve(values.system ?? DEFAULT_SYSTEM);

  const definition = readJson(join(systemDir, "system.json"));
  const scenarioJson = readJson(join(systemDir, "scenarios.json"));
  if (definition === undefined || scenarioJson === undefined) return 2;

  const validation = validateSystem(definition);
  if (!validation.ok) return fail("System definition is invalid", validation.errors);
  const scenarioFile = validateScenarioFile(validation.system, scenarioJson);
  if (!scenarioFile.ok) return fail("Scenario file is invalid", scenarioFile.errors);
  const { scenarios } = scenarioFile;

  if (values.list || positionals.length === 0) {
    console.log(`Scenarios for ${validation.system.name}:`);
    for (const s of scenarios) console.log(`  ${s.name.padEnd(26)} ${s.description ?? ""}`);
    if (!values.list) console.log("\nUsage: npm run simulate -- <scenario-name> [--system <dir>] [--json]");
    return values.list ? 0 : 2;
  }

  const scenario = scenarios.find((s) => s.name === positionals[0]);
  if (!scenario) return usage(`Unknown scenario "${positionals[0]}". Use --list to see available scenarios.`);

  const result = simulate(definition, scenario);
  if (values.json) {
    console.log(JSON.stringify(result, null, 2));
  } else {
    printResult(validation.system.name, scenario, result);
  }
  return checkExpectations(result, scenario.expect).length === 0 ? 0 : 1;
}

function parse() {
  return parseArgs({
    allowPositionals: true,
    options: {
      system: { type: "string" },
      json: { type: "boolean", default: false },
      list: { type: "boolean", default: false },
    },
  });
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
      break;
    case "decision":
      detail(`${operand(entry.left)} ${entry.op} ${operand(entry.right)} → ${entry.result}`);
      break;
    case "action":
      detail(`${entry.action}(${entry.args.map(operand).join(", ")}) = ${entry.result} → state.${entry.assignTo}`);
      break;
    case "wait":
      detail(`⏸ suspended, waiting for event ${entry.event.id} (${entry.event.label})`);
      break;
    case "resume":
      detail(`▶ resumed (suspended at step ${entry.suspendedAtStep}) with event ${entry.event.id} ${JSON.stringify(entry.payload)}`);
      break;
    case "outcome":
      detail(`result: ${entry.result}${entry.reason ? `, reason: ${entry.reason}` : ""}`);
      break;
    default:
      break;
  }
  for (const c of entry.stateChanges) detail(`state.${c.key}: ${fmt(c.before)} → ${fmt(c.after)}`);
  if (entry.transition) detail(`${entry.transition.via} → ${entry.transition.to}`);
}

function operand(o: Operand): string {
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

function usage(message: string): number {
  console.error(message);
  console.error("Usage: npm run simulate -- <scenario-name> [--system <dir>] [--json] | --list");
  return 2;
}

process.exitCode = main();
