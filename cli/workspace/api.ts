/**
 * The workspace file API, shared by the standalone server (`orchestration-studio open`)
 * and the framework repo's Vite dev server (`npm run dev`), so both behave identically.
 *
 *   GET /api/workspace  → { name, root, frameworkVersion }
 *   GET /api/files      → the current snapshot (debugging and tests)
 *   GET /api/events     → Server-Sent Events: the current snapshot first, then one
 *                         "snapshot" event per change
 *
 * The client never names a file: there is no route that takes a path. The API is
 * read-only.
 */
import type { IncomingMessage, ServerResponse } from "node:http";
import type { Snapshot, WorkspaceSource } from "./watch";

export interface WorkspaceInfo {
  name: string;
  /** Absolute, resolved workspace root, shown to the local user in the interface. */
  root: string;
  frameworkVersion: string;
}

/** What the browser receives: a snapshot plus the workspace's identity. */
export interface SnapshotMessage extends Snapshot {
  workspace: WorkspaceInfo;
}

const HEARTBEAT_MS = 15_000;

/**
 * Reject anything that is not a same-origin GET/HEAD addressed to this local server.
 * Returns an HTTP status to send, or null when the request may proceed.
 *
 * The Host check defends against DNS rebinding (a remote page whose hostname resolves to
 * 127.0.0.1); the Origin and Sec-Fetch-Site checks stop other sites' pages from reading
 * the API through the user's browser.
 */
export function rejectRequest(req: IncomingMessage): number | null {
  if (req.method !== "GET" && req.method !== "HEAD") return 405;
  const port = req.socket.localPort;
  const host = req.headers.host;
  const allowedHosts = [`127.0.0.1:${port}`, `localhost:${port}`];
  if (!host || !allowedHosts.includes(host.toLowerCase())) return 403;
  const origin = req.headers.origin;
  if (origin !== undefined && origin !== `http://${host.toLowerCase()}`) return 403;
  const site = req.headers["sec-fetch-site"];
  if (site !== undefined && site !== "same-origin" && site !== "none") return 403;
  return null;
}

export function createApiHandler(source: WorkspaceSource, info: () => WorkspaceInfo) {
  const message = (snapshot: Snapshot): SnapshotMessage => ({ ...snapshot, workspace: info() });

  /** Handles /api/* requests. Returns false for any other path so the caller can serve it. */
  return function handle(req: IncomingMessage, res: ServerResponse): boolean {
    const path = (req.url ?? "/").split("?")[0]!;
    if (!path.startsWith("/api/")) return false;

    const rejected = rejectRequest(req);
    if (rejected !== null) {
      send(res, rejected, { error: rejected === 405 ? "Method not allowed" : "Forbidden" });
      return true;
    }

    switch (path) {
      case "/api/workspace":
        send(res, 200, info());
        return true;
      case "/api/files":
        send(res, 200, message(source.current()));
        return true;
      case "/api/events": {
        res.writeHead(200, {
          "Content-Type": "text/event-stream; charset=utf-8",
          "Cache-Control": "no-store",
          Connection: "keep-alive",
          "X-Content-Type-Options": "nosniff",
        });
        if (req.method === "HEAD") {
          res.end();
          return true;
        }
        const push = (snapshot: Snapshot) => res.write(`event: snapshot\ndata: ${JSON.stringify(message(snapshot))}\n\n`);
        // Subscribe before sending the current snapshot so no change can fall in between;
        // a duplicate is harmless (the client ignores a seq it has already seen).
        const unsubscribe = source.subscribe(push);
        void source.ready.then(() => {
          if (!res.writableEnded) push(source.current());
        });
        const heartbeat = setInterval(() => res.write(": keep-alive\n\n"), HEARTBEAT_MS);
        heartbeat.unref();
        req.on("close", () => {
          clearInterval(heartbeat);
          unsubscribe();
        });
        return true;
      }
      default:
        send(res, 404, { error: "Not found" });
        return true;
    }
  };
}

function send(res: ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
    "X-Content-Type-Options": "nosniff",
  });
  res.end(JSON.stringify(body));
}
