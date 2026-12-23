/**
 * The workshop baseline check (scripts/baseline.ts) works from content digests alone:
 * no git, no local main branch. Uses temporary directories, never systems/.
 */
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { baselineDifferences, BASELINE_FILES, writeManifest } from "../scripts/baseline";
import { cleanupTempDirs, tempDir, writeFiles } from "./workspace-helpers";

afterAll(cleanupTempDirs);

function baseline() {
  const dir = tempDir();
  writeFiles(dir, { "system.json": "{}\n", "scenarios.json": '{"scenarios":[]}\n', "requirements.md": "# Baseline\n" });
  const manifest = join(tempDir(), "workshop-baseline.json");
  writeManifest(dir, manifest);
  return { dir, manifest };
}

describe("workshop baseline check", () => {
  it("passes for the recorded content, in a directory that is not a git repository", () => {
    const { dir, manifest } = baseline();
    expect(baselineDifferences(dir, manifest)).toEqual([]);
  });

  it("names every changed, added or removed definition file", () => {
    const { dir, manifest } = baseline();
    writeFileSync(join(dir, "requirements.md"), "# Workshop outcome\n");
    writeFileSync(join(dir, "presentation.json"), "{}"); // absent in the baseline
    expect(baselineDifferences(dir, manifest)).toEqual(["presentation.json", "requirements.md"]);
  });

  it("ignores line-ending differences (a Windows checkout of the same content)", () => {
    const { dir, manifest } = baseline();
    writeFileSync(join(dir, "requirements.md"), "# Baseline\r\n");
    expect(baselineDifferences(dir, manifest)).toEqual([]);
  });

  it("does not include custom tests in the baseline", () => {
    const { dir, manifest } = baseline();
    writeFileSync(join(dir, "x.test.ts"), "export {};");
    expect(baselineDifferences(dir, manifest)).toEqual([]);
    expect(BASELINE_FILES).not.toContain("x.test.ts");
  });

  it("fails clearly when the manifest is missing", () => {
    expect(baselineDifferences(tempDir(), join(tempDir(), "missing.json"))[0]).toMatch(/manifest .* is missing/);
  });
});
