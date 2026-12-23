/**
 * The browser side of the workspace file API, as pure functions (no DOM, no network),
 * so the ordering and connection rules can be unit-tested in Node.
 *
 * Rules:
 * - Snapshots are totally ordered by (epoch, seq). A snapshot from the same epoch whose
 *   seq is not newer than the one on screen is ignored, so stale data can never replace
 *   newer data. A different epoch means the server restarted; its snapshot is the latest.
 * - The connection is "live" only after a snapshot has been received on the CURRENT
 *   connection. After an error it is "disconnected" (the last files stay on screen,
 *   marked as possibly out of date) until the reconnected stream delivers its first
 *   snapshot. An open but unconfirmed connection is not live.
 */
export type ConnectionStatus = "connecting" | "live" | "disconnected";

export interface WorkspaceInfo {
  name: string;
  root: string;
  frameworkVersion: string;
}

export interface Position {
  epoch: string;
  seq: number;
}

export interface WorkspaceMessage extends Position {
  files: Record<string, string>;
  unreadable: Record<string, string>;
  workspace: WorkspaceInfo;
}

export interface WorkspaceState {
  files: Record<string, string>;
  unreadable: Record<string, string>;
  workspace: WorkspaceInfo | null;
  status: ConnectionStatus;
  /** The position of the snapshot on screen; null before the first one. */
  position: Position | null;
}

export function isNewer(current: Position | null, next: Position): boolean {
  if (!current) return true;
  if (next.epoch !== current.epoch) return true;
  return next.seq > current.seq;
}

/** Parse and shape-check one "snapshot" event's data. Returns null when malformed. */
export function parseMessage(data: string): WorkspaceMessage | null {
  let value: unknown;
  try {
    value = JSON.parse(data);
  } catch {
    return null;
  }
  if (!isRecord(value)) return null;
  const { epoch, seq, files, unreadable, workspace } = value;
  if (typeof epoch !== "string" || typeof seq !== "number" || !Number.isSafeInteger(seq)) return null;
  if (!isStringMap(files) || !isStringMap(unreadable)) return null;
  if (!isRecord(workspace) || typeof workspace.name !== "string" || typeof workspace.root !== "string" || typeof workspace.frameworkVersion !== "string") return null;
  return { epoch, seq, files, unreadable, workspace: { name: workspace.name, root: workspace.root, frameworkVersion: workspace.frameworkVersion } };
}

/** A snapshot arrived on the current connection. */
export function applySnapshot(state: WorkspaceState, message: WorkspaceMessage): WorkspaceState {
  if (!isNewer(state.position, message)) {
    // Not newer, but it does confirm the connection is up and the files are current.
    return state.status === "live" ? state : { ...state, status: "live" };
  }
  return {
    files: message.files,
    unreadable: message.unreadable,
    workspace: message.workspace,
    status: "live",
    position: { epoch: message.epoch, seq: message.seq },
  };
}

/** The stream failed or closed. Keep everything, mark it unconfirmed. */
export function applyDisconnect(state: WorkspaceState): WorkspaceState {
  if (state.position === null) return state.status === "connecting" ? state : { ...state, status: "connecting" };
  return state.status === "disconnected" ? state : { ...state, status: "disconnected" };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isStringMap(value: unknown): value is Record<string, string> {
  return isRecord(value) && Object.values(value).every((v) => typeof v === "string");
}
