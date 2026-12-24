/**
 * Assembles the non-code parts of the package into dist/:
 *
 *   dist/templates/workspace/   workspace scaffolding (README, CLAUDE.md, gitignore, tsconfig)
 *   dist/templates/starter/     the starter system
 *   dist/templates/examples/    the public example systems, copied from systems/ (their source of truth)
 *   dist/docs/                  the modelling guide and reference, stamped with the version
 *   dist/web/THIRD-PARTY-LICENSES.md  completed with any bundled package Vite's notices miss
 *                               (see scripts/third-party.ts)
 *
 * The customer-onboarding example is the workshop baseline. Its definition files must
 * match the approved digests in templates/workshop-baseline.json (see scripts/baseline.ts),
 * so a build from a workshop branch can never ship a workshop outcome as the baseline.
 * The check needs no git and no local `main` branch.
 */
import { cpSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { BASELINE_SYSTEM, baselineDifferences } from "./baseline";
import { bundledPackages, licenceText, NOTICES_FILE, noticeSection, parseNotices } from "./third-party";

const ROOT = join(import.meta.dirname, "..");
const DIST = join(ROOT, "dist");
const EXAMPLES = ["customer-onboarding", "transaction-processing", "notification-platform"];
const DEFINITION_FILES = ["system.json", "scenarios.json", "presentation.json", "requirements.md"];

const version = (JSON.parse(readFileSync(join(ROOT, "package.json"), "utf8")) as { version: string }).version;

// Templates ---------------------------------------------------------------------------------
rmSync(join(DIST, "templates"), { recursive: true, force: true });
cpSync(join(ROOT, "templates", "workspace"), join(DIST, "templates", "workspace"), { recursive: true });
cpSync(join(ROOT, "templates", "starter"), join(DIST, "templates", "starter"), { recursive: true });

checkBaseline();
for (const name of EXAMPLES) {
  const from = join(ROOT, "systems", name);
  const to = join(DIST, "templates", "examples", name);
  mkdirSync(to, { recursive: true });
  for (const file of [...DEFINITION_FILES, `${name}.test.ts`]) {
    if (existsSync(join(from, file))) cpSync(join(from, file), join(to, file));
  }
}

// Docs ----------------------------------------------------------------------------------------
rmSync(join(DIST, "docs"), { recursive: true, force: true });
mkdirSync(join(DIST, "docs"), { recursive: true });
for (const doc of ["user-guide.md", "modelling-guide.md", "reference.md"]) {
  const text = readFileSync(join(ROOT, "docs", doc), "utf8");
  writeFileSync(join(DIST, "docs", doc), `<!-- Orchestration Studio ${version}. Generated from docs/${doc}; matches this installed version. -->\n\n${text}`);
}

// Third-party notices of the interface bundle -------------------------------------------------
const noticesPath = join(DIST, "web", NOTICES_FILE);
if (!existsSync(noticesPath)) fail(`${noticesPath} is missing: build the interface first (npm run build:web).`);
let notices = readFileSync(noticesPath, "utf8");
const listed = new Map(parseNotices(notices).map((s) => [s.name, s]));
const added: string[] = [];
for (const p of bundledPackages(ROOT)) {
  const section = listed.get(p.name);
  if (section && section.body.length > 0) continue;
  const text = licenceText(ROOT, p.name);
  if (!text) fail(`${p.name} ${p.version} is bundled into the interface but has no licence text (node_modules/${p.name}); see LICENCE_FROM in scripts/third-party.ts.`);
  if (section) {
    // Vite listed it without text: fill the text in under its heading.
    const heading = `## ${section.name} - ${section.version} (${section.license})\n`;
    notices = notices.replace(heading, `${heading}\n${text}\n`);
  } else {
    notices = `${notices.trimEnd()}\n\n${noticeSection(p, text)}`;
  }
  added.push(p.name);
}
writeFileSync(noticesPath, notices.endsWith("\n") ? notices : `${notices}\n`);

console.log(`Assembled templates (${EXAMPLES.length} examples + starter) and docs for ${version}; third-party notices${added.length ? ` (completed: ${added.join(", ")})` : ""}.`);

function fail(message: string): never {
  console.error(message);
  process.exit(1);
}

function checkBaseline(): void {
  const differs = baselineDifferences(join(ROOT, "systems", BASELINE_SYSTEM), join(ROOT, "templates", "workshop-baseline.json"));
  if (differs.length > 0) {
    console.error(
      `The ${BASELINE_SYSTEM} template must be the approved workshop baseline, but these files differ from templates/workshop-baseline.json:\n` +
        differs.map((d) => `  - systems/${BASELINE_SYSTEM}/${d}`).join("\n") +
        `\nPackage from a checkout with the approved baseline (e.g. main). If the baseline change itself is approved, re-record it with \`npm run baseline:record\`.`,
    );
    process.exit(1);
  }
}
