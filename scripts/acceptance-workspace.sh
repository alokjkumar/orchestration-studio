#!/usr/bin/env bash
# Acceptance test of a packed orchestration-studio tarball in a completely separate
# workspace. This script is SELF-CONTAINED: it receives only the tarball and never
# refers to the framework source checkout, so it can run on a machine (or in a
# container) that has no checkout at all.
#
#   acceptance-workspace.sh <orchestration-studio-x.y.z.tgz> [forbidden-path]
#
# forbidden-path (optional): a path that must not appear anywhere in the workspace
# (the framework checkout, when run on the developer's machine).
set -euo pipefail

TGZ_IN="$1"
FORBIDDEN="${2:-}"
pass() { printf '  \033[32m✓\033[0m %s\n' "$1"; }
fail() { printf '  \033[31m✗ %s\033[0m\n' "$1" >&2; exit 1; }
step() { printf '\n\033[1m%s\033[0m\n' "$1"; }

T="$(mktemp -d "${TMPDIR:-/tmp}/os-acceptance.XXXXXX")"
T="$(cd "$T" && pwd -P)"
SERVER_PID=""
cleanup() {
  [ -n "$SERVER_PID" ] && kill "$SERVER_PID" 2>/dev/null || true
  if [ "${KEEP:-0}" = "1" ]; then echo "Kept $T"; else rm -rf "$T"; fi
}
trap cleanup EXIT

cp "$TGZ_IN" "$T/"
TGZ="$(basename "$TGZ_IN")"
VERSION="$(echo "$TGZ" | sed -E 's/^orchestration-studio-(.*)\.tgz$/\1/')"
cd "$T"
unset NODE_PATH
export npm_config_cache="$T/npm-cache" npm_config_update_notifier=false npm_config_fund=false npm_config_audit=false CI=1
echo "Platform: $(uname -s) $(uname -m), Node $(node --version), npm $(npm --version)"
echo "Workspace area: $T"

step "1. init a new workspace from the tarball (npx), pinning the tarball"
npx --yes --package "./$TGZ" orchestration-studio init ws --system demo --with-tests --package-spec "file:../$TGZ" > init.log
grep -q "Created a new Orchestration Studio workspace" init.log || fail "init did not report a new workspace"
for f in package.json README.md .gitignore AGENTS.md CLAUDE.md tsconfig.json systems/demo/system.json systems/demo/scenarios.json systems/demo/requirements.md systems/demo/presentation.json systems/demo/demo.test.ts; do
  [ -f "ws/$f" ] || fail "init did not create $f"
done
pass "init created the workspace files and the starter system 'demo'"

step "2. npm install"
cd ws
npm install --no-audit --no-fund --loglevel=error > ../install.log 2>&1 || { cat ../install.log; fail "npm install failed"; }
pass "installed"

step "3. independence from the framework checkout"
RESOLVED="$(node -p "require.resolve('orchestration-studio/package.json')")"
case "$RESOLVED" in "$T/ws/node_modules/"*) pass "orchestration-studio resolves inside the workspace ($RESOLVED)";; *) fail "resolves outside the workspace: $RESOLVED";; esac
[ -z "$(find node_modules/orchestration-studio -type l)" ] || fail "the installed package contains symbolic links"
pass "no symbolic links in the installed package"
[ -z "$(find node_modules/orchestration-studio -name '*.ts' ! -name '*.d.ts' ! -path '*/dist/templates/*')" ] || fail "framework TypeScript source was installed"
pass "no framework source installed"
if [ -n "$FORBIDDEN" ]; then
  if grep -rIl --exclude-dir=npm-cache -F "$FORBIDDEN" "$T" >/dev/null 2>&1; then fail "the workspace refers to $FORBIDDEN"; fi
  pass "nothing in the workspace refers to the framework checkout"
fi

step "4. the pinned version is the installed version"
INSTALLED="$(node -p "require('orchestration-studio/package.json').version")"
CLI_VERSION="$(npx orchestration-studio --version)"
SPEC="$(node -p "require('./package.json').devDependencies['orchestration-studio']")"
[ "$INSTALLED" = "$VERSION" ] || fail "installed $INSTALLED, expected $VERSION"
[ "$CLI_VERSION" = "$VERSION" ] || fail "CLI reports $CLI_VERSION, expected $VERSION"
[ "$SPEC" = "file:../$TGZ" ] || fail "package.json pins '$SPEC'"
head -1 node_modules/orchestration-studio/dist/docs/modelling-guide.md | grep -qF "Orchestration Studio $VERSION." || fail "docs are not stamped with $VERSION"
pass "package.json pins file:../$TGZ = $VERSION; installed, CLI and docs all report $VERSION"
# A plain `init` (no --package-spec) pins the exact running version.
npx orchestration-studio init ../plain > /dev/null
[ "$(node -p "require('../plain/package.json').devDependencies['orchestration-studio']")" = "$VERSION" ] || fail "init does not pin the exact version"
pass "a default init pins exactly $VERSION"

