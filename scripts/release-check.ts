/**
 * Release gates, in two stages (see RELEASING.md). Neither stage publishes, tags or pushes anything.
 *
 *   tsx scripts/release-check.ts --stage pre-tag  [--allow-private] [--skip-gates]
 *     Before tagging, on the release commit:
 *     - the working tree is clean; the version is a release (not a prerelease) and package.json
 *       and package-lock.json agree;
 *     - CHANGELOG.md's first entry is "## <version> (YYYY-MM-DD)";
 *     - repository, homepage and bugs are set; no "TODO before publication" markers remain;
 *     - the README links to the repository at this version's tag;
 *     - the tag v<version> does not exist yet (locally or on origin);
 *     - "private": true has been removed (--allow-private for a dry run before publication is authorised);
 *     - the gates pass: typecheck, tests, and the acceptance test (build, pack, audit, workspace).
 *
 *   tsx scripts/release-check.ts --stage publish --tag v<version> [--out <dir>] [--allow-private]
 *     Immediately before publication, on a checkout of the tag (the release workflow, or a manual
 *     first publish):
 *     - the working tree is clean and HEAD is the tagged commit;
 *     - the tag is annotated, equals v<package.json version>, and its commit is on main
 *       (an ancestor of origin/main, or of main when there is no remote);
 *     - CHANGELOG.md has a dated entry for the version; "private" is absent;
 *     - the npm registry is checked again: the version must not exist, and the package name must
 *       be free (first release) or already this package;
 *     - the tarball is packed from this checkout, audited, and acceptance-tested; its own
 *       package.json version equals the tag. Its path is written to <out>/TARBALL.
 *
 * Exit codes: 0 all checks passed, 1 a check failed, 2 usage error.
 */
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { readTarball } from "./tarball";

const ROOT = join(import.meta.dirname, "..");
const isWindows = process.platform === "win32";

const { values } = parseArgs({
  options: {
    stage: { type: "string" },
    tag: { type: "string" },
    out: { type: "string" },
    "allow-private": { type: "boolean", default: false },
    "skip-gates": { type: "boolean", default: false },
  },
});
if (values.stage !== "pre-tag" && values.stage !== "publish") usage("--stage must be pre-tag or publish");
if (values.stage === "publish" && !values.tag) usage("--stage publish needs --tag v<version>");

const pkg = JSON.parse(readFileSync(join(ROOT, "package.json"), "utf8")) as Record<string, any>;
const lock = JSON.parse(readFileSync(join(ROOT, "package-lock.json"), "utf8")) as Record<string, any>;
const version: string = pkg.version;
const tag = `v${version}`;
const problems: string[] = [];
const passed: string[] = [];
const check = (ok: boolean, good: string, bad: string) => (ok ? passed.push(good) : problems.push(bad));

// Common checks ---------------------------------------------------------------------------------
check(git(["status", "--porcelain"]).out === "", "working tree is clean", `working tree has uncommitted changes:\n${git(["status", "--short"]).out}`);
check(/^\d+\.\d+\.\d+$/.test(version), `version ${version} is a release version`, `version ${version} is not a release version (x.y.z)`);
check(lock.version === version && lock.packages?.[""]?.version === version, "package-lock.json matches package.json", `package-lock.json version (${lock.version}) differs from package.json (${version}); run npm install --package-lock-only`);
const changelog = readFileSync(join(ROOT, "CHANGELOG.md"), "utf8");
const firstEntry = /^## (.+)$/m.exec(changelog)?.[1];
const dated = new RegExp(`^## ${version.replace(/\./g, "\\.")} \\((\\d{4}-\\d{2}-\\d{2})\\)$`, "m").exec(changelog);
if (values.stage === "pre-tag") {
  check(firstEntry === dated?.[0].slice(3), `CHANGELOG.md's first entry is ${version} (${dated?.[1]})`, `CHANGELOG.md's first entry must be "## ${version} (YYYY-MM-DD)", found "## ${firstEntry}"`);
} else {
  check(dated !== null, `CHANGELOG.md has a dated entry for ${version}`, `CHANGELOG.md has no "## ${version} (YYYY-MM-DD)" entry`);
}
const privateOk = pkg.private !== true || values["allow-private"];
check(privateOk, pkg.private === true ? '"private": true is still set (allowed by --allow-private)' : '"private" is not set', '"private": true is still set. Remove it only when publication is explicitly authorised (or pass --allow-private for a dry run).');

