/**
 * Audits a packed tarball (npm pack) before it is distributed:
 *
 * - only the intended files are included (built output, docs, templates, README, LICENSE);
 * - no framework source (engine/, web/src, cli/*.ts, tests/, scripts/), no source maps;
 * - no machine-specific paths (this repo's path, the home directory, /Users/<name>/…);
 * - no system data except the intentional public templates (the starter and the three
 *   example systems), and none at all inside the built interface or the CLI;
 * - the example templates are byte-identical to systems/, and the workshop baseline
 *   (customer-onboarding) matches the approved digests in templates/workshop-baseline.json;
 * - the docs are stamped with the package version; the shipped docs' relative links resolve
 *   inside the package; the README (also shown on npmjs.com) links to the repository at this
 *   version's tag (…/blob/v<version>/<file>), and every linked file exists in this checkout;
 * - the interface's third-party notices (dist/web/THIRD-PARTY-LICENSES.md) name exactly the
 *   bundled packages computed by scripts/third-party.ts, at their locked versions, each with its
 *   licence text, and the Node bundles import nothing but zod and Node built-ins;
 * - the package metadata (repository, homepage, bugs, engines, licence) is present and consistent.
 *
 *   tsx scripts/audit-package.ts <path/to/orchestration-studio-x.y.z.tgz>
 */
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { dirname, join, relative, sep } from "node:path";
import { BASELINE_SYSTEM, baselineDifferences } from "./baseline";
import { readTarball } from "./tarball";
import { bundledPackages, NOTICES_FILE, parseNotices } from "./third-party";

const ROOT = join(import.meta.dirname, "..");
const EXAMPLES = ["customer-onboarding", "transaction-processing", "notification-platform"];
const SYSTEM_FILE = /(^|\/)(system|scenarios|presentation)\.json$/;

const tarball = process.argv[2];
if (!tarball) {
  console.error("Usage: tsx scripts/audit-package.ts <tarball>");
  process.exit(2);
}