step "4b. the generated AGENTS.md resolves the installed, version-matched docs; CLAUDE.md imports AGENTS.md"
grep -qx '@AGENTS.md' CLAUDE.md || fail "CLAUDE.md does not import AGENTS.md"
IMPORTS="$(grep -E '^@' AGENTS.md | sed 's/^@//')"
[ "$(echo "$IMPORTS" | grep -c .)" = "2" ] || fail "expected 2 @imports in AGENTS.md, found: $IMPORTS"
for doc in $IMPORTS; do
  # @imports resolve relative to the file that contains them (the workspace root).
  [ -f "$doc" ] || fail "AGENTS.md imports $doc, which does not exist in the workspace"
  grep -qF "\`$doc\`" AGENTS.md || fail "AGENTS.md does not name $doc in plain text for assistants without @imports"
  head -1 "$doc" | grep -qF "Orchestration Studio $VERSION." || fail "$doc is not the $VERSION documentation"
  case "$(cd "$(dirname "$doc")" && pwd -P)" in "$T/ws/node_modules/orchestration-studio/"*) ;; *) fail "$doc resolves outside the installed package";; esac
done
grep -q "## Modelling systems\|## Changing a system's behaviour" "$(echo "$IMPORTS" | head -1)" || fail "the modelling guide has no workflow section"
npx orchestration-studio docs | grep -o '/[^ ]*\.md' | while read -r doc; do [ -f "$doc" ] || fail "docs lists $doc, which does not exist"; done
pass "AGENTS.md imports $(echo $IMPORTS | tr '\n' ' ')— both exist in the installed package and are stamped $VERSION; every file 'docs' lists exists"

step "5. validate and test (scenarios + custom TypeScript test via orchestration-studio/testing)"
npx orchestration-studio validate > validate.log || { cat validate.log; fail "validate failed"; }
pass "validate: $(tail -1 validate.log)"
npx orchestration-studio test > test.log 2>&1 || { cat test.log; fail "test failed"; }
grep -q "Scenarios: 5 passed, 0 failed" test.log || { cat test.log; fail "scenario summary missing"; }
grep -q "Custom tests: 1 file(s)" test.log || fail "custom tests were not run"
grep -Eq "Test Files +1 passed" test.log || { cat test.log; fail "vitest did not pass"; }
pass "test: 5 scenarios and 1 custom test file passed"
npx orchestration-studio test --scenarios-only > test-so.log
! grep -q "Custom tests" test-so.log || fail "--scenarios-only ran custom tests"
pass "--scenarios-only skips custom tests"
rm validate.log test.log test-so.log

step "6. multi-system: a second system (data only) and a packaged example template"
mkdir -p systems/second
cat > systems/second/system.json <<'JSON'
{ "id": "second", "name": "Second", "components": [{ "id": "svc", "label": "Service" }],
  "operations": [{ "id": "lookup", "component": "svc", "label": "Lookup", "response": { "fields": { "value": { "type": "integer" } } }, "default": { "value": 1 } }],
  "input": { "n": { "type": "integer", "label": "N", "default": 1 } }, "initialState": { "status": "new" },
  "nodes": [
    { "id": "start", "type": "trigger", "label": "Start", "next": "check" },
    { "id": "check", "type": "decision", "label": "N positive?", "condition": { "left": { "ref": "input.n" }, "op": "gt", "right": { "value": 0 } }, "onTrue": "yes", "onFalse": "no" },
    { "id": "yes", "type": "outcome", "label": "Yes", "result": "yes" },
    { "id": "no", "type": "outcome", "label": "No", "result": "no" } ] }
JSON
echo '{ "scenarios": [ { "name": "positive", "input": { "n": 2 }, "expect": { "outcome": { "result": "yes" } } } ] }' > systems/second/scenarios.json
npx orchestration-studio init . --template transaction-processing --with-tests > init2.log
grep -q "already an Orchestration Studio workspace" init2.log || fail "init on an existing workspace did not say so"
[ -f systems/transaction-processing/transaction-processing.test.ts ] || fail "the example template was not added"
npx orchestration-studio validate > /dev/null || fail "multi-system validate failed"
npx orchestration-studio test --system transaction-processing > tp.log 2>&1 || { cat tp.log; fail "the transaction-processing template's tests failed"; }
npx orchestration-studio simulate positive --system second | grep -q "Expectation: met" || fail "simulate --system second failed"
pass "3 systems valid; the example template's scenarios and custom test pass; simulate works"
rm init2.log tp.log

