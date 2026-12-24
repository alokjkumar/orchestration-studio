/**
 * The allowlisted workspace scan: only systems/<dir>/{system,scenarios,presentation}.json
 * is read, symbolic links are never followed, and unreadable files are reported rather
 * than dropped. Also workspace resolution, including symlinked workspace paths.
 */
import { chmodSync, mkdirSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { resolveWorkspace, WorkspaceError } from "../cli/workspace/resolve";
import { MAX_FILE_BYTES, scanSystems } from "../cli/workspace/scan";
import { discoverSystems } from "../web/src/lib/discovery";
import { cleanupTempDirs, makeWorkspace, systemPath, tempDir, writeFiles } from "./workspace-helpers";

afterAll(cleanupTempDirs);
const isWindows = process.platform === "win32";
const isRoot = typeof process.getuid === "function" && process.getuid() === 0;

describe("scanSystems", () => {
  it("reads exactly the three allowlisted files of each system", async () => {
    const root = makeWorkspace(["alpha"]);
    writeFileSync(systemPath(root, "alpha", "presentation.json"), "{}");
    writeFileSync(systemPath(root, "alpha", "requirements.md"), "# private notes");
    writeFileSync(systemPath(root, "alpha", "alpha.test.ts"), "// code");
    writeFileSync(systemPath(root, "alpha", "other.json"), "{}");
    writeFileSync(systemPath(root, "loose.json"), "{}");
    writeFileSync(join(root, ".env"), "SECRET=1");

    const scan = await scanSystems(systemPath(root));
    expect(Object.keys(scan.files).sort()).toEqual(["alpha/presentation.json", "alpha/scenarios.json", "alpha/system.json"]);
    expect(scan.unreadable).toEqual({});
  });

  it("ignores hidden and invalid directory names", async () => {
    const root = makeWorkspace(["alpha"]);
    writeFiles(root, { [".hidden/system.json"]: "{}" });
    mkdirSync(systemPath(root, ".git"));
    writeFileSync(systemPath(root, ".git", "system.json"), "{}");
    mkdirSync(systemPath(root, "-dash"));
    writeFileSync(systemPath(root, "-dash", "system.json"), "{}");
    const scan = await scanSystems(systemPath(root));
    expect(Object.keys(scan.files).map((k) => k.split("/")[0])).toEqual(["alpha", "alpha"]);
  });

  it("returns an empty result when systems/ does not exist", async () => {
    expect(await scanSystems(join(tempDir(), "missing"))).toEqual({ files: {}, unreadable: {} });
  });

  it("reads the systems when systems/ is reached through another spelling of its path", async () => {
    // The containment check must compare real paths on both sides. On Windows, a path given
    // with a short name (RUNNER~1) and its long form differ; an alias of the workspace
    // (a junction on Windows) reproduces that on every platform.
    const root = makeWorkspace(["alpha"]);
    const alias = join(tempDir(), "alias");
    symlinkSync(root, alias, isWindows ? "junction" : "dir");
    const scan = await scanSystems(systemPath(alias));
    expect(Object.keys(scan.files).sort()).toEqual(["alpha/scenarios.json", "alpha/system.json"]);
    expect(scan.unreadable).toEqual({});
  });

  it.skipIf(isWindows)("does not follow a symlinked system directory, and reports it", async () => {
    const root = makeWorkspace(["alpha"]);
    const outside = makeWorkspace(["secret"]);
    symlinkSync(systemPath(outside, "secret"), systemPath(root, "linked"));
    const scan = await scanSystems(systemPath(root));
    expect(Object.keys(scan.files).some((k) => k.startsWith("linked/"))).toBe(false);
    expect(scan.unreadable["linked/system.json"]).toMatch(/symbolic link/);
  });

  it.skipIf(isWindows)("does not follow a symlinked file, and reports it", async () => {
    const root = makeWorkspace(["alpha"]);
    const outside = tempDir();
    writeFileSync(join(outside, "secret.json"), '{"secret":true}');
    symlinkSync(join(outside, "secret.json"), systemPath(root, "alpha", "presentation.json"));
    const scan = await scanSystems(systemPath(root));
    expect(scan.files["alpha/presentation.json"]).toBeUndefined();
    expect(scan.unreadable["alpha/presentation.json"]).toMatch(/symbolic link/);
    expect(JSON.stringify(scan)).not.toContain("secret");
  });

  it("refuses oversized files", async () => {
    const root = makeWorkspace(["alpha"]);
    writeFileSync(systemPath(root, "alpha", "presentation.json"), " ".repeat(MAX_FILE_BYTES + 1));
    const scan = await scanSystems(systemPath(root));
    expect(scan.unreadable["alpha/presentation.json"]).toMatch(/larger than/);
  });

  it.skipIf(isWindows || isRoot)("reports an unreadable file instead of treating the system as deleted", async () => {
    const root = makeWorkspace(["alpha"]);
    const file = systemPath(root, "alpha", "system.json");
    chmodSync(file, 0o000);
    try {
      const scan = await scanSystems(systemPath(root));
      expect(scan.files["alpha/system.json"]).toBeUndefined();
      expect(scan.unreadable["alpha/system.json"]).toMatch(/could not be read/);

      // The interface lists it as a broken system, not as gone.
      const [entry] = discoverSystems(scan.files, scan.unreadable);
      expect(entry?.dir).toBe("alpha");
      expect(entry?.system).toBeNull();
      expect(entry?.systemProblems[0]?.message).toMatch(/could not be read/);
    } finally {
      chmodSync(file, 0o644);
    }
  });
});

describe("discoverSystems with unreadable files", () => {
  it("keeps a system listed when only its scenarios.json is unreadable, and pauses it", () => {
    const entries = discoverSystems({ "alpha/system.json": "{}" }, { "alpha/scenarios.json": "alpha/scenarios.json could not be read: EACCES" });
    expect(entries).toHaveLength(1);
    expect(entries[0]!.system).toBeNull();
    expect(entries[0]!.systemProblems).toEqual([{ file: "scenarios.json", path: "(file)", message: "alpha/scenarios.json could not be read: EACCES" }]);
  });

  it("changes the revision when a file becomes unreadable, and again when it recovers", () => {
    const files = { "alpha/system.json": "{}" };
    const ok = discoverSystems(files)[0]!.revision;
    const broken = discoverSystems({}, { "alpha/system.json": "x" })[0]!.revision;
    expect(broken).not.toBe(ok);
    expect(discoverSystems(files)[0]!.revision).toBe(ok);
  });
});

describe("resolveWorkspace", () => {
  it("finds the workspace from a nested directory", () => {
    const root = makeWorkspace(["alpha"]);
    expect(resolveWorkspace(systemPath(root, "alpha")).root).toBe(root);
  });

  it("uses package.json's name, else the directory name", () => {
    const root = makeWorkspace([], { "package.json": JSON.stringify({ name: "my-systems" }) });
    expect(resolveWorkspace(root).name).toBe("my-systems");
    const bare = makeWorkspace([]);
    expect(resolveWorkspace(bare).name).toBe(bare.split(/[\\/]/).pop());
  });

  it.skipIf(isWindows)("resolves a symlinked workspace path to its real location", () => {
    const root = makeWorkspace(["alpha"]);
    const link = join(tempDir(), "link-to-ws");
    symlinkSync(root, link);
    const ws = resolveWorkspace(link);
    expect(ws.root).toBe(root);
    expect(ws.systemsDir).toBe(systemPath(root));
  });

  it.skipIf(isWindows)("rejects a symlinked systems/ directory", () => {
    const root = tempDir();
    const elsewhere = makeWorkspace(["alpha"]);
    symlinkSync(systemPath(elsewhere), systemPath(root));
    expect(() => resolveWorkspace(root)).toThrow(/symbolic link/);
  });

  it("explains how to create a workspace when there is none", () => {
    expect(() => resolveWorkspace(tempDir())).toThrow(WorkspaceError);
    expect(() => resolveWorkspace(tempDir())).toThrow(/orchestration-studio init/);
  });
});
