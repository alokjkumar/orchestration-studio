#!/usr/bin/env node
/**
 * The orchestration-studio command-line interface.
 *
 *   orchestration-studio init [dir] [--template <name>] [--system <name>] [--with-tests] [--git] [--package-spec <spec>]
 *   orchestration-studio open [dir] [--port <n>] [--no-browser]
 *   orchestration-studio validate [dir] [--system <name>]
 *   orchestration-studio test [dir] [--system <name>] [--scenarios-only]
 *   orchestration-studio simulate <scenario> [--system <name>] [--json]
 *   orchestration-studio list [--system <name>]
 *   orchestration-studio docs
 *   orchestration-studio --version
 *
 * Version delegation: when run inside a workspace that has its own installed
 * orchestration-studio (node_modules/orchestration-studio), a different copy of the CLI
 * (e.g. a global install) hands the command to that local copy, so the workspace's
 * pinned version is what runs. The hand-off sets ORCHESTRATION_STUDIO_DELEGATED, and a
 * delegated process never delegates again, so delegation cannot recurse.
 */
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, realpathSync } from "node:fs";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { UsageError } from "./check";
import { DELEGATED_ENV } from "./constants";
import { runInit, TEMPLATES } from "./commands/init";
import { runOpen } from "./commands/open";
import { runSimulate } from "./commands/simulate";
import { runTest } from "./commands/test";
import { runValidate } from "./commands/validate";
import { frameworkPackage, resolveWorkspace, WorkspaceError, type Workspace } from "./workspace/resolve";

const HELP = `Orchestration Studio: design, simulate and present how systems behave, in a local workspace.

Usage: orchestration-studio <command> [options]

Commands:
  init [dir]                 Create a workspace, or add the missing workspace files to an existing directory.
                             Never overwrites. --template <${TEMPLATES.join("|")}> --system <name>
                             --with-tests (adds vitest for optional custom tests) --git (runs git init)
                             --package-spec <spec> (devDependency spec to write; default: this exact version)
  open [dir]                 Serve the workspace's interface on 127.0.0.1.  --port <n> (default 5173) --no-browser
  validate [dir]             Check systems, scenarios and presentation files.  --system <name>
  test [dir]                 Run every scenario's expectations, then custom *.test.ts files.
                             --system <name> --scenarios-only (skip custom tests, which run workspace code)
  simulate <scenario>        Run one scenario and print its trace.  --system <name> --json
  list                       List a system's scenarios.  --system <name>
  docs                       Show where this version's user guide, modelling guide and reference are.

Options:
  --version                  Print the framework version.
  --help                     Show this help.

Exit codes: 0 success, 1 failures (invalid systems, unmet expectations), 2 usage or workspace errors.`;

const OPTIONS = {
  help: { type: "boolean", short: "h", default: false },
  version: { type: "boolean", short: "v", default: false },
  system: { type: "string" },
  template: { type: "string" },
  "with-tests": { type: "boolean", default: false },
  git: { type: "boolean", default: false },
  "package-spec": { type: "string" },
  port: { type: "string" },
  "no-browser": { type: "boolean", default: false },
  "scenarios-only": { type: "boolean", default: false },
  json: { type: "boolean", default: false },
  list: { type: "boolean", default: false },
} as const;

async function main(argv: string[]): Promise<number> {
  let parsed;
  try {
    parsed = parseArgs({ args: argv, allowPositionals: true, options: OPTIONS, strict: true });
  } catch (err) {
    return usage((err as Error).message);
  }
  const { values, positionals } = parsed;
  const [command, ...rest] = positionals;
  const framework = frameworkPackage();

  if (values.version) {
    console.log(framework.version);
    return 0;
  }
  if (values.help || command === undefined || command === "help") {
    console.log(HELP);
    return command === undefined && !values.help ? 2 : 0;
  }

  // Commands that act on an existing workspace may hand over to the workspace's own install.
  const workspaceCommands = ["open", "validate", "test", "simulate", "list"];
  if (workspaceCommands.includes(command)) {
    const start = ["open", "validate", "test"].includes(command) ? (rest[0] ?? ".") : ".";
    const delegated = delegate(start, argv);
    if (delegated !== null) return delegated;
  }

  try {
    switch (command) {
      case "init":
        if (rest.length > 1) return usage("init takes at most one directory.");
        return runInit({
          dir: rest[0] ?? ".",
          template: values.template,
          system: values.system,
          withTests: values["with-tests"],
          git: values.git,
          packageSpec: values["package-spec"],
        });
      case "open": {
        const port = values.port === undefined ? 5173 : Number(values.port);
        if (!Number.isInteger(port) || port < 0 || port > 65535) return usage(`--port must be an integer from 0 to 65535, not "${values.port}".`);
        return await runOpen(workspaceAt(rest), { port, browser: !values["no-browser"] && process.env.CI === undefined });
      }
      case "validate":
        return await runValidate(workspaceAt(rest), values.system);
      case "test":
        return await runTest(workspaceAt(rest), { system: values.system, scenariosOnly: values["scenarios-only"] });
      case "simulate":
      case "list":
        if (command === "list" && rest.length > 0) return usage("list takes no positional arguments; use --system <name>.");
        return runSimulate({ scenario: command === "list" ? undefined : rest[0], system: values.system, json: values.json, list: command === "list" || values.list });
      case "docs":
        return printDocs();
      default:
        return usage(`Unknown command "${command}".`);
    }
  } catch (err) {
    if (err instanceof UsageError || err instanceof WorkspaceError) {
      console.error(err.message);
      return 2;
    }
    throw err;
  }
}