step "6b. customer-onboarding template without --with-tests: npm test needs no vitest"
cd "$T"
"$T/ws/node_modules/.bin/orchestration-studio" init co --template customer-onboarding --package-spec "file:../$TGZ" > co-init.log
cd co
[ -z "$(find systems -name '*.test.ts')" ] || fail "a custom test was copied without --with-tests"
! grep -q vitest package.json || fail "package.json declares vitest without --with-tests"
npm install --no-audit --no-fund --loglevel=error > ../co-install.log 2>&1 || { cat ../co-install.log; fail "npm install failed"; }
[ ! -e node_modules/vitest ] || fail "vitest was installed"
npm test > ../co-test.log 2>&1 || { cat ../co-test.log; fail "npm test failed without vitest"; }
grep -Eq "Scenarios: [0-9]+ passed, 0 failed" ../co-test.log || { cat ../co-test.log; fail "no scenario summary"; }
! grep -q "Custom tests" ../co-test.log || fail "custom tests were attempted"
pass "npm test: $(grep -Eo 'Scenarios: [0-9]+ passed, 0 failed' ../co-test.log), no vitest installed or needed"
cd "$T/ws"

step "7. re-running init changes nothing"
sum() { find . -path ./node_modules -prune -o -type f -print | LC_ALL=C sort | xargs cat | (shasum 2>/dev/null || sha256sum) | cut -c1-64; }
BEFORE="$(sum)"
npx orchestration-studio init > reinit.log
rm reinit.log
[ "$(sum)" = "$BEFORE" ] || fail "re-running init changed files"
pass "no file changed"

step "8. open: local server, live refresh, security"
mkdir -p "$T/outside/leak" && echo '{"leak":"SECRET-OUTSIDE"}' > "$T/outside/leak/system.json"
ln -s "$T/outside/leak" systems/linked
echo "SECRET=1" > .env
npx orchestration-studio open --no-browser --port 0 > "$T/open.log" 2>&1 &
SERVER_PID=$!
for _ in $(seq 1 100); do grep -q "Open:" "$T/open.log" 2>/dev/null && break; sleep 0.1; done
URL="$(grep -o 'http://127.0.0.1:[0-9]*/' "$T/open.log" | head -1)"
[ -n "$URL" ] || { cat "$T/open.log"; fail "open did not print a URL"; }
pass "serving at $URL"
cat > "$T/check-server.mjs" <<'JS'
import { request } from "node:http";
import { networkInterfaces } from "node:os";
import { rmSync, writeFileSync, mkdirSync, appendFileSync } from "node:fs";
const url = new URL(process.argv[2]);
const port = Number(url.port);
const get = (path, headers = {}, method = "GET") => new Promise((resolve, reject) => {
  const req = request({ host: "127.0.0.1", port, path, method, headers: { Host: `127.0.0.1:${port}`, ...headers } }, (res) => {
    let body = ""; res.setEncoding("utf8"); res.on("data", (c) => (body += c)); res.on("end", () => resolve({ status: res.statusCode, headers: res.headers, body }));
  });
  req.on("error", reject); req.end();
});
const check = (ok, message) => { if (!ok) { console.error("FAIL: " + message); process.exit(1); } console.log("  ✓ " + message); };

const index = await get("/");
check(index.status === 200 && index.body.includes("<div id=\"root\">"), "GET / serves the interface");
check(String(index.headers["content-security-policy"]).includes("connect-src 'self'"), "strict Content-Security-Policy");
const asset = index.body.match(/src="\.\/(assets\/[^"]+\.js)"/)[1];
check((await get("/" + asset)).status === 200, "the interface's script is served");

const files = JSON.parse((await get("/api/files")).body);
const systems = new Set(Object.keys(files.files).map((k) => k.split("/")[0]));
check(["demo", "second", "transaction-processing"].every((s) => systems.has(s)), "/api/files lists all three systems");
check(!JSON.stringify(files).includes("SECRET"), "no file outside the allowlist is exposed (.env, symlink target)");
check(/symbolic link/.test(files.unreadable["linked/system.json"] ?? ""), "the symlinked system is reported, not followed");
check(files.workspace.name === "ws" && files.workspace.frameworkVersion === process.argv[3], "workspace name and framework version are reported");

