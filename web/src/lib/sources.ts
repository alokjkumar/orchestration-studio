/**
 * The only Vite-specific code: loads every systems/<dir>/{system,scenarios,presentation}.json as
 * RAW TEXT (so a half-written or malformed file never breaks the module graph) and
 * republishes them whenever Vite hot-updates this module.
 *
 * Path is relative to this file: web/src/lib → repo root → systems/.
 * Vite re-evaluates the glob when matching files are added, changed or removed.
 */
import { rawFilesStore, type RawFiles } from "./store";

const modules = import.meta.glob("../../../systems/*/{system,scenarios,presentation}.json", {
  query: "?raw",
  import: "default",
  eager: true,
}) as Record<string, string>;

/** Normalise "../../../systems/<dir>/<file>" to "<dir>/<file>". */
function normalise(raw: Record<string, string>): RawFiles {
  const out: RawFiles = {};
  for (const [path, text] of Object.entries(raw)) {
    const match = /systems\/([^/]+)\/(system|scenarios|presentation)\.json$/.exec(path);
    if (match) out[`${match[1]}/${match[2]}.json`] = text;
  }
  return out;
}

rawFilesStore.set(normalise(modules));

if (import.meta.hot) {
  // Self-accept: on any change the module re-runs and the line above republishes.
  import.meta.hot.accept();
}
