/**
 * `orchestration-studio init`: new workspaces, adopting existing repositories, existing
 * workspaces, templates, and the guarantee that no existing file is ever overwritten.
 */
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join, relative } from "node:path";
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { UsageError } from "../cli/check";
import { EXAMPLE_TEMPLATES, runInit, templateSources } from "../cli/commands/init";
import { frameworkPackage } from "../cli/workspace/resolve";
import { loadSystemDir } from "../testing/index";
import { cleanupTempDirs, makeWorkspace, SYSTEMS, systemPath, tempDir, writeFiles } from "./workspace-helpers";

afterAll(cleanupTempDirs);
let output: string[] = [];
beforeEach(() => {
  output = [];
  vi.spyOn(console, "log").mockImplementation((...args: unknown[]) => void output.push(args.join(" ")));
});
afterEach(() => vi.restoreAllMocks());
const printed = () => output.join("\n");
const version = frameworkPackage().version;
const init = (dir: string, extra: Partial<Parameters<typeof runInit>[0]> = {}) => runInit({ dir, withTests: false, git: false, ...extra });

/** Path → sha256 of every file under root (to prove nothing changed). */
function snapshotTree(root: string): Record<string, string> {
  const out: Record<string, string> = {};
  const walk = (dir: string) => {
    for (const name of readdirSync(dir)) {
      const path = join(dir, name);
      if (statSync(path).isDirectory()) walk(path);
      else out[relative(root, path)] = createHash("sha256").update(readFileSync(path)).digest("hex");
    }
  };
  walk(root);
  return out;
}

describe("init: new workspace", () => {
  it("creates the workspace files and a valid starter system, pinning this exact version", () => {
    const dir = join(tempDir(), "my-systems");
    expect(init(dir)).toBe(0);

    const pkg = JSON.parse(readFileSync(join(dir, "package.json"), "utf8"));
    expect(pkg.devDependencies).toEqual({ "orchestration-studio": version });
    expect(pkg.name).toBe("my-systems");
    expect(pkg.private).toBe(true);
    expect(pkg.scripts).toEqual({ open: "orchestration-studio open", validate: "orchestration-studio validate", test: "orchestration-studio test" });
    expect(readFileSync(join(dir, "AGENTS.md"), "utf8")).toContain("@node_modules/orchestration-studio/dist/docs/modelling-guide.md");
    expect(readFileSync(join(dir, "AGENTS.md"), "utf8")).toContain("@node_modules/orchestration-studio/dist/docs/reference.md");
    expect(readFileSync(join(dir, "CLAUDE.md"), "utf8")).toMatch(/^@AGENTS\.md$/m);
    expect(readFileSync(join(dir, "README.md"), "utf8")).toContain(`# my-systems`);
    expect(readFileSync(join(dir, ".gitignore"), "utf8")).toContain("node_modules/");
    expect(existsSync(join(dir, "tsconfig.json"))).toBe(false);

    const starter = loadSystemDir(systemPath(dir, "expense-approval"));
    expect(starter.warnings).toEqual([]);
    expect(starter.scenarios.length).toBeGreaterThan(0);
    expect(existsSync(systemPath(dir, "expense-approval", "requirements.md"))).toBe(true);
    expect(existsSync(systemPath(dir, "expense-approval", "expense-approval.test.ts"))).toBe(false);
    expect(printed()).toMatch(/Created a new Orchestration Studio workspace/);
  });

  it("adds vitest, a tsconfig and the template's custom test with --with-tests", () => {
    const dir = join(tempDir(), "ws");
    init(dir, { withTests: true, system: "claims" });
    const pkg = JSON.parse(readFileSync(join(dir, "package.json"), "utf8"));
    expect(Object.keys(pkg.devDependencies).sort()).toEqual(["orchestration-studio", "vitest"]);
    expect(existsSync(join(dir, "tsconfig.json"))).toBe(true);
    expect(readFileSync(systemPath(dir, "claims", "claims.test.ts"), "utf8")).toContain('from "orchestration-studio/testing"');
  });

  it("writes a custom package spec when given one", () => {
    const dir = join(tempDir(), "ws");
    init(dir, { packageSpec: "file:../orchestration-studio.tgz" });
    expect(JSON.parse(readFileSync(join(dir, "package.json"), "utf8")).devDependencies["orchestration-studio"]).toBe("file:../orchestration-studio.tgz");
  });

  it.each(EXAMPLE_TEMPLATES)("copies the %s example template byte for byte from its single source", (template) => {
    const dir = join(tempDir(), "ws");
    init(dir, { template, withTests: true });
    const source = templateSources().example(template);
    for (const file of readdirSync(source)) {
      expect(readFileSync(systemPath(dir, template, file), "utf8")).toBe(readFileSync(join(source, file), "utf8"));
    }
  });

  it("rejects unknown templates and unsafe system names", () => {
    expect(() => init(join(tempDir(), "a"), { template: "nope" })).toThrow(UsageError);
    for (const system of ["../escape", ".hidden", "a/b", ".."]) expect(() => init(join(tempDir(), "b"), { system })).toThrow(UsageError);
  });

  it("refuses a target that is a file", () => {
    const file = join(tempDir(), "file");
    writeFileSync(file, "x");
    expect(() => init(file)).toThrow(/not a directory/);
  });
});

