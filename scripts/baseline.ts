/**
 * Workshop baseline protection without git.
 *
 * systems/customer-onboarding is the starting point for workshop participants and is
 * packaged as the `customer-onboarding` template. templates/workshop-baseline.json
 * records a SHA-256 of each of its definition files (line endings normalised, so a
 * Windows checkout gives the same digests). The build and the package audit compare
 * the files against it, so they work in any checkout (no local `main` branch, a
 * shallow or single-branch clone, a source archive without .git).
 *
 * Changing the baseline is a deliberate act: re-record the manifest with
 * `npm run baseline:record`, which needs explicit approval (see CONTRIBUTING.md).
 */
import { createHash } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

export const BASELINE_SYSTEM = "customer-onboarding";
/** The definition files that make up the baseline. Custom tests are not part of it. */
export const BASELINE_FILES = ["system.json", "scenarios.json", "presentation.json", "requirements.md"] as const;

export interface BaselineManifest {
  system: string;
  files: Record<string, string | null>;
}

export function digestFile(path: string): string | null {
  if (!existsSync(path)) return null;
  const text = readFileSync(path, "utf8").replace(/\r\n/g, "\n");
  return createHash("sha256").update(text).digest("hex");
}

export function digestSystem(systemDir: string): Record<string, string | null> {
  return Object.fromEntries(BASELINE_FILES.map((f) => [f, digestFile(join(systemDir, f))]));
}

/** Files whose content differs from the manifest (empty when the baseline is intact). */
export function baselineDifferences(systemDir: string, manifestPath: string): string[] {
  if (!existsSync(manifestPath)) return [`the baseline manifest ${manifestPath} is missing`];
  const manifest = JSON.parse(readFileSync(manifestPath, "utf8")) as BaselineManifest;
  const actual = digestSystem(systemDir);
  return BASELINE_FILES.filter((f) => (manifest.files[f] ?? null) !== actual[f]);
}

export function writeManifest(systemDir: string, manifestPath: string): BaselineManifest {
  const manifest: BaselineManifest = { system: BASELINE_SYSTEM, files: digestSystem(systemDir) };
  writeFileSync(manifestPath, JSON.stringify(manifest, null, 2) + "\n");
  return manifest;
}
