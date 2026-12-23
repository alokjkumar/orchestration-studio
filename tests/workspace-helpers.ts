/**
 * Helpers for PACKAGE AND WORKSPACE framework tests: they build throwaway workspaces in
 * the OS temporary directory from inline content. This module must never locate the
 * framework repo (it never uses its own module location) or read the editable
 * systems there; tests/boundaries.test.ts enforces that.
 */
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { minimalSystem } from "./helpers";

/** The name of a workspace's systems directory. */
export const SYSTEMS = "systems";
const created: string[] = [];

/** A new empty temporary directory (symlink-resolved, e.g. /private/var on macOS). */
export function tempDir(prefix = "os-test-"): string {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), prefix)));
  created.push(dir);
  return dir;
}

/** Write files (path relative to root → content) into root, creating directories. */
export function writeFiles(root: string, files: Record<string, string>): void {
  for (const [path, content] of Object.entries(files)) {
    const full = join(root, path);
    mkdirSync(dirname(full), { recursive: true });
    writeFileSync(full, content);
  }
}

/** The path of a file inside a workspace's systems directory. */
export function systemPath(root: string, ...segments: string[]): string {
  return join(root, SYSTEMS, ...segments);
}

/** Write a file inside a workspace's systems directory, creating directories. */
export function writeSystemFile(root: string, system: string, file: string, content: string): void {
  mkdirSync(join(root, SYSTEMS, system), { recursive: true });
  writeFileSync(join(root, SYSTEMS, system, file), content);
}

/** A valid scenarios.json for minimalSystem(). */
export function minimalScenarios(expectedResult = "yes"): string {
  return JSON.stringify({ scenarios: [{ name: "positive", input: { n: 1 }, expect: { outcome: { result: expectedResult } } }] });
}

/** A workspace with the given minimal systems (each valid, with one passing scenario). */
export function makeWorkspace(systemNames: string[] = ["alpha"], extra: Record<string, string> = {}): string {
  const root = tempDir("os-ws-");
  mkdirSync(join(root, SYSTEMS), { recursive: true });
  for (const name of systemNames) {
    writeFiles(root, {
      [`${SYSTEMS}/${name}/system.json`]: JSON.stringify({ ...minimalSystem(), id: name }),
      [`${SYSTEMS}/${name}/scenarios.json`]: minimalScenarios(),
    });
  }
  writeFiles(root, extra);
  return root;
}

/** Remove every directory created by this module (call from afterAll). */
export function cleanupTempDirs(): void {
  for (const dir of created.splice(0)) rmSync(dir, { recursive: true, force: true });
}