if (values.stage === "pre-tag") preTag();
else publish(values.tag!);

report();

// -----------------------------------------------------------------------------------------------

function preTag(): void {
  const repo = /^git\+(https:\/\/github\.com\/[\w.-]+\/[\w.-]+?)\.git$/.exec(pkg.repository?.url ?? "")?.[1];
  check(Boolean(repo && pkg.homepage && pkg.bugs?.url), `repository metadata points to ${repo}`, "package.json lacks repository, homepage or bugs");
  const todo = ["README.md", "SECURITY.md", "CONTRIBUTING.md", "docs/user-guide.md", "docs/modelling-guide.md", "docs/reference.md", "templates/workspace/README.md"].filter((f) =>
    /TODO before publication/i.test(readFileSync(join(ROOT, f), "utf8")),
  );
  check(todo.length === 0, 'no "TODO before publication" markers', `"TODO before publication" remains in ${todo.join(", ")}`);
  const readme = readFileSync(join(ROOT, "README.md"), "utf8");
  const stale = [...readme.matchAll(/\/blob\/(v[^/]+)\//g)].map((m) => m[1]).filter((t) => t !== tag);
  check(readme.includes(`/blob/${tag}/`) && stale.length === 0, `README links point to ${tag}`, `README links must point to /blob/${tag}/ (found ${[...new Set(stale)].join(", ") || "none"})`);
  check(git(["rev-parse", "--verify", "--quiet", `refs/tags/${tag}`]).out === "", `tag ${tag} does not exist locally`, `tag ${tag} already exists locally`);
  if (git(["remote"]).out.split("\n").includes("origin")) {
    const remote = git(["ls-remote", "--tags", "origin", `refs/tags/${tag}`]);
    check(remote.status === 0 && remote.out === "", `tag ${tag} does not exist on origin`, remote.status !== 0 ? `could not list origin's tags: ${remote.out}` : `tag ${tag} already exists on origin`);
  }
  if (values["skip-gates"]) {
    passed.push("gates skipped (--skip-gates)");
    return;
  }
  gate("npm", ["run", "typecheck"], "typecheck");
  gate("npm", ["test"], "tests");
  gate("npm", ["run", "test:acceptance"], "acceptance test (build, pack, audit, workspace)");
}

function publish(requested: string): void {
  check(requested === tag, `tag ${requested} equals v<package.json version>`, `tag ${requested} does not match package.json version ${version} (expected ${tag})`);
  const type = git(["cat-file", "-t", `refs/tags/${requested}`]).out;
  check(type === "tag", `${requested} is an annotated tag`, type === "" ? `tag ${requested} does not exist` : `${requested} is a lightweight tag; release tags are annotated (git tag -a)`);
  const tagged = git(["rev-parse", "--verify", "--quiet", `refs/tags/${requested}^{commit}`]).out;
  const head = git(["rev-parse", "HEAD"]).out;
  check(tagged !== "" && tagged === head, `HEAD is the tagged commit ${tagged.slice(0, 7)}`, `HEAD (${head.slice(0, 7)}) is not the commit tagged ${requested} (${tagged.slice(0, 7) || "none"})`);
  const main = git(["rev-parse", "--verify", "--quiet", "refs/remotes/origin/main"]).out ? "origin/main" : "main";
  check(
    tagged !== "" && git(["merge-base", "--is-ancestor", tagged, main]).status === 0,
    `the tagged commit is on ${main}`,
    `the tagged commit is not on ${main}: release only merged, approved commits (fetch origin first)`,
  );

  // The registry, immediately before publication.
  const name: string = pkg.name;
  const exists = npmView(`${name}@${version}`, "version");
  check(exists.missing, `${name}@${version} is not yet on npm`, exists.error ?? `${name}@${version} is already published; versions are never reused`);
  const pkgInfo = npmView(name, "repository.url");
  if (pkgInfo.missing) passed.push(`the package name ${name} is free on npm (first publication)`);
  else if (pkgInfo.error) problems.push(pkgInfo.error);
  else check(pkgInfo.value === pkg.repository?.url, `${name} on npm is this package (${pkgInfo.value})`, `${name} on npm belongs to a different repository (${pkgInfo.value}); do not publish`);

  // Pack, audit and acceptance-test the tarball that will be published.
  if (problems.length > 0) return; // don't pack a release that already failed
  const out = resolve(values.out ?? join(ROOT, "release-out"));
  mkdirSync(out, { recursive: true });
  for (const f of readdirSync(out)) if (/^orchestration-studio-.*\.tgz$/.test(f)) problems.push(`${out} already holds ${f}; use an empty --out directory`);
  if (problems.length > 0) return;
  gate("npm", ["pack", "--silent", "--pack-destination", out], "npm pack");
  const tgz = join(out, `${name}-${version}.tgz`);
  if (!existsSync(tgz)) {
    problems.push(`npm pack did not produce ${tgz}`);
    return;
  }
  const packed = JSON.parse(readTarball(tgz).get("package/package.json")?.toString("utf8") ?? "{}") as { version?: string };
  check(packed.version === version, `the tarball's package.json version is ${version}`, `the tarball's package.json version is ${packed.version}`);
  gate(process.execPath, ["--import", "tsx", join(ROOT, "scripts", "audit-package.ts"), tgz], "package audit of the tarball");
  gate("npm", ["run", "test:acceptance"], "acceptance test of the tarball", { ACCEPTANCE_TARBALL: tgz });
  const integrity = `sha512-${createHash("sha512").update(readFileSync(tgz)).digest("base64")}`;
  writeFileSync(join(out, "TARBALL"), `${tgz}\n`);
  passed.push(`tarball ready: ${tgz} (${integrity})`);
}

function gate(command: string, args: string[], what: string, extraEnv: Record<string, string> = {}): void {
  console.log(`\n--- ${what}: ${command === process.execPath ? "node" : command} ${args.join(" ")}`);
  const r = run(command, args, { stdio: "inherit", env: { ...process.env, ...extraEnv } });
  check(r.status === 0, what, `${what} failed (exit ${r.status})`);
}

function npmView(spec: string, field: string): { missing: boolean; value?: string; error?: string } {
  const r = run("npm", ["view", spec, field, "--json"], {});
  if (r.status === 0) return { missing: r.out.trim() === "", value: r.out.trim() ? (JSON.parse(r.out) as string) : undefined };
  if (/E404|404 Not Found/.test(r.out)) return { missing: true };
  return { missing: false, error: `could not query the npm registry for ${spec}: ${r.out.trim().split("\n").slice(-3).join(" ")}` };
}

function git(args: string[]) {
  const r = run("git", args, {});
  return { status: r.status, out: r.out.trim() };
}

function run(command: string, args: string[], options: { stdio?: "inherit"; env?: NodeJS.ProcessEnv }): { status: number; out: string } {
  const shell = isWindows && command === "npm";
  const quote = (a: string) => (/^[\w@%+=:,./\\-]+$/.test(a) ? a : `"${a.replace(/"/g, '""')}"`);
  const r = spawnSync(shell ? [command, ...args].map(quote).join(" ") : command, shell ? [] : args, {
    cwd: ROOT,
    encoding: "utf8",
    shell,
    stdio: options.stdio ?? "pipe",
    env: options.env ?? process.env,
  });
  if (r.error) return { status: 1, out: r.error.message };
  return { status: r.status ?? 1, out: `${r.stdout ?? ""}${r.stderr ?? ""}` };
}

function report(): void {
  console.log(`\nRelease check (${values.stage}) for ${tag}:`);
  for (const p of passed) console.log(`  ✓ ${p}`);
  for (const p of problems) console.log(`  ✗ ${p}`);
  console.log(problems.length === 0 ? "\nAll checks passed." : `\n${problems.length} check(s) failed.`);
  process.exitCode = problems.length === 0 ? 0 : 1;
}

function usage(message: string): never {
  console.error(`${message}\nUsage: tsx scripts/release-check.ts --stage pre-tag [--allow-private] [--skip-gates]\n       tsx scripts/release-check.ts --stage publish --tag v<version> [--out <dir>] [--allow-private]`);
  process.exit(2);
}
