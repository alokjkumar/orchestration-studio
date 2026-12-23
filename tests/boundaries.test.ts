/**
 * Enforces the split between FRAMEWORK tests and SYSTEM SCENARIO tests, so that
 * business edits in systems/ cannot break framework tests.
 *
 * - Framework test files and tests/helpers.ts must not read from systems/ or
 *   import system-helpers.
 * - tests/workspace-helpers.ts (temporary workspaces for package tests) must not be able
 *   to locate the repo.
 * - The frozen framework fixture must stay valid and warning-free.
 */
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { validateSystem } from "../engine/schema";
import { loadReferenceSystem } from "./helpers";

const TESTS_DIR = import.meta.dirname;

/** Top-level test files that are not system scenario tests. */
const SYSTEM_TEST_FILES = new Set(["systems.test.ts"]);
const frameworkFiles = [
  "helpers.ts",
  ...readdirSync(TESTS_DIR).filter((f) => f.endsWith(".test.ts") && !SYSTEM_TEST_FILES.has(f) && f !== "boundaries.test.ts"),
];

describe("framework tests are isolated from systems/", () => {
  it("covers the engine and validation suites", () => {
    expect(frameworkFiles).toEqual(expect.arrayContaining(["helpers.ts", "engine.test.ts", "validation.test.ts"]));
  });

  it.each(frameworkFiles)("%s does not depend on editable systems", (file) => {
    const source = readFileSync(join(TESTS_DIR, file), "utf8");
    // No import of the system loaders, and no path literal pointing into systems/.
    expect(source).not.toMatch(/from\s+["'][^"']*system-helpers["']/);
    expect(source).not.toMatch(/["'`]([^"'`]*\/)?systems(\/[^"'`]*)?["'`]/);
  });
});

describe("workspace test helpers cannot reach the framework repo's systems/", () => {
  it("tests/workspace-helpers.ts builds temporary workspaces only", () => {
    const source = readFileSync(join(TESTS_DIR, "workspace-helpers.ts"), "utf8");
    expect(source).not.toMatch(/from\s+["'][^"']*system-helpers["']/);
    // Without its own location it cannot build a path into the repo.
    expect(source).not.toMatch(/import\.meta\.(dirname|url|filename)/);
    expect(source).toMatch(/tmpdir\(\)/);
  });
});

describe("frozen framework fixture", () => {
  it("is a valid definition with no warnings", () => {
    const validation = validateSystem(loadReferenceSystem());
    expect(validation.ok ? [] : validation.errors).toEqual([]);
    expect(validation.warnings).toEqual([]);
  });

  it("uses every node type", () => {
    const types = new Set(loadReferenceSystem().nodes.map((n: { type: string }) => n.type));
    expect([...types].sort()).toEqual(["action", "decision", "outcome", "service", "stateUpdate", "trigger"]);
  });
});