describe("init: existing repository", () => {
  it("adds only missing files, never touches existing ones, and reports the required changes", () => {
    const dir = tempDir();
    writeFiles(dir, {
      "package.json": JSON.stringify({ name: "team-repo", scripts: { build: "make" } }, null, 2),
      "CLAUDE.md": "# Our own instructions\n",
      "AGENTS.md": "# Our own agent instructions\n",
      "README.md": "# Our repo\n",
      ".gitignore": "dist/\n",
      "src/app.ts": "export {};\n",
    });
    const before = snapshotTree(dir);

    expect(init(dir)).toBe(0);
    const after = snapshotTree(dir);
    for (const [path, hash] of Object.entries(before)) expect(after[path], path).toBe(hash);

    expect(Object.keys(after).filter((p) => !(p in before)).every((p) => p.startsWith(SYSTEMS))).toBe(true);
    expect(existsSync(systemPath(dir, "expense-approval", "system.json"))).toBe(true);

    const text = printed();
    expect(text).toMatch(/Initialised the existing directory/);
    expect(text).toContain(`npm install -D --save-exact orchestration-studio@${version}`);
    expect(text).toContain("AGENTS.md does not reference the Orchestration Studio modelling guide");
    expect(text).toContain("CLAUDE.md does not import AGENTS.md");
    expect(text).toContain(".gitignore does not ignore node_modules/");
    expect(text).toMatch(/Action required/);
  });

  it("does not report a change for a package.json that already depends on orchestration-studio", () => {
    const dir = tempDir();
    writeFiles(dir, { "package.json": JSON.stringify({ devDependencies: { "orchestration-studio": version } }) });
    init(dir);
    expect(printed()).not.toContain("does not depend on orchestration-studio");
  });

  it("leaves an invalid package.json alone and says so", () => {
    const dir = tempDir();
    writeFiles(dir, { "package.json": "{ not json" });
    init(dir);
    expect(readFileSync(join(dir, "package.json"), "utf8")).toBe("{ not json");
    expect(printed()).toContain("package.json is not valid JSON");
  });
});

describe("init: existing workspace", () => {
  it("adds no starter system when systems/ already has systems", () => {
    const dir = makeWorkspace(["alpha"]);
    expect(init(dir)).toBe(0);
    expect(readdirSync(systemPath(dir))).toEqual(["alpha"]);
    expect(printed()).toMatch(/already an Orchestration Studio workspace/);
    expect(printed()).toMatch(/no starter system was added/);
    expect(existsSync(join(dir, "package.json"))).toBe(true); // missing workspace files are still added
  });

  it("adds an explicitly requested template next to existing systems, but never over one", () => {
    const dir = makeWorkspace(["alpha"]);
    init(dir, { template: "starter", system: "beta" });
    expect(readdirSync(systemPath(dir)).sort()).toEqual(["alpha", "beta"]);

    const before = snapshotTree(dir);
    init(dir, { template: "starter", system: "alpha" });
    expect(snapshotTree(dir)).toEqual(before);
    expect(printed()).toContain(`${SYSTEMS}/alpha already exists`);
  });

  it("changes nothing when run again on a fully initialised workspace", () => {
    const dir = join(tempDir(), "ws");
    init(dir, { withTests: true });
    const before = snapshotTree(dir);
    output = [];
    expect(init(dir, { withTests: true })).toBe(0);
    expect(snapshotTree(dir)).toEqual(before);
    expect(printed()).not.toContain("Created:");
  });

  it("refuses a workspace whose systems/ is not a directory", () => {
    const dir = tempDir();
    writeFileSync(systemPath(dir), "x");
    expect(() => init(dir)).toThrow(/not a directory/);
  });

  it("treats an empty systems/ as a repository without systems", () => {
    const dir = tempDir();
    writeFiles(dir, { "notes.txt": "x" });
    mkdirSync(systemPath(dir));
    init(dir);
    expect(readdirSync(systemPath(dir))).toEqual(["expense-approval"]);
  });
});
