/**
 * The local server behind `orchestration-studio open`.
 *
 * - Listens on 127.0.0.1 only. There is no option to listen elsewhere.
 * - Serves the prebuilt interface from an in-memory index built at startup from the
 *   package's own dist/web. A request path is looked up in that index and never joined
 *   onto a filesystem path, so it cannot reach any other file.
 * - Serves the workspace's system files only through the read-only API in api.ts.
 * - Makes no outbound requests and sends no telemetry.
 */
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { readdirSync, readFileSync } from "node:fs";
import { extname, join, relative, sep } from "node:path";
import { createApiHandler, rejectRequest, type WorkspaceInfo } from "./api";
import type { WorkspaceSource } from "./watch";

const CONTENT_TYPES: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".ico": "image/x-icon",
  ".json": "application/json; charset=utf-8",
  ".woff2": "font/woff2",
};

/** Same-origin only; inline styles are needed by the diagram library. */
export const CONTENT_SECURITY_POLICY =
  "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'self'; font-src 'self'; object-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'";

interface Asset {
  type: string;
  body: Buffer;
}

/** Load every file of the built interface into memory, keyed by URL path ("/assets/x.js"). */
export function loadStaticAssets(webDir: string): Map<string, Asset> {
  const assets = new Map<string, Asset>();
  const walk = (dir: string) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const path = join(dir, entry.name);
      if (entry.isDirectory()) walk(path);
      else if (entry.isFile()) {
        const urlPath = "/" + relative(webDir, path).split(sep).join("/");
        assets.set(urlPath, { type: CONTENT_TYPES[extname(path)] ?? "application/octet-stream", body: readFileSync(path) });
      }
    }
  };
  walk(webDir);
  const index = assets.get("/index.html");
  if (!index) throw new Error(`The interface has not been built: ${join(webDir, "index.html")} is missing.`);
  assets.set("/", index);
  return assets;
}

export interface StartOptions {
  source: WorkspaceSource;
  info: () => WorkspaceInfo;
  webDir: string;
  /** Preferred port; 0 picks a free one. Busy ports fall forward up to 20 times. */
  port: number;
}

export interface RunningServer {
  server: Server;
  url: string;
  port: number;
  close(): Promise<void>;
}

export const HOST = "127.0.0.1";

export async function startServer(options: StartOptions): Promise<RunningServer> {
  const assets = loadStaticAssets(options.webDir);
  const api = createApiHandler(options.source, options.info);

  const server = createServer((req: IncomingMessage, res: ServerResponse) => {
    if (api(req, res)) return;
    const rejected = rejectRequest(req);
    if (rejected !== null) {
      res.writeHead(rejected, { "Content-Type": "text/plain; charset=utf-8" }).end(rejected === 405 ? "Method not allowed" : "Forbidden");
      return;
    }
    const path = (req.url ?? "/").split("?")[0]!;
    const asset = assets.get(path);
    if (!asset) {
      res.writeHead(404, { "Content-Type": "text/plain; charset=utf-8", "X-Content-Type-Options": "nosniff" }).end("Not found");
      return;
    }
    res.writeHead(200, {
      "Content-Type": asset.type,
      "Content-Length": asset.body.length,
      "Content-Security-Policy": CONTENT_SECURITY_POLICY,
      "X-Content-Type-Options": "nosniff",
      "Referrer-Policy": "no-referrer",
      "Cross-Origin-Opener-Policy": "same-origin",
      "Cross-Origin-Resource-Policy": "same-origin",
      "Cache-Control": path === "/" || path === "/index.html" ? "no-store" : "public, max-age=31536000, immutable",
    });
    res.end(req.method === "HEAD" ? undefined : asset.body);
  });

  const port = await listen(server, options.port);
  return {
    server,
    port,
    url: `http://${HOST}:${port}/`,
    close: () =>
      new Promise((resolve) => {
        server.closeAllConnections();
        server.close(() => resolve());
      }),
  };
}

async function listen(server: Server, preferred: number): Promise<number> {
  for (let attempt = 0; attempt < 20; attempt++) {
    const port = preferred === 0 ? 0 : preferred + attempt;
    try {
      await new Promise<void>((resolve, reject) => {
        const onError = (err: Error) => {
          server.off("listening", onListening);
          reject(err);
        };
        const onListening = () => {
          server.off("error", onError);
          resolve();
        };
        server.once("error", onError);
        server.once("listening", onListening);
        server.listen(port, HOST);
      });
      const address = server.address();
      if (address && typeof address === "object") return address.port;
    } catch (err) {
      if ((err as { code?: string }).code !== "EADDRINUSE" || preferred === 0) throw err;
    }
  }
  throw new Error(`No free port found from ${preferred} to ${preferred + 19}.`);
}
