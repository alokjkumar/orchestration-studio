/**
 * `orchestration-studio test [dir] [--system <name>] [--scenarios-only]`
 *
 * 1. Validates each system (as `validate` does).
 * 2. Runs every declarative scenario and checks its expectations. This is the default
 *    way to test a system and needs no TypeScript.
 * 3. Unless --scenarios-only is given, runs the workspace's OPTIONAL custom tests
 *    (systems/<name>/*.test.ts) with the workspace's own vitest. Those files are code in
 *    the workspace and run with the user's permissions; this is the only command that
 *    runs them (opening the workspace in the browser never does).
 *
 * Exit codes: 0 all passed, 1 failures (or custom tests present without vitest), 2 usage errors.
 */
import { spawnSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join, relative, sep } from "node:path";
import { loadEntries, printValidation, runScenarios, validationReport } from "../check";
import type { Workspace } from "../workspace/resolve";
import { SYSTEM_DIR_NAME } from "../workspace/scan";

const CUSTOM_TEST = /\.test\.(ts|mts|js|mjs)$/;

export async function runTest(workspace: Workspace, options: { system?: string; scenariosOnly: boolean }): Promise<number> {
  const entries = await loadEntries(workspace, options.system);
  if (entries.length === 0) {
    console.log(`No systems in ${workspace.systemsDir}.`);
    return 1;
  }

  let failedSystems = 0;
  let passed = 0;
  let failed = 0;
  for (const entry of entries) {
    const report = validationReport(entry);
    const valid = report.problems.length === 0 && report.warnings.length === 0;
    if (!valid) {
      printValidation(report, console.log);
      failedSystems += 1;
      if (!entry.system) continue; // cannot run scenarios against an invalid definition
    } else {
      console.log(`${entry.dir}`);
    }
    for (const scenario of runScenarios(entry)) {
      if (scenario.failures.length === 0) {
        passed += 1;
        console.log(`  ✓ ${scenario.name}`);
      } else {
        failed += 1;
        console.log(`  ✗ ${scenario.name}`);
        for (const f of scenario.failures) console.log(`      - ${f}`);
      }
    }
  }
  console.log(`\nScenarios: ${passed} passed, ${failed} failed${failedSystems ? `; ${failedSystems} system(s) with problems` : ""}.`);
  let status = failed === 0 && failedSystems === 0 ? 0 : 1;

  if (options.scenariosOnly) return status;
  const customTests = findCustomTests(workspace, options.system);
  if (customTests.length === 0) return status;

  console.log(`\nCustom tests: ${customTests.length} file(s). These are code in this workspace and run on this computer with your permissions.`);
  console.log("(Use --scenarios-only to skip them.)\n");
  const vitest = findVitest(workspace.root);
  if (!vitest) {
    console.error(
      "These custom tests need vitest, which is not installed in this workspace.\n" +
        "Install it with `npm install -D vitest`, or run `orchestration-studio test --scenarios-only`.",
    );
    return 1;
  }
  const filter = options.system ? `systems/${options.system}/` : "systems/";
  const run = spawnSync(process.execPath, [vitest, "run", "--root", workspace.root, filter], { cwd: workspace.root, stdio: "inherit" });
  if (run.status !== 0) status = 1;
  return status;
}

/** Custom test files in systems/<name>/ (real directories only; symbolic links are not followed). */
export function findCustomTests(workspace: Workspace, system?: string): string[] {
  const found: string[] = [];
  const walk = (dir: string, depth: number) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      if (entry.name === "node_modules" || entry.name.startsWith(".")) continue;
      const path = join(dir, entry.name);
      if (entry.isDirectory() && depth < 4) walk(path, depth + 1);
      else if (entry.isFile() && CUSTOM_TEST.test(entry.name)) found.push(relative(workspace.root, path).split(sep).join("/"));
    }
  };
  if (!existsSync(workspace.systemsDir)) return found;
  for (const entry of readdirSync(workspace.systemsDir, { withFileTypes: true })) {
    if (!entry.isDirectory() || !SYSTEM_DIR_NAME.test(entry.name)) continue;
    if (system !== undefined && entry.name !== system) continue;
    walk(join(workspace.systemsDir, entry.name), 1);
  }
  return found.sort();
}

/** The workspace's own vitest entry script, or null when it is not installed there. */
function findVitest(root: string): string | null {
  try {
    const pkgPath = createRequire(join(root, "package.json")).resolve("vitest/package.json");
    const pkg = JSON.parse(readFileSync(pkgPath, "utf8")) as { bin?: string | Record<string, string> };
    const bin = typeof pkg.bin === "string" ? pkg.bin : pkg.bin?.vitest;
    return bin ? join(dirname(pkgPath), bin) : null;
  } catch {
    return null;
  }
}
