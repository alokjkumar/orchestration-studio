/**
 * Which system the interface shows, as the workspace's systems are added, changed and removed.
 *
 * The system on screen is the user's choice, from the System picker or the URL hash. With no
 * choice yet, the first system (in directory order) is shown, and that becomes the selection,
 * so that systems added later never take its place, whatever their names. The selection only
 * changes by itself when the selected system disappears from disk; the interface then falls back
 * to the first remaining system and says so.
 */
import type { SystemEntry } from "./discovery";
import type { Notice } from "./reconcile";

export interface Selection {
  /** The selected system's directory; null only while there are no systems and no choice yet. */
  dir: string | null;
  /** Set when the selection changed because the selected system disappeared. */
  notice: Notice | null;
}

export function resolveSelection(selectedDir: string | null, entries: readonly SystemEntry[]): Selection {
  // No systems (yet, or at the moment): keep the choice, so it is honoured when they (re)appear.
  if (entries.length === 0) return { dir: selectedDir, notice: null };
  if (selectedDir === null) return { dir: entries[0]!.dir, notice: null };
  if (entries.some((e) => e.dir === selectedDir)) return { dir: selectedDir, notice: null };
  const fallback = entries[0]!;
  return {
    dir: fallback.dir,
    notice: { kind: "discarded", message: `System "${selectedDir}" is no longer in systems/; showing "${fallback.name}" instead.` },
  };
}
