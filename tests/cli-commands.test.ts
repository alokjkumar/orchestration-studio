/**
 * The CLI's workspace commands, run as a real process against temporary workspaces:
 * validate, test (scenarios and custom tests), simulate/list, version pinning, and
 * local-version delegation (including its recursion guard).
 */
import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { afterAll, describe, expect, it } from "vitest";
import { DELEGATED_ENV } from "../cli/constants";
import { frameworkPackage } from "../cli/workspace/resolve";
import { minimalSystem } from "./helpers";
import { cleanupTempDirs, makeWorkspace, minimalScenarios, systemPath, writeFiles, writeSystemFile } from "./workspace-helpers";

afterAll(cleanupTempDirs);

const REPO = join(import.meta.dirname, "..");
const CLI = join(REPO, "cli", "main.ts");
const TSX = pathToFileURL(join(REPO, "node_modules", "tsx", "dist", "loader.mjs")).href;
const version = frameworkPackage().version;

function cli(cwd: string, args: string[], env: Record<string, string> = {}) {
  const run = spawnSync(process.execPath, ["--import", TSX, CLI, ...args], {
    cwd,
    encoding: "utf8",
    env: { ...process.env, [DELEGATED_ENV]: "", CI: "1", ...env },
    timeout: 60_000,
  });
  return { status: run.status, stdout: run.stdout, stderr: run.stderr, all: run.stdout + run.stderr };
}

describe("validate", () => {
  it("passes a valid workspace (exit 0)", () => {
    const ws = makeWorkspace(["alpha", "beta"]);
    const run = cli(ws, ["validate"]);
    expect(run.status).toBe(0);
    expect(run.stdout).toContain("✓ alpha");
    expect(run.stdout).toContain("2 of 2 system(s) valid");
  });

  it("names the file of broken JSON and the parse error (exit 1)", () => {
    const ws = makeWorkspace(["alpha"]);
    writeSystemFile(ws, "alpha", "system.json", '{ "id": "alpha",\n  "nodes": [ }');
    const run = cli(ws, ["validate"]);
    expect(run.status).toBe(1);
    expect(run.stdout).toMatch(/✗ alpha\n\s+system\.json\s+\(file\)\s+Invalid JSON/);
  });

  it("fails on schema errors, unreachable-node warnings and presentation problems", () => {
    const ws = makeWorkspace(["typo", "warn", "groups"]);
    writeSystemFile(ws, "typo", "system.json", JSON.stringify({ ...minimalSystem(), nodes: minimalSystem().nodes.map((n: any) => (n.id === "start" ? { ...n, nxt: "check" } : n)) }));
    const warn = minimalSystem();
    warn.nodes.push({ id: "orphan", type: "outcome", label: "Orphan", result: "x" });
    writeSystemFile(ws, "warn", "system.json", JSON.stringify(warn));
    writeSystemFile(ws, "groups", "presentation.json", JSON.stringify({ subprocesses: [{ id: "g", label: "G", nodes: ["check"], exits: [] }] }));
    const run = cli(ws, ["validate"]);
    expect(run.status).toBe(1);
    expect(run.stdout).toMatch(/✗ typo[\s\S]*nxt/);
    expect(run.stdout).toMatch(/✗ warn[\s\S]*warning/);
    expect(run.stdout).toMatch(/✗ groups[\s\S]*presentation\.json/);
  });

  it("limits to one system with --system, and rejects an unknown one (exit 2)", () => {
    const ws = makeWorkspace(["alpha", "beta"]);
    writeSystemFile(ws, "beta", "system.json", "{");
    expect(cli(ws, ["validate", "--system", "alpha"]).status).toBe(0);
    const unknown = cli(ws, ["validate", "--system", "gamma"]);
    expect(unknown.status).toBe(2);
    expect(unknown.stderr).toContain('No system "gamma"');
  });

  it("explains how to create a workspace when run outside one (exit 2)", () => {
    const run = cli(join(makeWorkspace([]), ".."), ["validate", "/"]);
    expect(run.status).toBe(2);
    expect(run.stderr).toMatch(/No workspace found/);
  });
});

describe("test", () => {
  it("runs every scenario and passes (exit 0)", () => {
    const ws = makeWorkspace(["alpha"]);
    const run = cli(ws, ["test"]);
    expect(run.status).toBe(0);
    expect(run.stdout).toContain("✓ positive");
    expect(run.stdout).toContain("Scenarios: 1 passed, 0 failed");
  });

  it("reports an unmet expectation (exit 1)", () => {
    const ws = makeWorkspace(["alpha"]);
    writeSystemFile(ws, "alpha", "scenarios.json", minimalScenarios("no"));
    const run = cli(ws, ["test"]);
    expect(run.status).toBe(1);
    expect(run.stdout).toMatch(/✗ positive\n\s+- /);
  });

  it("never runs custom test code with --scenarios-only", () => {
    const ws = makeWorkspace(["alpha"]);
    const marker = join(ws, "custom-test-ran");
    writeSystemFile(ws, "alpha", "alpha.test.ts", `import { writeFileSync } from "node:fs"; writeFileSync(${JSON.stringify(marker)}, "x");`);
    const run = cli(ws, ["test", "--scenarios-only"]);
    expect(run.status).toBe(0);
    expect(run.all).not.toContain("Custom tests");
    expect(existsSync(marker)).toBe(false);
  });

  it("says custom tests are workspace code, and fails clearly when vitest is not installed", () => {
    const ws = makeWorkspace(["alpha"]);
    writeSystemFile(ws, "alpha", "alpha.test.ts", "export {};");
    const run = cli(ws, ["test"]);
    expect(run.status).toBe(1);
    expect(run.stdout).toContain("These are code in this workspace and run on this computer with your permissions");
    expect(run.stderr).toContain("npm install -D vitest");
  });
});

