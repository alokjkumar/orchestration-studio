/**
 * Third-party packages bundled into the built interface (dist/web), and their licence notices.
 *
 * The interface bundle contains code from npm packages, whose licences (MIT, ISC, BSD) require
 * their notices to travel with it. Vite writes dist/web/THIRD-PARTY-LICENSES.md from the
 * bundle's module graph (build.license in web/vite.config.ts). That graph cannot see packages
 * that a dependency has pre-bundled into its own files (for example @dagrejs/dagre inlines
 * @dagrejs/graphlib), so the complete list is also computed independently here:
 *
 *   every bare import in web/src (excluding tests), plus the engine's runtime dependency,
 *   and everything those packages depend on (package-lock.json `dependencies`, not peers).
 *
 * scripts/build-package.ts adds any package Vite missed; scripts/audit-package.ts requires the
 * notices to name exactly this set, at the locked versions, each with its licence text.
 */
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

export const NOTICES_FILE = "THIRD-PARTY-LICENSES.md";

interface LockEntry {
  version?: string;
  license?: string;
  dependencies?: Record<string, string>;
  dev?: boolean;
}

export interface BundledPackage {
  name: string;
  version: string;
  license: string;
}

/** Bare package names imported by non-test interface source files. */
export function interfaceImports(root: string): string[] {
  const names = new Set<string>();
  const walk = (dir: string) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const path = join(dir, entry.name);
      if (entry.isDirectory()) walk(path);
      else if (/\.(ts|tsx)$/.test(entry.name) && !/\.test\.tsx?$/.test(entry.name) && entry.name !== "test-fixtures.ts") {
        const text = readFileSync(path, "utf8");
        // Static import/export statements (single or multi-line, ending `} from "x"`) and side-effect imports.
        const specs = [
          ...text.matchAll(/^(?:import|export|\})[^\n]*?\bfrom\s+["']([^"']+)["']/gm),
          ...text.matchAll(/^import\s+["']([^"']+)["']/gm),
        ].map((m) => m[1]!);
        for (const spec of specs) {
          if (spec.startsWith(".") || spec.startsWith("/")) continue;
          if (spec.startsWith("node:")) continue;
          const parts = spec.split("/");
          names.add(spec.startsWith("@") ? `${parts[0]}/${parts[1]}` : parts[0]!);
        }
      }
    }
  };
  walk(join(root, "web", "src"));
  return [...names].sort();
}

/** The interface's bundled packages: its imports and their transitive runtime dependencies. */
export function bundledPackages(root: string): BundledPackage[] {
  const lock = JSON.parse(readFileSync(join(root, "package-lock.json"), "utf8")) as { packages: Record<string, LockEntry> };
  const pkg = JSON.parse(readFileSync(join(root, "package.json"), "utf8")) as { dependencies?: Record<string, string> };
  const roots = [...interfaceImports(root), ...Object.keys(pkg.dependencies ?? {})];
  const found = new Map<string, BundledPackage>();
  const visit = (name: string) => {
    if (found.has(name) || name.startsWith("@types/")) return;
    const entry = lock.packages[`node_modules/${name}`];
    if (!entry?.version) throw new Error(`${name} is imported by the interface but is not in package-lock.json`);
    found.set(name, { name, version: entry.version, license: entry.license ?? "UNKNOWN" });
    for (const dep of Object.keys(entry.dependencies ?? {})) visit(dep);
  };
  for (const name of roots) visit(name);
  return [...found.values()].sort((a, b) => a.name.localeCompare(b.name));
}

/**
 * Packages that ship no licence file of their own, mapped to the package whose licence file is
 * the one their source refers to. Each entry is reviewed by hand:
 *
 * - react-compiler-runtime: its files say "licensed under the MIT license found in the LICENSE
 *   file in the root directory of this source tree", which is the React repository's LICENSE,
 *   shipped as react/LICENSE.
 */
const LICENCE_FROM: Record<string, { package: string; note: string }> = {
  "react-compiler-runtime": {
    package: "react",
    note: "react-compiler-runtime ships no licence file; its source refers to the MIT licence of the React repository, reproduced here from the react package.",
  },
};

/** The licence text of an installed package (see LICENCE_FROM), or null when it has none. */
export function licenceText(root: string, name: string): string | null {
  const own = licenceFile(root, name);
  if (own) return own;
  const from = LICENCE_FROM[name];
  const text = from ? licenceFile(root, from.package) : null;
  return from && text ? `${from.note}\n\n${text}` : null;
}

function licenceFile(root: string, name: string): string | null {
  const dir = join(root, "node_modules", name);
  if (!existsSync(dir)) return null;
  const file = readdirSync(dir).find((f) => /^(licen[cs]e|copying)(\.(md|txt))?$/i.test(f));
  return file ? readFileSync(join(dir, file), "utf8").trim() : null;
}

/** Sections of a notices file: `## <name> - <version> (<licence>)` followed by the licence text. */
export function parseNotices(text: string): { name: string; version: string; license: string; body: string }[] {
  const sections: { name: string; version: string; license: string; body: string }[] = [];
  const parts = text.split(/^## /m).slice(1);
  for (const part of parts) {
    const newline = part.indexOf("\n");
    const heading = part.slice(0, newline === -1 ? undefined : newline).trim();
    const match = /^(.+) - (\S+) \((.+)\)$/.exec(heading);
    if (!match) continue;
    sections.push({ name: match[1]!, version: match[2]!, license: match[3]!, body: newline === -1 ? "" : part.slice(newline + 1).trim() });
  }
  return sections;
}

/** A notices section in the same format Vite writes. */
export function noticeSection(p: BundledPackage, text: string): string {
  return `## ${p.name} - ${p.version} (${p.license})\n\n${text}\n`;
}
