/**
 * `orchestration-studio init [dir] [--template <name>] [--system <name>] [--with-tests]
 *                                  [--package-spec <spec>] [--git]`
 *
 * Three situations, reported as such:
 * - NEW WORKSPACE: `dir` does not exist or is empty. Everything is created.
 * - EXISTING REPOSITORY: `dir` has files but no systems yet. Missing workspace files and
 *   a first system are added; nothing that exists is touched.
 * - EXISTING WORKSPACE: `dir/systems/` already holds systems. No starter system is
 *   created; only missing workspace files are added (an explicit --template still adds
 *   that template's system if its directory is free).
 *
 * Existing files are never replaced or merged. Where an existing package.json,
 * AGENTS.md, CLAUDE.md, .gitignore or tsconfig.json lacks something the workspace needs, the
 * required change is printed instead. Files are created with the "wx" flag, so a file
 * that appears concurrently is not overwritten either.
 */
import { spawnSync } from "node:child_process";
import { existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { basename, join, resolve } from "node:path";
import { frameworkPackage } from "../workspace/resolve";
import { SYSTEM_DIR_NAME } from "../workspace/scan";
import { UsageError } from "../check";

export const EXAMPLE_TEMPLATES = ["customer-onboarding", "transaction-processing", "notification-platform"] as const;
export const TEMPLATES = ["starter", ...EXAMPLE_TEMPLATES] as const;
export type TemplateName = (typeof TEMPLATES)[number];
const STARTER_SYSTEM = "expense-approval";
const SYSTEM_FILES = ["system.json", "scenarios.json", "presentation.json", "requirements.md"];
const GUIDE_PATH = "node_modules/orchestration-studio/dist/docs/modelling-guide.md";
const GUIDE_IMPORT = `@${GUIDE_PATH}`;

export interface InitOptions {
  dir: string;
  template?: string;
  system?: string;
  withTests: boolean;
  git: boolean;
  /** The devDependency spec written to a new package.json. Default: the exact running version. */
  packageSpec?: string;
}

type Mode = "new" | "existing-repository" | "existing-workspace";

interface Plan {
  create: { path: string; content: string }[];
  kept: string[];
  required: string[];
  notes: string[];
}

/** Where templates live: dist/templates in the installed package, the sources in the repo. */
export function templateSources() {
  const root = frameworkPackage().root;
  const repoLayout = existsSync(join(root, "templates", "workspace")) && existsSync(join(root, "engine", "index.ts"));
  return repoLayout
    ? { workspace: join(root, "templates", "workspace"), starter: join(root, "templates", "starter"), example: (name: string) => join(root, "systems", name) }
    : {
        workspace: join(root, "dist", "templates", "workspace"),
        starter: join(root, "dist", "templates", "starter"),
        example: (name: string) => join(root, "dist", "templates", "examples", name),
      };
}

export function runInit(options: InitOptions): number {
  const target = resolve(options.dir);
  const framework = frameworkPackage();
  const version = framework.version;

  if (options.template !== undefined && !(TEMPLATES as readonly string[]).includes(options.template)) {
    throw new UsageError(`Unknown template "${options.template}". Templates: ${TEMPLATES.join(", ")}.`);
  }
  if (options.system !== undefined && (!SYSTEM_DIR_NAME.test(options.system) || options.system.includes(".."))) {
    throw new UsageError(`"${options.system}" is not a valid system directory name (letters, digits, ".", "_" and "-"; not starting with "." or "-").`);
  }
  if (existsSync(target) && !lstatSync(target).isDirectory()) throw new UsageError(`${target} exists and is not a directory.`);
  const systemsDir = join(target, "systems");
  if (existsSync(systemsDir) && !lstatSync(systemsDir).isDirectory()) {
    throw new UsageError(`${systemsDir} exists but is not a directory${lstatSync(systemsDir).isSymbolicLink() ? " (it is a symbolic link, which workspaces do not allow)" : ""}.`);
  }

  const existingSystems = existsSync(systemsDir)
    ? readdirSync(systemsDir, { withFileTypes: true }).filter((e) => e.isDirectory() && existsSync(join(systemsDir, e.name, "system.json"))).map((e) => e.name)
    : [];
  const mode: Mode = !existsSync(target) || readdirSync(target).length === 0 ? "new" : existingSystems.length > 0 ? "existing-workspace" : "existing-repository";

  const sources = templateSources();
  const workspaceName = packageName(basename(target));
  const plan: Plan = { create: [], kept: [], required: [], notes: [] };
  const vitestSpec = devDependencySpec(framework.root, "vitest");
  const packageSpec = options.packageSpec ?? version;
  const render = (text: string) => text.replaceAll("{{name}}", workspaceName).replaceAll("{{version}}", version);

  // --- package.json -------------------------------------------------------------
  const pkgPath = join(target, "package.json");
  if (!existsSync(pkgPath)) {
    const devDependencies: Record<string, string> = { "orchestration-studio": packageSpec };
    if (options.withTests) devDependencies.vitest = vitestSpec;
    const pkg = {
      name: workspaceName,
      version: "0.0.0",
      private: true,
      type: "module",
      description: "Orchestration Studio workspace",
      scripts: { open: "orchestration-studio open", validate: "orchestration-studio validate", test: "orchestration-studio test" },
      devDependencies,
    };
    plan.create.push({ path: "package.json", content: JSON.stringify(pkg, null, 2) + "\n" });
  } else {
    plan.kept.push("package.json");
    let pkg: { dependencies?: Record<string, string>; devDependencies?: Record<string, string>; scripts?: Record<string, string> } = {};
    try {
      pkg = JSON.parse(readFileSync(pkgPath, "utf8"));
    } catch {
      plan.required.push("package.json is not valid JSON; it was left as it is. Fix it, then add orchestration-studio as a devDependency.");
    }
    const deps = { ...pkg.dependencies, ...pkg.devDependencies };
    const current = deps["orchestration-studio"];
    if (current === undefined) {
      plan.required.push(
        `package.json does not depend on orchestration-studio. Add it with:\n      npm install -D --save-exact orchestration-studio@${version}\n` +
          `    or add  "devDependencies": { "orchestration-studio": "${packageSpec}" }`,
      );
    } else if (current !== version && /^\d+\.\d+\.\d+(-[\w.]+)?$/.test(current)) {
      plan.notes.push(`package.json pins orchestration-studio ${current}; this CLI is ${version}. Commands run inside the workspace use the installed ${current} once installed.`);
    }
    if (options.withTests && deps.vitest === undefined) plan.required.push(`Custom tests need vitest:  npm install -D vitest@${vitestSpec}`);
    const missingScripts = ["open", "validate", "test"].filter((s) => pkg.scripts?.[s] === undefined);
    if (missingScripts.length > 0) {
      plan.notes.push(
        `Optional: add scripts to package.json: ${missingScripts.map((s) => `"${s}": "orchestration-studio ${s}"`).join(", ")}. ` +
          "Until then, use `npx orchestration-studio <command>`.",
      );
    }
  }

  // --- README.md, .gitignore, AGENTS.md, CLAUDE.md, tsconfig.json ---------------------------------
  const templateFile = (name: string) => readFileSync(join(sources.workspace, name), "utf8");
  addIfMissing(plan, target, "README.md", () => render(templateFile("README.md")));

  const gitignore = join(target, ".gitignore");
  if (!existsSync(gitignore)) plan.create.push({ path: ".gitignore", content: templateFile("gitignore") });
  else {
    plan.kept.push(".gitignore");
    if (!/^\/?node_modules\/?$/m.test(readFileSync(gitignore, "utf8"))) plan.required.push(".gitignore does not ignore node_modules/. Add the line:  node_modules/");
  }

  // AGENTS.md holds the assistant instructions; CLAUDE.md imports it for Claude Code.
  const agents = join(target, "AGENTS.md");
  if (!existsSync(agents)) plan.create.push({ path: "AGENTS.md", content: render(templateFile("AGENTS.md")) });
  else {
    plan.kept.push("AGENTS.md");
    if (!readFileSync(agents, "utf8").includes(GUIDE_PATH)) {
      plan.required.push(
        "AGENTS.md does not reference the Orchestration Studio modelling guide, so an assistant will lack the modelling rules. Add:\n" +
          `      ${GUIDE_IMPORT}\n      @node_modules/orchestration-studio/dist/docs/reference.md\n` +
          `    (the full suggested AGENTS.md is in ${join(sources.workspace, "AGENTS.md")})`,
      );
    }
  }

  const claude = join(target, "CLAUDE.md");
  if (!existsSync(claude)) plan.create.push({ path: "CLAUDE.md", content: templateFile("CLAUDE.md") });
  else {
    plan.kept.push("CLAUDE.md");
    const text = readFileSync(claude, "utf8");
    if (!text.includes("@AGENTS.md") && !text.includes(GUIDE_IMPORT)) {
      plan.required.push("CLAUDE.md does not import AGENTS.md, so Claude Code will lack the modelling rules. Add the line:  @AGENTS.md");
    }
  }

  if (options.withTests) {
    const tsconfig = join(target, "tsconfig.json");
    if (!existsSync(tsconfig)) plan.create.push({ path: "tsconfig.json", content: templateFile("tsconfig.json") });
    else {
      plan.kept.push("tsconfig.json");
      plan.notes.push('tsconfig.json was kept. For editor types in custom tests, it needs "moduleResolution": "Bundler" (or "NodeNext") and should include systems/.');
    }
  }

  // --- the first system -----------------------------------------------------------------
  const template = (options.template ?? "starter") as TemplateName;
  const explicitTemplate = options.template !== undefined;
  if (mode === "existing-workspace" && !explicitTemplate) {
    plan.notes.push(`systems/ already contains ${existingSystems.length} system(s) (${existingSystems.join(", ")}); no starter system was added.`);
  } else {
    const systemName = options.system ?? (template === "starter" ? STARTER_SYSTEM : template);
    const systemDir = join(systemsDir, systemName);
    if (existsSync(systemDir)) {
      plan.notes.push(`systems/${systemName} already exists; the ${template} template was not added. Choose another name with --system <name>.`);
    } else {
      const from = template === "starter" ? sources.starter : sources.example(template);
      for (const file of SYSTEM_FILES) {
        if (existsSync(join(from, file))) plan.create.push({ path: `systems/${systemName}/${file}`, content: readFileSync(join(from, file), "utf8") });
      }
      if (options.withTests) {
        const testFile = template === "starter" ? "starter.test.ts" : `${template}.test.ts`;
        if (existsSync(join(from, testFile))) plan.create.push({ path: `systems/${systemName}/${systemName}.test.ts`, content: readFileSync(join(from, testFile), "utf8") });
      }
    }
  }

  // --- apply -------------------------------------------------------------------------------
  mkdirSync(systemsDir, { recursive: true });
  const created: string[] = [];
  for (const file of plan.create) {
    const path = join(target, file.path);
    mkdirSync(join(path, ".."), { recursive: true });
    try {
      writeFileSync(path, file.content, { flag: "wx" });
      created.push(file.path);
    } catch (err) {
      if ((err as { code?: string }).code === "EEXIST") plan.kept.push(`${file.path} (appeared while initialising; left as it is)`);
      else throw err;
    }
  }

  if (options.git) {
    const inside = spawnSync("git", ["rev-parse", "--is-inside-work-tree"], { cwd: target, encoding: "utf8" });
    if (inside.error) plan.notes.push("git is not installed; skipped `git init`.");
    else if (inside.status === 0 && inside.stdout.trim() === "true") plan.notes.push("Already inside a git repository; skipped `git init`.");
    else {
      const init = spawnSync("git", ["init", "--quiet"], { cwd: target, stdio: "inherit" });
      if (init.status === 0) created.push(".git (git init)");
      else plan.notes.push("`git init` failed; the workspace was created without it.");
    }
  }

  // --- report ------------------------------------------------------------------------------
  const heading = {
    new: `Created a new Orchestration Studio workspace in ${target}`,
    "existing-repository": `Initialised the existing directory ${target} as an Orchestration Studio workspace`,
    "existing-workspace": `${target} is already an Orchestration Studio workspace`,
  }[mode];
  console.log(`${heading} (framework ${version}).`);
  if (created.length > 0) {
    console.log("\nCreated:");
    for (const p of created) console.log(`  + ${p}`);
  }
  if (plan.kept.length > 0) {
    console.log("\nLeft unchanged:");
    for (const p of plan.kept) console.log(`  = ${p}`);
  }
  if (plan.notes.length > 0) {
    console.log("\nNotes:");
    for (const n of plan.notes) console.log(`  - ${n}`);
  }
  if (plan.required.length > 0) {
    console.log("\nAction required (nothing was changed for these):");
    for (const r of plan.required) console.log(`  ! ${r}`);
  }
  console.log("\nNext steps:");
  if (resolve(".") !== target) console.log(`  cd ${options.dir}`);
  console.log("  npm install");
  console.log("  npx orchestration-studio open");
  console.log("Then open this directory in your AI coding assistant and describe a change (AGENTS.md tells it how to work here).");
  return 0;
}

function addIfMissing(plan: Plan, target: string, file: string, content: () => string): void {
  if (existsSync(join(target, file))) plan.kept.push(file);
  else plan.create.push({ path: file, content: content() });
}

/** A valid npm package name derived from a directory name. */
function packageName(dir: string): string {
  const name = dir
    .toLowerCase()
    .replace(/[^a-z0-9._-]+/g, "-")
    .replace(/^[._-]+/, "")
    .slice(0, 214);
  return name || "orchestration-workspace";
}

/** The framework's own tested spec for a dev tool (e.g. vitest), so workspaces get a compatible one. */
function devDependencySpec(frameworkRoot: string, name: string): string {
  try {
    const pkg = JSON.parse(readFileSync(join(frameworkRoot, "package.json"), "utf8")) as { devDependencies?: Record<string, string>; peerDependencies?: Record<string, string> };
    return pkg.peerDependencies?.[name] ?? pkg.devDependencies?.[name] ?? "latest";
  } catch {
    return "latest";
  }
}