describe("simulate and list", () => {
  it("uses the only system when --system is omitted", () => {
    const ws = makeWorkspace(["alpha"]);
    const run = cli(ws, ["simulate", "positive"]);
    expect(run.status).toBe(0);
    expect(run.stdout).toContain("Expectation: met");
  });

  it("requires --system in a multi-system workspace, and accepts a name", () => {
    const ws = makeWorkspace(["alpha", "beta"]);
    const run = cli(ws, ["list"]);
    expect(run.status).toBe(2);
    expect(run.stderr).toContain("alpha, beta");
    const listed = cli(ws, ["list", "--system", "beta"]);
    expect(listed.status).toBe(0);
    expect(listed.stdout).toContain("positive");
  });

  it("prints the raw result with --json and exits 1 for an unmet expectation", () => {
    const ws = makeWorkspace(["alpha"]);
    writeSystemFile(ws, "alpha", "scenarios.json", minimalScenarios("no"));
    const run = cli(ws, ["simulate", "positive", "--json"]);
    expect(run.status).toBe(1);
    expect(JSON.parse(run.stdout).outcome.result).toBe("yes");
  });
});

describe("version pinning and delegation", () => {
  it("prints the framework version", () => {
    expect(cli(makeWorkspace([]), ["--version"]).stdout.trim()).toBe(version);
  });

  it("warns when the workspace pins another exact version and none is installed", () => {
    const ws = makeWorkspace(["alpha"], { "package.json": JSON.stringify({ devDependencies: { "orchestration-studio": "0.0.1" } }) });
    const run = cli(ws, ["validate"]);
    expect(run.status).toBe(0);
    expect(run.stderr).toContain(`pins orchestration-studio 0.0.1, but ${version} is running`);
  });

  /**
   * A fake locally installed orchestration-studio whose CLI records that it ran and
   * then calls the framework CLI again, as a misbehaving or older copy might. Without
   * the guard this would recurse forever.
   */
  function workspaceWithFakeLocalInstall() {
    const ws = makeWorkspace(["alpha"]);
    const local = join(ws, "node_modules", "orchestration-studio");
    mkdirSync(join(local, "bin"), { recursive: true });
    writeFiles(local, {
      "package.json": JSON.stringify({ name: "orchestration-studio", version: "0.9.0", bin: { "orchestration-studio": "bin/cli.mjs" } }),
      "bin/cli.mjs": [
        'import { appendFileSync } from "node:fs";',
        'import { spawnSync } from "node:child_process";',
        `appendFileSync(${JSON.stringify(join(ws, "local-ran.log"))}, "ran " + (process.env.${DELEGATED_ENV} ?? "") + "\\n");`,
        `const r = spawnSync(process.execPath, ["--import", ${JSON.stringify(TSX)}, ${JSON.stringify(CLI)}, ...process.argv.slice(2)], { stdio: "inherit" });`,
        "process.exit(r.status ?? 1);",
      ].join("\n"),
    });
    chmodSync(join(local, "bin", "cli.mjs"), 0o755);
    return ws;
  }

  it("hands the command to the workspace's own install exactly once", () => {
    const ws = workspaceWithFakeLocalInstall();
    const run = cli(ws, ["validate"]);
    expect(run.status).toBe(0);
    expect(run.stderr).toContain("Using this workspace's orchestration-studio 0.9.0");
    expect(run.stdout).toContain("✓ alpha");
    const log = readFileSync(join(ws, "local-ran.log"), "utf8");
    expect(log).toBe("ran 1\n");
  });

  it("never delegates from an already delegated process", () => {
    const ws = workspaceWithFakeLocalInstall();
    const run = cli(ws, ["validate"], { [DELEGATED_ENV]: "1" });
    expect(run.status).toBe(0);
    expect(existsSync(join(ws, "local-ran.log"))).toBe(false);
  });

  it("does not delegate init", () => {
    const ws = workspaceWithFakeLocalInstall();
    writeFileSync(systemPath(ws, "alpha", "requirements.md"), "x");
    const run = cli(ws, ["init"]);
    expect(run.status).toBe(0);
    expect(existsSync(join(ws, "local-ran.log"))).toBe(false);
  });
});
