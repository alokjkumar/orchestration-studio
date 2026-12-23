/**
 * A live, ordered view of a workspace's system files.
 *
 * Every distinct state of `systems/` gets a strictly increasing `seq` within an `epoch`
 * (a random id chosen when the source starts). Consumers use the pair to reject an
 * older snapshot that arrives after a newer one, and to notice a restarted server.
 *
 * Change detection: `fs.watch` (recursive) for responsiveness, plus a periodic rescan
 * as a safety net (platforms or filesystems where watching is unreliable, systems/
 * being created or replaced). A rescan that finds identical content publishes nothing.
 */
import { randomUUID, createHash } from "node:crypto";
import { watch, type FSWatcher } from "node:fs";
import { scanSystems, type ScanResult } from "./scan";

export interface Snapshot extends ScanResult {
  epoch: string;
  seq: number;
}

export interface WorkspaceSource {
  /** Resolves once the first scan has completed. */
  ready: Promise<void>;
  current(): Snapshot;
  subscribe(listener: (snapshot: Snapshot) => void): () => void;
  /** Rescan now (e.g. in tests); resolves when the rescan has been published or found unchanged. */
  refresh(): Promise<void>;
  close(): void;
}

export interface SourceOptions {
  /** Debounce for filesystem events, in ms. */
  debounceMs?: number;
  /** Safety-net rescan interval in ms; 0 disables it. */
  pollMs?: number;
}

export function createWorkspaceSource(root: string, systemsDir: string, options: SourceOptions = {}): WorkspaceSource {
  const debounceMs = options.debounceMs ?? 75;
  const pollMs = options.pollMs ?? 2000;
  const epoch = randomUUID();
  let snapshot: Snapshot = { epoch, seq: 0, files: {}, unreadable: {} };
  let fingerprint = "";
  const listeners = new Set<(s: Snapshot) => void>();
  let closed = false;

  // Serialised rescans: at most one runs; requests during a scan coalesce into one more.
  let running: Promise<void> | null = null;
  let again = false;
  const rescan = (): Promise<void> => {
    if (closed) return Promise.resolve();
    if (running) {
      again = true;
      return running;
    }
    running = (async () => {
      do {
        again = false;
        let scan: ScanResult;
        try {
          scan = await scanSystems(systemsDir);
        } catch (err) {
          // systems/ itself could not be listed: keep every known file, mark them unreadable.
          const reason = `systems/ could not be read: ${(err as Error).message}`;
          scan = { files: {}, unreadable: Object.fromEntries(Object.keys({ ...snapshot.files, ...snapshot.unreadable }).map((k) => [k, reason])) };
        }
        const next = hash(scan);
        if (next !== fingerprint && !closed) {
          fingerprint = next;
          snapshot = { epoch, seq: snapshot.seq + 1, ...scan };
          for (const listener of listeners) listener(snapshot);
        }
      } while (again && !closed);
    })().finally(() => {
      running = null;
    });
    return running;
  };

  let timer: NodeJS.Timeout | undefined;
  const schedule = () => {
    if (closed) return;
    clearTimeout(timer);
    timer = setTimeout(() => void rescan(), debounceMs);
  };

  // Watch systems/ recursively when it exists, and the root (non-recursively) so that a
  // created, removed or replaced systems/ is noticed and the recursive watch re-armed.
  const watchers: FSWatcher[] = [];
  let systemsWatcher: FSWatcher | null = null;
  const armSystemsWatcher = () => {
    if (systemsWatcher || closed) return;
    try {
      systemsWatcher = watch(systemsDir, { recursive: true }, schedule);
      systemsWatcher.on("error", () => {
        systemsWatcher?.close();
        systemsWatcher = null;
        schedule();
      });
    } catch {
      systemsWatcher = null; // not there yet, or recursive watching unsupported: polling covers it
    }
  };
  try {
    const rootWatcher = watch(root, () => {
      armSystemsWatcher();
      schedule();
    });
    rootWatcher.on("error", () => undefined);
    watchers.push(rootWatcher);
  } catch {
    // Polling covers it.
  }
  armSystemsWatcher();

  const poll = pollMs > 0 ? setInterval(() => {
    armSystemsWatcher();
    void rescan();
  }, pollMs) : undefined;
  poll?.unref();

  return {
    ready: rescan(),
    current: () => snapshot,
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    refresh: rescan,
    close() {
      closed = true;
      clearTimeout(timer);
      if (poll) clearInterval(poll);
      systemsWatcher?.close();
      for (const w of watchers) w.close();
      listeners.clear();
    },
  };
}

function hash(scan: ScanResult): string {
  const h = createHash("sha256");
  for (const [k, v] of Object.entries(scan.files).sort(([a], [b]) => a.localeCompare(b))) h.update(`F\0${k}\0${v}\0`);
  for (const [k, v] of Object.entries(scan.unreadable).sort(([a], [b]) => a.localeCompare(b))) h.update(`U\0${k}\0${v}\0`);
  return h.digest("hex");
}
