/**
 * Holds the latest raw system files. Lives in its own module so that it survives
 * hot updates of sources.ts (which re-executes whenever a system file changes).
 */
export type RawFiles = Record<string, string>;

let files: RawFiles = {};
let revision = 0;
const listeners = new Set<() => void>();

export const rawFilesStore = {
  get: (): RawFiles => files,
  revision: (): number => revision,
  set(next: RawFiles): void {
    files = next;
    revision += 1;
    for (const listener of listeners) listener();
  },
  subscribe(listener: () => void): () => void {
    listeners.add(listener);
    return () => listeners.delete(listener);
  },
};