for (const path of ["/../package.json", "/%2e%2e/%2e%2e/package.json", "/systems/demo/system.json", "/.env", "/node_modules/orchestration-studio/package.json"]) {
  check((await get(path)).status === 404, `${path} is not served`);
}
check((await get("/api/files", { Host: "evil.test" })).status === 403, "foreign Host header rejected (DNS rebinding)");
check((await get("/api/files", { Origin: "http://evil.test" })).status === 403, "foreign Origin rejected");
check((await get("/api/files", {}, "POST")).status === 405, "read-only (POST rejected)");

const lan = Object.values(networkInterfaces()).flat().find((i) => i && i.family === "IPv4" && !i.internal);
if (lan) {
  const reachable = await new Promise((resolve) => {
    const req = request({ host: lan.address, port, path: "/", timeout: 1500 }, () => resolve(true));
    req.on("error", () => resolve(false)); req.on("timeout", () => { req.destroy(); resolve(false); }); req.end();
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
      const block = buffer.slice(0, i); buffer = buffer.slice(i + 2);
      const data = block.split("\n").find((l) => l.startsWith("data: "));
      if (!data) continue;
      const m = JSON.parse(data.slice(6)); messages.push(m);
      for (const w of [...waiters]) if (w.p(m)) { waiters.splice(waiters.indexOf(w), 1); w.r(m); }
    }
  });
});
sse.end();
const waitFor = (p) => new Promise((resolve, reject) => {
  const found = messages.find(p); if (found) return resolve(found);
  const t = setTimeout(() => reject(new Error("timeout")), 8000);
  waiters.push({ p, r: (m) => { clearTimeout(t); resolve(m); } });
});
const first = await waitFor(() => true);
check(first.seq >= 1, "the event stream starts with the current snapshot");
mkdirSync("systems/third", { recursive: true });
writeFileSync("systems/third/system.json", "{}");
const added = await waitFor((m) => m.seq > first.seq && "third/system.json" in m.files);
check(true, "addition of a system is pushed live");
appendFileSync("systems/demo/scenarios.json", "\n");
const modified = await waitFor((m) => m.seq > added.seq && m.files["demo/scenarios.json"]?.endsWith("\n\n"));
check(true, "modification is pushed live");
rmSync("systems/second", { recursive: true });
const removed = await waitFor((m) => m.seq > modified.seq && !("second/system.json" in m.files));
check(removed.seq > modified.seq && modified.seq > added.seq, "removal is pushed live, in order");
sse.destroy();
process.exit(0);
JS
node "$T/check-server.mjs" "$URL" "$VERSION" || fail "server checks failed"
kill "$SERVER_PID"; wait "$SERVER_PID" 2>/dev/null || true; SERVER_PID=""
rm systems/linked .env
rm -rf systems/third
pass "server stopped"

step "9. broken JSON is reported with its file"
cp systems/demo/system.json "$T/demo-system.json.bak"
echo '{ "id": ' > systems/demo/system.json
if npx orchestration-studio validate > broken.log; then fail "validate passed on broken JSON"; fi
grep -q "system.json" broken.log && grep -q "Invalid JSON" broken.log || { cat broken.log; fail "the problem was not reported clearly"; }
cp "$T/demo-system.json.bak" systems/demo/system.json
rm broken.log
pass "validate exits 1 and names system.json"

step "10. version delegation from another copy of the CLI"
mkdir -p "$T/global"
(cd "$T/global" && npm init -y > /dev/null && npm install --no-audit --no-fund --loglevel=error "../$TGZ" > /dev/null)
# Make the "global" copy look like a different version, so the hand-over is visible.
node -e "const f='$T/global/node_modules/orchestration-studio/package.json';const p=require(f);p.version='0.0.0-global';require('fs').writeFileSync(f,JSON.stringify(p))"
"$T/global/node_modules/.bin/orchestration-studio" validate > deleg.log 2>&1 || { cat deleg.log; fail "delegated validate failed"; }
grep -q "Using this workspace's orchestration-studio $VERSION (this CLI is 0.0.0-global)" deleg.log || { cat deleg.log; fail "no hand-over to the workspace's version"; }
[ "$(grep -c "Using this workspace's" deleg.log)" = "1" ] || fail "delegated more than once"
ORCHESTRATION_STUDIO_DELEGATED=1 "$T/global/node_modules/.bin/orchestration-studio" validate > deleg2.log 2>&1 || true
! grep -q "Using this workspace's" deleg2.log || fail "a delegated process delegated again"
rm deleg.log deleg2.log
pass "a different CLI copy hands over to the pinned local version exactly once"

printf '\n\033[32mAcceptance test passed\033[0m (%s, Node %s)\n' "$(uname -s)" "$(node --version)"
