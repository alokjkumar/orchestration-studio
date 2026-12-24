/**
 * Lightweight, automatic checks that the shipped documentation names what the framework supports.
 * They catch omissions (a new operator, error code or CLI option with no documentation), not
 * inaccuracies: whether the documentation is correct is a reviewer's judgement.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { ERROR_CODES, FUNCTIONS, INPUT_TYPES, NODE_TYPES, OPERATORS, REFERENCE_SCOPES } from "../engine/schema";

const ROOT = join(import.meta.dirname, "..");
const read = (file: string) => readFileSync(join(ROOT, file), "utf8");
const reference = read("docs/reference.md");
const guide = read("docs/modelling-guide.md");
const userGuide = read("docs/user-guide.md");
const readme = read("README.md");
const cliSource = read("cli/main.ts");
/** The name as a whole word (not part of a longer identifier). */
const mentions = (text: string, name: string) => new RegExp(`(?<![\\w-])${name}(?![\\w-])`).test(text);

describe("the reference documents the whole vocabulary", () => {
  it.each([
    ["node type", NODE_TYPES],
    ["operator", OPERATORS],
    ["input type", INPUT_TYPES],
    ["reference scope", REFERENCE_SCOPES],
    ["function", Object.keys(FUNCTIONS)],
    ["error code", ERROR_CODES],
  ] as const)("every %s appears in docs/reference.md", (_kind, names) => {
    expect(names.filter((n) => !mentions(reference, n))).toEqual([]);
  });

  it("every node type and operator appears in the modelling guide's cheat sheet", () => {
    expect([...NODE_TYPES, ...OPERATORS].filter((n) => !mentions(guide, n))).toEqual([]);
  });
});

describe("the user guide documents the CLI", () => {
  const commands = [...cliSource.matchAll(/^ {2}(\w+)(?: \[dir\]| <scenario>)?\s{2,}/gm)].map((m) => m[1]!);
  const optionsBlock = /const OPTIONS = \{([\s\S]*?)\} as const;/.exec(cliSource)?.[1] ?? "";
  const options = [...optionsBlock.matchAll(/^\s+"?([\w-]+)"?:\s*\{/gm)].map((m) => m[1]!);

  it("finds the commands and options in cli/main.ts", () => {
    expect(commands).toEqual(expect.arrayContaining(["init", "open", "validate", "test", "simulate", "list", "docs"]));
    expect(options).toEqual(expect.arrayContaining(["system", "template", "port", "scenarios-only"]));
  });

  it("every command appears in the user guide and the README", () => {
    expect(commands.filter((c) => !userGuide.includes(`orchestration-studio ${c}`))).toEqual([]);
    expect(commands.filter((c) => !readme.includes(`orchestration-studio ${c}`))).toEqual([]);
  });

  it("every option appears in the user guide", () => {
    // --list is an undocumented alias of the list command.
    expect(options.filter((o) => o !== "list" && !userGuide.includes(`--${o}`))).toEqual([]);
  });
});

describe("the supported Node.js range is stated consistently", () => {
  const range = (JSON.parse(read("package.json")) as { engines: { node: string } }).engines.node;
  const minimum = /^>=(\d+\.\d+)$/.exec(range)?.[1];

  it("package.json declares a minimum version", () => {
    expect(minimum).toBeDefined();
  });

  it.each(["README.md", "CONTRIBUTING.md"])("%s states the same minimum", (file) => {
    expect(read(file)).toContain(`Node.js ${minimum} or newer`);
  });

  it("CI tests the same major versions the README names", () => {
    const ci = read(".github/workflows/ci.yml");
    const majors = /node: \[([^\]]+)\]/.exec(ci)?.[1]?.split(",").map((v) => v.trim().replace(/\.x$/, "")) ?? [];
    expect(majors[0]).toBe(minimum!.split(".")[0]);
    for (const major of majors) expect(readme).toContain(major);
  });
});

describe("user-facing docs don't link to the local interface", () => {
  // The local server refuses requests from other websites, so a clickable link to it on a
  // rendered page (GitHub, npmjs.com) would show "Forbidden". Users open it with `npm run open`;
  // an address may appear as inline code or in a code block, which renderers don't link.
  const prose = (text: string) => text.replace(/```[\s\S]*?```/g, "").replace(/`[^`\n]*`/g, "");
  it.each(["README.md", "docs/user-guide.md", "docs/modelling-guide.md", "docs/reference.md", "templates/workspace/README.md", "templates/workspace/AGENTS.md"])(
    "%s has no clickable 127.0.0.1 or localhost address",
    (file) => {
      expect(prose(read(file)).match(/\b(?:https?:\/\/)?(?:127\.0\.0\.1|localhost):\d+\S*/g) ?? []).toEqual([]);
    },
  );

  it("the README quickstart opens the interface with npm run open", () => {
    expect(/## Quickstart[\s\S]*?```sh[\s\S]*?npm run open[\s\S]*?```/.test(readme)).toBe(true);
  });
});
