#!/usr/bin/env node
/**
 * Acceptance test of a packed orchestration-studio tarball in a completely separate workspace.
 *
 *   node acceptance-workspace.mjs <orchestration-studio-x.y.z.tgz> [forbidden-path]
 *
 * This script is SELF-CONTAINED and PLATFORM-INDEPENDENT: plain Node.js (no TypeScript, no
 * dependencies, no shell utilities), so it runs the same on Linux, macOS and Windows, and on a
 * machine or container that has only Node, npm and the tarball. It never refers to the framework
 * source checkout.
 *
 * forbidden-path (optional): a path that must not appear anywhere in the workspace (the framework
 * checkout, when run on the developer's machine).
 *
 * KEEP=1 keeps the temporary directory for inspection.
 */
import { spawn, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  appendFileSync,
  copyFileSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmdirSync,
  rmSync,
  symlinkSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { request } from "node:http";
import { networkInterfaces, platform, arch, tmpdir } from "node:os";
import { basename, join, sep } from "node:path";

const [tgzArg, forbidden = ""] = process.argv.slice(2);
if (!tgzArg) {
  console.error("Usage: node acceptance-workspace.mjs <orchestration-studio-x.y.z.tgz> [forbidden-path]");
  process.exit(2);
}

const isWindows = process.platform === "win32";
const pass = (message) => console.log(`  \u001b[32m✓\u001b[0m ${message}`);
const step = (message) => console.log(`\n\u001b[1m${message}\u001b[0m`);
class Failure extends Error {}
const fail = (message, detail) => {
  if (detail) console.error(detail);
  throw new Failure(message);
};

const T = realpathSync(mkdtempSync(join(tmpdir(), "os-acceptance-")));
const servers = [];
const env = {
  ...process.env,
  npm_config_cache: join(T, "npm-cache"),
  npm_config_update_notifier: "false",
  npm_config_fund: "false",
  npm_config_audit: "false",
  CI: "1",
};
delete env.NODE_PATH;
delete env.ORCHESTRATION_STUDIO_DELEGATED;

/** Quote an argument for cmd.exe (npm and npx are .cmd shims on Windows and need a shell). */
const winQuote = (a) => (/^[\w@%+=:,./\\-]+$/.test(a) ? a : `"${a.replace(/"/g, '""')}"`);

/** Run a command; returns { status, out } with stdout and stderr combined. */
function run(command, args, { cwd, extraEnv = {} } = {}) {
  const shell = isWindows && (command === "npm" || command === "npx");
  const result = spawnSync(shell ? [command, ...args].map(winQuote).join(" ") : command, shell ? [] : args, {
    cwd,
    env: { ...env, ...extraEnv },
    encoding: "utf8",
    shell,
    maxBuffer: 64 * 1024 * 1024,
  });
  if (result.error) throw result.error;
  // Checks match plain text: tools colour their output when the environment asks for it
  // (FORCE_COLOR, which CI runners may set), even though it is captured here.
  return { status: result.status, out: stripColour(`${result.stdout ?? ""}${result.stderr ?? ""}`) };
}

const stripColour = (text) => text.replace(/\x1b\[[0-9;]*m/g, "");

/** Run and require exit code 0. */
function ok(command, args, options, what) {
  const r = run(command, args, options);
  if (r.status !== 0) fail(`${what} failed (exit ${r.status})`, r.out);
  return r.out;
}

/** The installed CLI of a workspace, run directly with this Node (no shim). */
const cliOf = (workspace) => join(workspace, "node_modules", "orchestration-studio", "dist", "cli", "main.js");
const os = (workspace, args, options = {}) => run(process.execPath, [cliOf(workspace), ...args], { cwd: workspace, ...options });

function walk(dir, { skip = () => false } = {}) {
  const out = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (skip(path, entry)) continue;
    out.push({ path, entry });
    if (entry.isDirectory()) out.push(...walk(path, { skip }));
  }
  return out;
}

const read = (path) => readFileSync(path, "utf8");
const firstLine = (path) => read(path).split("\n", 1)[0];

async function main() {
  copyFileSync(tgzArg, join(T, basename(tgzArg)));
  const TGZ = basename(tgzArg);
  const VERSION = /^orchestration-studio-(.*)\.tgz$/.exec(TGZ)?.[1];
  if (!VERSION) fail(`not a package tarball name: ${TGZ}`);
  const npmVersion = run("npm", ["--version"], { cwd: T }).out.trim();
  console.log(`Platform: ${platform()} ${arch()}, Node ${process.version}, npm ${npmVersion}`);
  console.log(`Workspace area: ${T}`);
  const WS = join(T, "ws");

  step("1. init a new workspace from the tarball (npx), pinning the tarball");
  const init = ok("npx", ["--yes", "--package", `./${TGZ}`, "orchestration-studio", "init", "ws", "--system", "demo", "--with-tests", "--package-spec", `file:../${TGZ}`], { cwd: T }, "npx init");
  if (!init.includes("Created a new Orchestration Studio workspace")) fail("init did not report a new workspace", init);
  for (const f of ["package.json", "README.md", ".gitignore", "AGENTS.md", "CLAUDE.md", "tsconfig.json", "systems/demo/system.json", "systems/demo/scenarios.json", "systems/demo/requirements.md", "systems/demo/presentation.json", "systems/demo/demo.test.ts"]) {
    if (!existsSync(join(WS, f))) fail(`init did not create ${f}`);
  }
  pass("init created the workspace files and the starter system 'demo'");

  step("2. npm install");
  ok("npm", ["install", "--no-audit", "--no-fund", "--loglevel=error"], { cwd: WS }, "npm install");
  pass("installed");

  step("3. independence from the framework checkout");
  const resolved = run(process.execPath, ["-p", "require.resolve('orchestration-studio/package.json')"], { cwd: WS }).out.trim();
  if (!resolved.startsWith(join(WS, "node_modules") + sep)) fail(`resolves outside the workspace: ${resolved}`);
  pass(`orchestration-studio resolves inside the workspace (${resolved})`);
  const installed = walk(join(WS, "node_modules", "orchestration-studio"));
  if (installed.some(({ path }) => lstatSync(path).isSymbolicLink())) fail("the installed package contains symbolic links");
  pass("no symbolic links in the installed package");
  const source = installed.filter(({ path, entry }) => entry.isFile() && /\.tsx?$/.test(path) && !path.endsWith(".d.ts") && !path.includes(`${sep}dist${sep}templates${sep}`));
  if (source.length > 0) fail(`framework TypeScript source was installed: ${source.map((s) => s.path).join(", ")}`);
  pass("no framework source installed");
  if (forbidden) {
    const leaks = walk(T, { skip: (path) => path === join(T, "npm-cache") })
      .filter(({ entry }) => entry.isFile())
      .filter(({ path }) => {
        const buf = readFileSync(path);
        return !buf.includes(0) && buf.toString("utf8").includes(forbidden);
      });
    if (leaks.length > 0) fail(`the workspace refers to ${forbidden}: ${leaks.map((l) => l.path).join(", ")}`);
    pass("nothing in the workspace refers to the framework checkout");
  }

  step("4. the pinned version is the installed version");
  const installedVersion = JSON.parse(read(join(WS, "node_modules", "orchestration-studio", "package.json"))).version;
  const shimVersion = ok("npx", ["orchestration-studio", "--version"], { cwd: WS }, "npx orchestration-studio --version").trim();
  const spec = JSON.parse(read(join(WS, "package.json"))).devDependencies["orchestration-studio"];
  if (installedVersion !== VERSION) fail(`installed ${installedVersion}, expected ${VERSION}`);
  if (shimVersion !== VERSION) fail(`CLI reports ${shimVersion}, expected ${VERSION}`);
  if (spec !== `file:../${TGZ}`) fail(`package.json pins '${spec}'`);
  if (!firstLine(join(WS, "node_modules", "orchestration-studio", "dist", "docs", "modelling-guide.md")).includes(`Orchestration Studio ${VERSION}.`)) fail(`docs are not stamped with ${VERSION}`);
  pass(`package.json pins file:../${TGZ} = ${VERSION}; installed, CLI (through the npx shim) and docs all report ${VERSION}`);
  ok(process.execPath, [cliOf(WS), "init", join(T, "plain")], { cwd: WS }, "plain init");
  if (JSON.parse(read(join(T, "plain", "package.json"))).devDependencies["orchestration-studio"] !== VERSION) fail("init does not pin the exact version");
  pass(`a default init pins exactly ${VERSION}`);

  step("4b. the generated AGENTS.md resolves the installed, version-matched docs; CLAUDE.md imports AGENTS.md");
  if (!read(join(WS, "CLAUDE.md")).split(/\r?\n/).includes("@AGENTS.md")) fail("CLAUDE.md does not import AGENTS.md");
  const agents = read(join(WS, "AGENTS.md"));
  const imports = agents.split(/\r?\n/).filter((l) => l.startsWith("@")).map((l) => l.slice(1));
  if (imports.length !== 2) fail(`expected 2 @imports in AGENTS.md, found: ${imports.join(", ")}`);
  for (const doc of imports) {
    const path = join(WS, doc); // @imports resolve relative to the file that contains them
    if (!existsSync(path)) fail(`AGENTS.md imports ${doc}, which does not exist in the workspace`);
    if (!agents.includes(`\`${doc}\``)) fail(`AGENTS.md does not name ${doc} in plain text for assistants without @imports`);
    if (!firstLine(path).includes(`Orchestration Studio ${VERSION}.`)) fail(`${doc} is not the ${VERSION} documentation`);
    if (!realpathSync(path).startsWith(join(WS, "node_modules", "orchestration-studio") + sep)) fail(`${doc} resolves outside the installed package`);
  }
  if (!/## Modelling systems|## Changing a system's behaviour/.test(read(join(WS, imports[0])))) fail("the modelling guide has no workflow section");
  const docsOut = os(WS, ["docs"]).out;
  const listedDocs = docsOut.split(/\r?\n/).map((l) => /:\s+(.+\.md)\s*$/.exec(l)?.[1]).filter(Boolean);
  if (listedDocs.length !== 3) fail("docs did not list three guides", docsOut);
  for (const doc of listedDocs) if (!existsSync(doc)) fail(`docs lists ${doc}, which does not exist`);
  pass(`AGENTS.md imports ${imports.join(" and ")}: both exist in the installed package and are stamped ${VERSION}; every file 'docs' lists exists`);

  step("5. validate and test (scenarios + custom TypeScript test via orchestration-studio/testing)");
  const validate = os(WS, ["validate"]);
  if (validate.status !== 0) fail("validate failed", validate.out);
  pass(`validate: ${validate.out.trim().split(/\r?\n/).pop()}`);
  const test = os(WS, ["test"]);
  if (test.status !== 0) fail("test failed", test.out);
  if (!test.out.includes("Scenarios: 5 passed, 0 failed")) fail("scenario summary missing", test.out);
  if (!test.out.includes("Custom tests: 1 file(s)")) fail("custom tests were not run", test.out);
  if (!/Test Files\s+1 passed/.test(test.out)) fail("vitest did not pass", test.out);
  pass("test: 5 scenarios and 1 custom test file passed");
  if (os(WS, ["test", "--scenarios-only"]).out.includes("Custom tests")) fail("--scenarios-only ran custom tests");
  pass("--scenarios-only skips custom tests");

  step("6. multi-system: a second system (data only) and a packaged example template");
  mkdirSync(join(WS, "systems", "second"), { recursive: true });
  writeFileSync(
    join(WS, "systems", "second", "system.json"),
    JSON.stringify({
      id: "second",
      name: "Second",
      components: [{ id: "svc", label: "Service" }],
      operations: [{ id: "lookup", component: "svc", label: "Lookup", response: { fields: { value: { type: "integer" } } }, default: { value: 1 } }],
      input: { n: { type: "integer", label: "N", default: 1 } },
      initialState: { status: "new" },
      nodes: [
        { id: "start", type: "trigger", label: "Start", next: "check" },
        { id: "check", type: "decision", label: "N positive?", condition: { left: { ref: "input.n" }, op: "gt", right: { value: 0 } }, onTrue: "yes", onFalse: "no" },
        { id: "yes", type: "outcome", label: "Yes", result: "yes" },
        { id: "no", type: "outcome", label: "No", result: "no" },
      ],
    }),
  );
  writeFileSync(join(WS, "systems", "second", "scenarios.json"), JSON.stringify({ scenarios: [{ name: "positive", input: { n: 2 }, expect: { outcome: { result: "yes" } } }] }));
  const init2 = os(WS, ["init", ".", "--template", "transaction-processing", "--with-tests"]).out;
  if (!init2.includes("already an Orchestration Studio workspace")) fail("init on an existing workspace did not say so", init2);
  if (!existsSync(join(WS, "systems", "transaction-processing", "transaction-processing.test.ts"))) fail("the example template was not added");
  if (os(WS, ["validate"]).status !== 0) fail("multi-system validate failed");
  const tp = os(WS, ["test", "--system", "transaction-processing"]);
  if (tp.status !== 0) fail("the transaction-processing template's tests failed", tp.out);
  if (!os(WS, ["simulate", "positive", "--system", "second"]).out.includes("Expectation: met")) fail("simulate --system second failed");
  pass("3 systems valid; the example template's scenarios and custom test pass; simulate works");

  step("6b. customer-onboarding template without --with-tests: npm test needs no vitest");
  const CO = join(T, "co");
  ok(process.execPath, [cliOf(WS), "init", "co", "--template", "customer-onboarding", "--package-spec", `file:../${TGZ}`], { cwd: T }, "init co");
  if (walk(join(CO, "systems")).some(({ path }) => path.endsWith(".test.ts"))) fail("a custom test was copied without --with-tests");
  if (read(join(CO, "package.json")).includes("vitest")) fail("package.json declares vitest without --with-tests");
  ok("npm", ["install", "--no-audit", "--no-fund", "--loglevel=error"], { cwd: CO }, "npm install (co)");
  if (existsSync(join(CO, "node_modules", "vitest"))) fail("vitest was installed");
  const coTest = run("npm", ["test"], { cwd: CO });
  if (coTest.status !== 0) fail("npm test failed without vitest", coTest.out);
  const summary = /Scenarios: \d+ passed, 0 failed/.exec(coTest.out)?.[0];
  if (!summary) fail("no scenario summary", coTest.out);
  if (coTest.out.includes("Custom tests")) fail("custom tests were attempted");
  pass(`npm test: ${summary}, no vitest installed or needed`);

  step("7. re-running init changes nothing");
  const sum = () => {
    const hash = createHash("sha256");
    const files = walk(WS, { skip: (path) => path === join(WS, "node_modules") })
      .filter(({ entry }) => entry.isFile())
      .map(({ path }) => path)
      .sort();
    for (const f of files) hash.update(f).update(readFileSync(f));
    return hash.digest("hex");
  };
  const before = sum();
  os(WS, ["init"]);
  if (sum() !== before) fail("re-running init changed files");
  pass("no file changed");

  step("8. open: local server, live refresh, security");
  mkdirSync(join(T, "outside", "leak"), { recursive: true });
  writeFileSync(join(T, "outside", "leak", "system.json"), '{"leak":"SECRET-OUTSIDE"}');
  // A directory symlink (a junction on Windows, which needs no special privileges; lstat reports both as links).
  symlinkSync(join(T, "outside", "leak"), join(WS, "systems", "linked"), isWindows ? "junction" : "dir");
  writeFileSync(join(WS, ".env"), "SECRET=1\n");
  const url = await startServer(WS);
  pass(`serving at ${url}`);
  await checkServer(url, VERSION, WS);
  await stopServers();
  // Remove the link itself, never its target (a junction is removed as a directory on Windows).
  try {
    unlinkSync(join(WS, "systems", "linked"));
  } catch {
    rmdirSync(join(WS, "systems", "linked"));
  }
  if (!existsSync(join(T, "outside", "leak", "system.json"))) fail("removing the link removed its target");
  rmSync(join(WS, ".env"));
  rmSync(join(WS, "systems", "third"), { recursive: true, force: true });
  pass("server stopped");

  step("9. broken JSON is reported with its file");
  const demo = join(WS, "systems", "demo", "system.json");
  const backup = read(demo);
  writeFileSync(demo, '{ "id": \n');
  const broken = os(WS, ["validate"]);
  if (broken.status === 0) fail("validate passed on broken JSON");
  if (!broken.out.includes("system.json") || !broken.out.includes("Invalid JSON")) fail("the problem was not reported clearly", broken.out);
  writeFileSync(demo, backup);
  pass("validate exits 1 and names system.json");

  step("10. version delegation from another copy of the CLI");
  const G = join(T, "global");
  mkdirSync(G);
  ok("npm", ["init", "-y"], { cwd: G }, "npm init");
  ok("npm", ["install", "--no-audit", "--no-fund", "--loglevel=error", `../${TGZ}`], { cwd: G }, "npm install (global copy)");
  // Make the "global" copy look like a different version, so the hand-over is visible.
  const globalPkg = join(G, "node_modules", "orchestration-studio", "package.json");
  writeFileSync(globalPkg, JSON.stringify({ ...JSON.parse(read(globalPkg)), version: "0.0.0-global" }));
  const deleg = run(process.execPath, [cliOf(G), "validate"], { cwd: WS });
  if (deleg.status !== 0) fail("delegated validate failed", deleg.out);
  if (!deleg.out.includes(`Using this workspace's orchestration-studio ${VERSION} (this CLI is 0.0.0-global)`)) fail("no hand-over to the workspace's version", deleg.out);
  if (deleg.out.split("Using this workspace's").length !== 2) fail("delegated more than once");
  const deleg2 = run(process.execPath, [cliOf(G), "validate"], { cwd: WS, extraEnv: { ORCHESTRATION_STUDIO_DELEGATED: "1" } });
  if (deleg2.out.includes("Using this workspace's")) fail("a delegated process delegated again");
  pass("a different CLI copy hands over to the pinned local version exactly once");

  console.log(`\n\u001b[32mAcceptance test passed\u001b[0m (${platform()} ${arch()}, Node ${process.version})`);
}

/** Start `open` in the workspace and resolve with the URL it prints. */
function startServer(workspace) {
  return new Promise((resolvePromise, reject) => {
    const child = spawn(process.execPath, [cliOf(workspace), "open", "--no-browser", "--port", "0"], { cwd: workspace, env, stdio: ["ignore", "pipe", "pipe"] });
    servers.push(child);
    let output = "";
    const timer = setTimeout(() => reject(new Failure(`open did not print a URL:\n${output}`)), 20_000);
    const onData = (chunk) => {
      output += chunk;
      const match = /http:\/\/127\.0\.0\.1:\d+\//.exec(output);
      if (match && output.includes("Open:")) {
        clearTimeout(timer);
        resolvePromise(match[0]);
      }
    };
    child.stdout.setEncoding("utf8").on("data", onData);
    child.stderr.setEncoding("utf8").on("data", onData);
    child.on("exit", (code) => {
      clearTimeout(timer);
      reject(new Failure(`open exited with ${code}:\n${output}`));
    });
  });
}

async function stopServers() {
  for (const child of servers.splice(0)) {
    if (child.exitCode !== null) continue;
    child.removeAllListeners("exit");
    await new Promise((r) => {
      child.once("exit", r);
      child.kill();
    });
  }
}

async function checkServer(base, version, workspace) {
  const port = Number(new URL(base).port);
  const get = (path, headers = {}, method = "GET") =>
    new Promise((resolveGet, reject) => {
      const req = request({ host: "127.0.0.1", port, path, method, headers: { Host: `127.0.0.1:${port}`, ...headers } }, (res) => {
        let body = "";
        res.setEncoding("utf8");
        res.on("data", (c) => (body += c));
        res.on("end", () => resolveGet({ status: res.statusCode, headers: res.headers, body }));
      });
      req.on("error", reject);
      req.end();
    });
  const check = (condition, message) => {
    if (!condition) fail(message);
    pass(message);
  };

  const index = await get("/");
  check(index.status === 200 && index.body.includes('<div id="root">'), "GET / serves the interface");
  check(String(index.headers["content-security-policy"]).includes("connect-src 'self'"), "strict Content-Security-Policy");
  const asset = /src="\.\/(assets\/[^"]+\.js)"/.exec(index.body)?.[1];
  check(asset !== undefined && (await get("/" + asset)).status === 200, "the interface's script is served");
  check((await get("/THIRD-PARTY-LICENSES.md")).status === 200, "the third-party licence notices are served with the interface");

  const files = JSON.parse((await get("/api/files")).body);
  const systems = new Set(Object.keys(files.files).map((k) => k.split("/")[0]));
  check(["demo", "second", "transaction-processing"].every((s) => systems.has(s)), "/api/files lists all three systems");
  check(!JSON.stringify(files).includes("SECRET"), "no file outside the allowlist is exposed (.env, symlink target)");
  check(/symbolic link/.test(files.unreadable["linked/system.json"] ?? ""), "the symlinked system is reported, not followed");
  check(files.workspace.name === "ws" && files.workspace.frameworkVersion === version, "workspace name and framework version are reported");

  for (const path of ["/../package.json", "/%2e%2e/%2e%2e/package.json", "/systems/demo/system.json", "/.env", "/node_modules/orchestration-studio/package.json", "/..%5c..%5cpackage.json"]) {
    check((await get(path)).status === 404, `${path} is not served`);
  }
  check((await get("/api/files", { Host: "evil.test" })).status === 403, "foreign Host header rejected (DNS rebinding)");
  check((await get("/api/files", { Origin: "http://evil.test" })).status === 403, "foreign Origin rejected");
  check((await get("/api/files", {}, "POST")).status === 405, "read-only (POST rejected)");

  const lan = Object.values(networkInterfaces())
    .flat()
    .find((i) => i && i.family === "IPv4" && !i.internal);
  if (lan) {
    const reachable = await new Promise((r) => {
      const req = request({ host: lan.address, port, path: "/", timeout: 1500 }, () => r(true));
      req.on("error", () => r(false));
      req.on("timeout", () => {
        req.destroy();
        r(false);
      });
      req.end();
    });
    check(!reachable, `not reachable on the network address ${lan.address}`);
  }

  // Live refresh over Server-Sent Events.
  const messages = [];
  const waiters = [];
  let buffer = "";
  const sse = request({ host: "127.0.0.1", port, path: "/api/events", headers: { Host: `127.0.0.1:${port}` } }, (res) => {
    res.setEncoding("utf8");
    res.on("data", (chunk) => {
      buffer += chunk;
      let i;
      while ((i = buffer.indexOf("\n\n")) >= 0) {
        const block = buffer.slice(0, i);
        buffer = buffer.slice(i + 2);
        const data = block.split("\n").find((l) => l.startsWith("data: "));
        if (!data) continue;
        const m = JSON.parse(data.slice(6));
        messages.push(m);
        for (const w of [...waiters]) {
          if (w.p(m)) {
            waiters.splice(waiters.indexOf(w), 1);
            w.r(m);
          }
        }
      }
    });
  });
  sse.on("error", () => undefined);
  sse.end();
  const waitFor = (p, what) =>
    new Promise((r, reject) => {
      const found = messages.find(p);
      if (found) return r(found);
      const t = setTimeout(() => reject(new Failure(`no live update: ${what}`)), 15_000);
      waiters.push({ p, r: (m) => (clearTimeout(t), r(m)) });
    });
  const first = await waitFor(() => true, "initial snapshot");
  check(first.seq >= 1, "the event stream starts with the current snapshot");
  mkdirSync(join(workspace, "systems", "third"), { recursive: true });
  writeFileSync(join(workspace, "systems", "third", "system.json"), "{}");
  const added = await waitFor((m) => m.seq > first.seq && "third/system.json" in m.files, "addition");
  check(true, "addition of a system is pushed live");
  appendFileSync(join(workspace, "systems", "demo", "scenarios.json"), "\n");
  const modified = await waitFor((m) => m.seq > added.seq && m.files["demo/scenarios.json"]?.endsWith("\n\n"), "modification");
  check(true, "modification is pushed live");
  rmSync(join(workspace, "systems", "second"), { recursive: true });
  const removed = await waitFor((m) => m.seq > modified.seq && !("second/system.json" in m.files), "removal");
  check(removed.seq > modified.seq && modified.seq > added.seq, "removal is pushed live, in order");
  sse.destroy();
}

let exitCode = 0;
try {
  await main();
} catch (err) {
  exitCode = 1;
  console.error(`  \u001b[31m✗ ${err instanceof Failure ? err.message : (err?.stack ?? String(err))}\u001b[0m`);
} finally {
  await stopServers();
  if (process.env.KEEP === "1") console.log(`Kept ${T}`);
  else {
    try {
      rmSync(T, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
    } catch (err) {
      console.error(`Could not remove ${T}: ${err.message}`);
    }
  }
}
process.exit(exitCode);
