/**
 * Holds the latest workspace state received from the workspace file API: the raw system
 * files, files that exist but could not be read, the workspace's identity and the state
 * of the connection. It lives in its own module so that it survives hot updates of the
 * interface code.
 */
import type { ConnectionStatus, WorkspaceInfo, WorkspaceState } from "./workspaceSource";

export type RawFiles = Record<string, string>;

let state: WorkspaceState = { files: {}, unreadable: {}, workspace: null, status: "connecting", position: null };
const listeners = new Set<() => void>();

export const workspaceStore = {
  get: (): WorkspaceState => state,
  set(next: WorkspaceState): void {
    if (next === state) return;
    state = next;
    for (const listener of listeners) listener();
  },
  subscribe(listener: () => void): () => void {
    listeners.add(listener);
    return () => listeners.delete(listener);
  },
};

export type { ConnectionStatus, WorkspaceInfo };