function workspaceAt(rest: string[]): Workspace {
  if (rest.length > 1) throw new UsageError("Expected at most one workspace directory.");
  const workspace = resolveWorkspace(rest[0] ?? ".");
  warnOnPinnedVersion(workspace);
  return workspace;
}

/**
 * Hand the command to the workspace's own installed CLI when this process is a
 * different copy. Returns its exit code, or null to run the command here.
 */
function delegate(start: string, argv: string[]): number | null {
  if (process.env[DELEGATED_ENV]) return null; // already handed over once: never again
  let workspace: Workspace;
  try {
    workspace = resolveWorkspace(start);
  } catch {
    return null; // the command itself reports the problem
  }
  const localRoot = join(workspace.root, "node_modules", "orchestration-studio");
  const localPkgPath = join(localRoot, "package.json");
  if (!existsSync(localPkgPath)) return null;
  try {
    if (realpathSync(localRoot) === realpathSync(frameworkPackage().root)) return null; // this IS the local copy
    const pkg = JSON.parse(readFileSync(localPkgPath, "utf8")) as { name?: string; version?: string; bin?: string | Record<string, string> };
    const bin = typeof pkg.bin === "string" ? pkg.bin : pkg.bin?.["orchestration-studio"];
    if (pkg.name !== "orchestration-studio" || !bin) return null;
    const binPath = realpathSync(join(localRoot, bin));
    if (binPath === realpathSync(process.argv[1] ?? "")) return null;
    if (pkg.version !== frameworkPackage().version) {
      console.error(`Using this workspace's orchestration-studio ${pkg.version} (this CLI is ${frameworkPackage().version}).`);
    }
    const run = spawnSync(process.execPath, [binPath, ...argv], { stdio: "inherit", env: { ...process.env, [DELEGATED_ENV]: "1" } });
    if (run.error) throw run.error;
    return run.status ?? 1;
  } catch (err) {
    console.error(`Could not run the workspace's own orchestration-studio (${(err as Error).message}); continuing with this copy.`);
    return null;
  }
}

/** Warn when the workspace pins an exact version other than the one running. */
function warnOnPinnedVersion(workspace: Workspace): void {
  try {
    const pkg = JSON.parse(readFileSync(join(workspace.root, "package.json"), "utf8")) as { dependencies?: Record<string, string>; devDependencies?: Record<string, string> };
    const spec = pkg.devDependencies?.["orchestration-studio"] ?? pkg.dependencies?.["orchestration-studio"];
    const version = frameworkPackage().version;
    if (spec && /^\d+\.\d+\.\d+(-[\w.]+)?$/.test(spec) && spec !== version) {
      console.error(`Warning: this workspace pins orchestration-studio ${spec}, but ${version} is running. Run \`npm install\` in ${workspace.root}.`);
    }
  } catch {
    // No package.json (or unreadable): nothing pinned.
  }
}

function printDocs(): number {
  const { root, version } = frameworkPackage();
  const dir = existsSync(join(root, "dist", "docs", "modelling-guide.md")) ? join(root, "dist", "docs") : join(root, "docs");
  console.log(`Orchestration Studio ${version} documentation:`);
  console.log(`  Modelling guide: ${join(dir, "modelling-guide.md")}`);
  console.log(`  Reference:       ${join(dir, "reference.md")}`);
  console.log(`  User guide:      ${join(dir, "user-guide.md")}`);
  return 0;
}

function usage(message: string): number {
  console.error(message);
  console.error("Run `orchestration-studio --help` for usage.");
  return 2;
}

main(process.argv.slice(2)).then(
  (code) => {
    process.exitCode = code;
  },
  (err) => {
    console.error(err instanceof Error ? (err.stack ?? err.message) : String(err));
    process.exitCode = 2;
  },
);
