/**
 * Reads the ONLY workspace files Orchestration Studio ever reads for the interface:
 *
 *   <root>/systems/<dir>/{system,scenarios,presentation}.json
 *
 * Nothing else in the workspace (requirements.md, tests, .git, .env, …) is read or
 * served. Symbolic links are never followed, so the scan cannot leave `systems/`.
 *
 * A file that exists but cannot be read is reported in `unreadable`, never silently
 * dropped: the interface shows it as a problem instead of treating the system as deleted.
 */
import { constants } from "node:fs";
import { lstat, open, readdir, realpath } from "node:fs/promises";
import { join, sep } from "node:path";

export const SYSTEM_FILES = ["system.json", "scenarios.json", "presentation.json"] as const;
/** A system directory name: no leading dot, no separators, no "..". */
export const SYSTEM_DIR_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;
export const MAX_FILE_BYTES = 2 * 1024 * 1024;

export interface ScanResult {
  /** "<dir>/<file>.json" → file contents. */
  files: Record<string, string>;
  /** "<dir>/<file>.json" → why it could not be read. */
  unreadable: Record<string, string>;
}

/** O_NOFOLLOW where the platform has it (not on Windows, where lstat alone guards). */
const OPEN_FLAGS = constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0);

/**
 * Scan `systemsDir` (the caller has checked that it is a real directory, not a symbolic
 * link). Missing directory → empty result. Entries are processed in sorted order so the
 * result is deterministic.
 */
export async function scanSystems(givenDir: string): Promise<ScanResult> {
  const result: ScanResult = { files: {}, unreadable: {} };
  let systemsDir: string;
  let entries;
  try {
    // Resolved with the same realpath as each system directory below, so the containment
    // check compares like with like. (On Windows, realpathSync and the native realpath can
    // spell one path differently, e.g. a short name such as RUNNER~1 against its long form.)
    systemsDir = await realpath(givenDir);
    entries = await readdir(systemsDir, { withFileTypes: true });
  } catch (err) {
    if (isCode(err, "ENOENT")) return result;
    throw err;
  }
  entries.sort((a, b) => a.name.localeCompare(b.name));

  for (const entry of entries) {
    if (!SYSTEM_DIR_NAME.test(entry.name)) continue; // hidden or unusual names are not systems
    const dirPath = join(systemsDir, entry.name);
    if (entry.isSymbolicLink()) {
      result.unreadable[`${entry.name}/system.json`] = `systems/${entry.name} is a symbolic link. Symbolic links are not followed; move the system into systems/ instead.`;
      continue;
    }
    if (!entry.isDirectory()) continue;

    // Defence in depth: the directory must still resolve inside systems/.
    try {
      const real = await realpath(dirPath);
      if (!real.startsWith(systemsDir + sep)) {
        result.unreadable[`${entry.name}/system.json`] = `systems/${entry.name} resolves outside systems/ and was not read.`;
        continue;
      }
    } catch (err) {
      if (isCode(err, "ENOENT")) continue; // removed while scanning
      result.unreadable[`${entry.name}/system.json`] = `systems/${entry.name} could not be read: ${message(err)}`;
      continue;
    }

    for (const file of SYSTEM_FILES) {
      const key = `${entry.name}/${file}`;
      const read = await readAllowedFile(join(dirPath, file));
      if (read.kind === "text") result.files[key] = read.text;
      else if (read.kind === "unreadable") result.unreadable[key] = `systems/${key} ${read.reason}`;
    }
  }
  return result;
}

type FileRead = { kind: "absent" } | { kind: "text"; text: string } | { kind: "unreadable"; reason: string };

async function readAllowedFile(path: string): Promise<FileRead> {
  let stats;
  try {
    stats = await lstat(path);
  } catch (err) {
    if (isCode(err, "ENOENT") || isCode(err, "ENOTDIR")) return { kind: "absent" };
    return { kind: "unreadable", reason: `could not be read: ${message(err)}` };
  }
  if (stats.isSymbolicLink()) return { kind: "unreadable", reason: "is a symbolic link. Symbolic links are not followed." };
  if (!stats.isFile()) return { kind: "unreadable", reason: "is not a regular file." };
  if (stats.size > MAX_FILE_BYTES) return { kind: "unreadable", reason: `is larger than ${MAX_FILE_BYTES / 1024 / 1024} MB and was not read.` };

  let handle;
  try {
    handle = await open(path, OPEN_FLAGS);
  } catch (err) {
    if (isCode(err, "ENOENT")) return { kind: "absent" }; // removed between lstat and open
    if (isCode(err, "ELOOP")) return { kind: "unreadable", reason: "is a symbolic link. Symbolic links are not followed." };
    return { kind: "unreadable", reason: `could not be read: ${message(err)}` };
  }
  try {
    const opened = await handle.stat();
    if (!opened.isFile()) return { kind: "unreadable", reason: "is not a regular file." };
    if (opened.size > MAX_FILE_BYTES) return { kind: "unreadable", reason: `is larger than ${MAX_FILE_BYTES / 1024 / 1024} MB and was not read.` };
    return { kind: "text", text: await handle.readFile({ encoding: "utf8" }) };
  } catch (err) {
    return { kind: "unreadable", reason: `could not be read: ${message(err)}` };
  } finally {
    await handle.close();
  }
}

function isCode(err: unknown, code: string): boolean {
  return typeof err === "object" && err !== null && (err as { code?: unknown }).code === code;
}

function message(err: unknown): string {
  const code = (err as { code?: unknown })?.code;
  return typeof code === "string" ? code : (err as Error)?.message ?? String(err);
}
