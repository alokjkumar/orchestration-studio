/**
 * The framework repo's CLI wrapper: run one scenario of a system and print the
 * execution trace. The implementation is the package CLI's `simulate` command.
 *
 *   npm run simulate -- <scenario-name> [--system <dir|name>] [--json]
 *   npm run simulate -- --list [--system <dir|name>]
 *
 * Without --system, it uses systems/transaction-processing.
 * Exit codes: 0 result meets the scenario's expectations, 1 it does not, 2 usage, file or validation errors.
 */
import { join } from "node:path";
import { parseArgs } from "node:util";
import { runSimulate } from "../cli/commands/simulate";

const DEFAULT_SYSTEM = join(import.meta.dirname, "..", "systems", "transaction-processing");
const USAGE = "npm run simulate -- <scenario-name> [--system <dir>] [--json] | --list";

function main(): number {
  let parsed;
  try {
    parsed = parseArgs({
      allowPositionals: true,
      options: { system: { type: "string" }, json: { type: "boolean", default: false }, list: { type: "boolean", default: false } },
    });
  } catch (err) {
    console.error((err as Error).message);
    console.error(`Usage: ${USAGE}`);
    return 2;
  }
  const { values, positionals } = parsed;
  return runSimulate({
    scenario: positionals[0],
    system: values.system,
    json: values.json,
    list: values.list,
    defaultSystemDir: DEFAULT_SYSTEM,
    usageLine: USAGE,
  });
}

process.exitCode = main();