const problems: string[] = [];
const extract = mkdtempSync(join(tmpdir(), "os-audit-"));
try {
  for (const [path, body] of readTarball(tarball)) {
    if (path.split("/").includes("..") || path.startsWith("/")) throw new Error(`unsafe path in tarball: ${path}`);
    mkdirSync(dirname(join(extract, path)), { recursive: true });
    writeFileSync(join(extract, path), body);
  }
  const pkgRoot = join(extract, "package");
  const files = walk(pkgRoot).map((f) => relative(pkgRoot, f).split(sep).join("/"));
  const pkg = JSON.parse(readFileSync(join(pkgRoot, "package.json"), "utf8")) as Record<string, any>;

  // 1. File allowlist ---------------------------------------------------------------------
  const allowed = [
    /^package\.json$/,
    /^README\.md$/,
    /^CHANGELOG\.md$/,
    /^LICENSE$/,
    /^dist\/(cli|engine|testing|chunks)\/[\w.-]+\.js$/,
    /^dist\/types\/(engine|testing)\/[\w.-]+\.d\.ts$/,
    /^dist\/web\/index\.html$/,
    /^dist\/web\/THIRD-PARTY-LICENSES\.md$/,
    /^dist\/web\/assets\/[\w.-]+\.(js|css|svg|woff2?)$/,
    /^dist\/docs\/(user-guide|modelling-guide|reference)\.md$/,
    /^dist\/templates\/workspace\/(README\.md|AGENTS\.md|CLAUDE\.md|gitignore|tsconfig\.json)$/,
    /^dist\/templates\/starter\/(system\.json|scenarios\.json|presentation\.json|requirements\.md|starter\.test\.ts)$/,
    new RegExp(`^dist/templates/examples/(${EXAMPLES.join("|")})/(system\\.json|scenarios\\.json|presentation\\.json|requirements\\.md|[\\w-]+\\.test\\.ts)$`),
  ];
  for (const file of files) if (!allowed.some((re) => re.test(file))) problems.push(`unexpected file in package: ${file}`);
  for (const required of ["dist/cli/main.js", "dist/engine/index.js", "dist/testing/index.js", "dist/web/index.html", `dist/web/${NOTICES_FILE}`, "dist/docs/user-guide.md", "dist/docs/modelling-guide.md", "dist/docs/reference.md", "dist/templates/starter/system.json", "CHANGELOG.md"]) {
    if (!files.includes(required)) problems.push(`missing from package: ${required}`);
  }
  for (const name of EXAMPLES) if (!files.includes(`dist/templates/examples/${name}/system.json`)) problems.push(`missing example template: ${name}`);

  // 2. No framework source, no source maps ---------------------------------------------------
  for (const file of files) {
    if (file.endsWith(".map")) problems.push(`source map shipped: ${file}`);
    if (/\.(ts|tsx)$/.test(file) && !file.endsWith(".d.ts") && !file.startsWith("dist/templates/")) problems.push(`TypeScript source shipped: ${file}`);
  }

  // 3. Machine-specific paths -----------------------------------------------------------------
  const forbidden = [ROOT, homedir(), tmpdir()].filter((p) => p.length > 4);
  const userPath = /(?:\/Users\/|\/home\/|[A-Z]:\\\\?Users\\\\?)[A-Za-z0-9._-]+[\\/]/;
  for (const file of files) {
    const text = readFileSync(join(pkgRoot, file), "utf8");
    for (const p of forbidden) if (text.includes(p)) problems.push(`machine-specific path "${p}" in ${file}`);
    const match = userPath.exec(text);
    if (match) problems.push(`user home path "${match[0]}" in ${file}`);
  }

  // 4. System data only in the intended templates ------------------------------------------
  for (const file of files) {
    if (SYSTEM_FILE.test(file) && !file.startsWith("dist/templates/starter/") && !file.startsWith("dist/templates/examples/")) {
      problems.push(`system data outside the templates: ${file}`);
    }
  }
  // The interface and CLI bundles must not embed any system from this checkout (examples or private ones).
  const markers = new Set<string>();
  for (const dir of readdirSync(join(ROOT, "systems"))) {
    try {
      const def = JSON.parse(readFileSync(join(ROOT, "systems", dir, "system.json"), "utf8")) as { name?: string; description?: string };
      if (def.name) markers.add(def.name);
      if (def.description) markers.add(def.description.slice(0, 60));
    } catch {
      // not a system
    }
  }
  for (const file of files.filter((f) => /^dist\/(web|cli|engine|testing|chunks|types)\//.test(f))) {
    const text = readFileSync(join(pkgRoot, file), "utf8");
    for (const marker of markers) if (text.includes(marker)) problems.push(`system "${marker}" embedded in ${file}`);
  }

  // 5. Templates match their single source; the workshop template is main's baseline ----------
  for (const name of EXAMPLES) {
    for (const file of readdirSync(join(pkgRoot, "dist", "templates", "examples", name))) {
      const packed = readFileSync(join(pkgRoot, "dist", "templates", "examples", name, file), "utf8");
      if (packed !== readFileSync(join(ROOT, "systems", name, file), "utf8")) problems.push(`template ${name}/${file} differs from systems/${name}/${file}`);
    }
  }

  for (const file of baselineDifferences(join(pkgRoot, "dist", "templates", "examples", BASELINE_SYSTEM), join(ROOT, "templates", "workshop-baseline.json"))) {
    problems.push(`workshop template ${BASELINE_SYSTEM}/${file} differs from the approved baseline (templates/workshop-baseline.json)`);
  }

  // 6. Version stamping and package metadata ----------------------------------------------------
  for (const doc of ["user-guide.md", "modelling-guide.md", "reference.md"]) {
    if (!readFileSync(join(pkgRoot, "dist", "docs", doc), "utf8").startsWith(`<!-- Orchestration Studio ${pkg.version}.`)) problems.push(`dist/docs/${doc} is not stamped with ${pkg.version}`);
  }
  if (JSON.stringify(Object.keys(pkg.dependencies ?? {})) !== JSON.stringify(["zod"])) problems.push(`runtime dependencies must be zod only, got ${JSON.stringify(pkg.dependencies)}`);
  if (pkg.bin?.["orchestration-studio"] !== "dist/cli/main.js") problems.push("bin orchestration-studio is not dist/cli/main.js");
  if (!readFileSync(join(pkgRoot, "dist", "cli", "main.js"), "utf8").startsWith("#!/usr/bin/env node")) problems.push("dist/cli/main.js has no shebang");

  // 7. Package metadata ---------------------------------------------------------------------------
  const repoUrl = /^git\+(https:\/\/github\.com\/[\w.-]+\/[\w.-]+?)\.git$/.exec(pkg.repository?.url ?? "")?.[1];
  if (pkg.repository?.type !== "git" || !repoUrl) problems.push(`repository must be { "type": "git", "url": "git+https://github.com/<owner>/<repo>.git" }, got ${JSON.stringify(pkg.repository)}`);
  if (repoUrl && pkg.homepage !== `${repoUrl}#readme`) problems.push(`homepage must be ${repoUrl}#readme, got ${pkg.homepage}`);
  if (repoUrl && pkg.bugs?.url !== `${repoUrl}/issues`) problems.push(`bugs.url must be ${repoUrl}/issues, got ${JSON.stringify(pkg.bugs)}`);
  if (pkg.license !== "MIT") problems.push(`license must be MIT, got ${pkg.license}`);
  if (typeof pkg.engines?.node !== "string") problems.push("engines.node is missing");

  // 8. Links ----------------------------------------------------------------------------------------
  // The shipped docs link each other relatively, inside the package. The README is also shown on
  // npmjs.com, where relative links don't resolve, so it links to the repository at this version's tag.
  for (const doc of ["CHANGELOG.md", ...files.filter((f) => f.startsWith("dist/docs/"))]) {
    for (const [, target] of readFileSync(join(pkgRoot, doc), "utf8").matchAll(/\]\(([^)\s]+)\)/g)) {
      if (/^[a-z]+:|^#/.test(target!)) continue;
      if (!files.includes(join(doc, "..", target!.split("#")[0]!).split(sep).join("/"))) problems.push(`${doc} links to ${target}, which is not in the package`);
    }
  }
  const tagged = repoUrl ? `${repoUrl}/blob/v${pkg.version}/` : null;
  for (const [, target] of readFileSync(join(pkgRoot, "README.md"), "utf8").matchAll(/\]\(([^)\s]+)\)/g)) {
    if (/^#/.test(target!) || (/^https?:/.test(target!) && !target!.startsWith(repoUrl ?? "\0"))) continue;
    if (repoUrl && /^(\/(issues|security|releases)(\/[\w/-]*)?)?$/.test(target!.slice(repoUrl.length))) continue; // the repository's own pages
    if (!tagged || !target!.startsWith(tagged)) {
      problems.push(`README.md links to ${target}; links into the repository must be absolute, at this version's tag (${tagged ?? "<repository>/blob/v<version>/"}…)`);
      continue;
    }
    const path = target!.slice(tagged.length).split("#")[0]!;
    if (!existsSync(join(ROOT, path))) problems.push(`README.md links to ${path}, which does not exist in this checkout`);
  }

  // 9. Third-party notices are complete; the Node bundles contain no third-party code --------------
  const notices = parseNotices(readFileSync(join(pkgRoot, "dist", "web", NOTICES_FILE), "utf8"));
  const expected = bundledPackages(ROOT);
  const noticed = new Map(notices.map((n) => [n.name, n]));
  for (const p of expected) {
    const n = noticed.get(p.name);
    if (!n) problems.push(`${NOTICES_FILE} lacks bundled package ${p.name} ${p.version}`);
    else if (n.version !== p.version) problems.push(`${NOTICES_FILE} lists ${p.name} ${n.version}, but ${p.version} is locked`);
    else if (n.body.length < 100) problems.push(`${NOTICES_FILE} has no licence text for ${p.name}`);
  }
  for (const n of notices) if (!expected.some((p) => p.name === n.name)) problems.push(`${NOTICES_FILE} lists ${n.name}, which is not a bundled package (scripts/third-party.ts)`);
  for (const file of files.filter((f) => /^dist\/(cli|engine|testing|chunks)\/.*\.js$/.test(f))) {
    const text = readFileSync(join(pkgRoot, file), "utf8");
    for (const [, spec] of text.matchAll(/(?:^|\n)\s*(?:import|export)\b[^;\n]*?\bfrom\s*"([^"]+)"/g)) {
      if (!spec!.startsWith(".") && !spec!.startsWith("node:") && spec !== "zod") problems.push(`${file} imports ${spec}, which is neither zod nor a Node built-in`);
    }
    for (const [, spec] of text.matchAll(/\bimport\(\s*"([^"]+)"\s*\)/g)) {
      if (!spec!.startsWith(".") && !spec!.startsWith("node:")) problems.push(`${file} dynamically imports ${spec}`);
    }
  }

  const size = files.reduce((n, f) => n + statSync(join(pkgRoot, f)).size, 0);
  if (problems.length === 0) {
    console.log(`Package audit passed: ${files.length} files, ${(size / 1024).toFixed(0)} KiB unpacked, version ${pkg.version}.`);
  } else {
    console.error(`Package audit FAILED (${problems.length}):`);
    for (const p of problems) console.error(`  - ${p}`);
    process.exitCode = 1;
  }
} finally {
  rmSync(extract, { recursive: true, force: true });
}

function walk(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(join(dir, e.name)) : [join(dir, e.name)]));
}
