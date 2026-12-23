/**
 * Locating a workspace and the framework package itself.
 *
 * A workspace is a directory that contains `systems/`. The workspace path given by the
 * user may itself be (or pass through) a symbolic link: it is resolved with realpath
 * once, and from then on every path is computed inside that resolved root. `systems/`
 * must be a real directory, not a symbolic link, so the set of readable files is
 * exactly what lives under the resolved root.
 */
import { existsSync, lstatSync, readFileSync, realpathSync, statSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

export interface Workspace {
  /** Absolute, symlink-resolved workspace root. */
  root: string;
  /** `<root>/systems`. */
  systemsDir: string;
  /** package.json "name" when present, else the directory name. */
  name: string;
}

export class WorkspaceError extends Error {}

/**
 * Find the workspace for `start`: `start` itself if it contains `systems/`, otherwise
 * the nearest ancestor that does (like git finds `.git`). Throws a WorkspaceError
 * with guidance when there is none.
 */
export function resolveWorkspace(start: string): Workspace {
  let dir: string;
  try {
    dir = realpathSync(resolve(start));
  } catch {
    throw new WorkspaceError(`${resolve(start)} does not exist.`);
  }
  if (!statSync(dir).isDirectory()) throw new WorkspaceError(`${dir} is not a directory.`);

  for (let current = dir; ; current = dirname(current)) {
    const systems = join(current, "systems");
    if (existsSync(systems)) {
      const stats = lstatSync(systems);
      if (stats.isSymbolicLink()) {
        throw new WorkspaceError(`${systems} is a symbolic link. For safety, systems/ must be a real directory inside the workspace.`);
      }
      if (stats.isDirectory()) return { root: current, systemsDir: systems, name: workspaceName(current) };
    }
    if (dirname(current) === current) break;
  }
  throw new WorkspaceError(
    `No workspace found at ${dir}: there is no systems/ directory here or in any parent directory.\n` +
      `Create one with "orchestration-studio init ${start === "." ? "<directory>" : start}".`,
  );
}

export function workspaceName(root: string): string {
  try {
    const pkg = JSON.parse(readFileSync(join(root, "package.json"), "utf8")) as { name?: unknown };
    if (typeof pkg.name === "string" && pkg.name.trim()) return pkg.name;
  } catch {
    // No or unreadable package.json: fall back to the directory name.
  }
  return basename(root);
}

export interface FrameworkPackage {
  /** Root of the orchestration-studio package (the repo in development, node_modules/… when installed). */
  root: string;
  version: string;
}

let cached: FrameworkPackage | undefined;

/** The orchestration-studio package this code is running from (found by walking up from this file). */
export function frameworkPackage(): FrameworkPackage {
  if (cached) return cached;
  for (let dir = dirname(fileURLToPath(import.meta.url)); ; dir = dirname(dir)) {
    const pkgPath = join(dir, "package.json");
    if (existsSync(pkgPath)) {
      const pkg = JSON.parse(readFileSync(pkgPath, "utf8")) as { name?: string; version?: string };
      if (pkg.name === "orchestration-studio") return (cached = { root: dir, version: pkg.version ?? "0.0.0" });
    }
    if (dirname(dir) === dir) throw new Error("Could not locate the orchestration-studio package.json.");
  }
}
