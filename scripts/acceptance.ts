/**
 * Package acceptance test (npm run test:acceptance), on Linux, macOS and Windows:
 *   1. build and pack the package (npm pack runs the build through prepack);
 *   2. audit the tarball's contents (scripts/audit-package.ts);
 *   3. run scripts/acceptance-workspace.mjs against the tarball in a separate temporary
 *      workspace OUTSIDE this checkout (that script never refers to the checkout);
 *   4. with ACCEPTANCE_DOCKER=1, also run step 3 inside Linux containers (Node 22, 24 and 26 by
 *      default; ACCEPTANCE_IMAGES overrides) that contain only the tarball and the script.
 *
 * ACCEPTANCE_TARBALL=<path> skips step 1 and tests that tarball instead (e.g. the one a release
 * will publish). Needs network access to the npm registry for zod (and vitest), unless cached.
 */
import { spawnSync } from "node:child_process";
import { copyFileSync, mkdtempSync, readdirSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join, resolve } from "node:path";

const REPO = realpathSync(join(import.meta.dirname, ".."));
const isWindows = process.platform === "win32";
const OUT = realpathSync(mkdtempSync(join(tmpdir(), "os-pack-")));

function run(command: string, args: string[], cwd: string): number {
  const shell = isWindows && (command === "npm" || command === "npx");
  const quote = (a: string) => (/^[\w@%+=:,./\\-]+$/.test(a) ? a : `"${a.replace(/"/g, '""')}"`);
  const result = spawnSync(shell ? [command, ...args].map(quote).join(" ") : command, shell ? [] : args, { cwd, stdio: "inherit", shell });
  if (result.error) throw result.error;
  return result.status ?? 1;
}

function must(status: number, what: string): void {
  if (status !== 0) {
    console.error(`${what} failed (exit ${status}).`);
    process.exit(1);
  }
}

try {
  let tgz: string;
  if (process.env.ACCEPTANCE_TARBALL) {
    tgz = join(OUT, basename(process.env.ACCEPTANCE_TARBALL));
    copyFileSync(resolve(process.env.ACCEPTANCE_TARBALL), tgz);
    console.log(`Testing ${basename(tgz)} (ACCEPTANCE_TARBALL)`);
  } else {
    console.log("Packing…");
    must(run("npm", ["pack", "--silent", "--pack-destination", OUT], REPO), "npm pack");
    const packed = readdirSync(OUT).filter((f) => /^orchestration-studio-.*\.tgz$/.test(f));
    if (packed.length !== 1) throw new Error(`expected one tarball in ${OUT}, found ${packed.join(", ")}`);
    tgz = join(OUT, packed[0]!);
    console.log(`Packed ${basename(tgz)}`);
  }

  console.log("Auditing…");
  must(run(process.execPath, ["--import", "tsx", join(REPO, "scripts", "audit-package.ts"), tgz], REPO), "package audit");

  // The workspace test runs from a copy of the script, in a directory outside the checkout.
  copyFileSync(join(REPO, "scripts", "acceptance-workspace.mjs"), join(OUT, "acceptance-workspace.mjs"));
  must(run(process.execPath, [join(OUT, "acceptance-workspace.mjs"), tgz, REPO], OUT), "workspace acceptance test");

  if (process.env.ACCEPTANCE_DOCKER === "1") {
    const images = (process.env.ACCEPTANCE_IMAGES ?? "node:22-bookworm node:24-bookworm node:26-bookworm").split(/\s+/).filter(Boolean);
    for (const image of images) {
      console.log(`\n=== Linux container: ${image} (tarball and script only) ===`);
      const name = basename(tgz);
      must(
        run(
          "docker",
          ["run", "--rm", "-v", `${OUT}:/pkg:ro`, "-w", "/root", image, "bash", "-c", `cp /pkg/acceptance-workspace.mjs /pkg/${name} /root/ && node /root/acceptance-workspace.mjs /root/${name}`],
          OUT,
        ),
        `container ${image}`,
      );
    }
  }
} finally {
  rmSync(OUT, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
}
