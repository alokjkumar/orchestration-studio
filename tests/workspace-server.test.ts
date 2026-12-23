/**
 * The local server and workspace file API: localhost-only, read-only, no path from the
 * client ever reaches the filesystem, and live snapshots are delivered in order for
 * additions, modifications, removals and unreadable files.
 */
import { request, type IncomingMessage } from "node:http";
import { chmodSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { afterAll, afterEach, describe, expect, it } from "vitest";
import type { SnapshotMessage } from "../cli/workspace/api";
import { startServer, type RunningServer } from "../cli/workspace/server";
import { createWorkspaceSource, type WorkspaceSource } from "../cli/workspace/watch";
import { minimalSystem } from "./helpers";
import { cleanupTempDirs, makeWorkspace, minimalScenarios, SYSTEMS, systemPath, tempDir, writeFiles, writeSystemFile } from "./workspace-helpers";

const isWindows = process.platform === "win32";
const isRoot = typeof process.getuid === "function" && process.getuid() === 0;

let running: { server: RunningServer; source: WorkspaceSource }[] = [];
afterEach(async () => {
  for (const r of running) {
    r.source.close();
    await r.server.close();
  }
  running = [];
});
afterAll(cleanupTempDirs);

function fakeWebDir(): string {
  const dir = tempDir("os-web-");
  writeFiles(dir, { "index.html": "<!doctype html><title>app</title>", "assets/app.js": "console.log(1)" });
  return dir;
}

async function serve(root: string) {
  const source = createWorkspaceSource(root, systemPath(root), { debounceMs: 20, pollMs: 150 });
  await source.ready;
  const server = await startServer({ source, webDir: fakeWebDir(), port: 0, info: () => ({ name: "test", root, frameworkVersion: "9.9.9" }) });
  running.push({ server, source });
  return { server, source, port: server.port };
}

interface Reply {
  status: number;
  headers: IncomingMessage["headers"];
  body: string;
}

function get(port: number, path: string, headers: Record<string, string> = {}, method = "GET"): Promise<Reply> {
  return new Promise((resolve, reject) => {
    const req = request({ host: "127.0.0.1", port, path, method, headers: { Host: `127.0.0.1:${port}`, ...headers } }, (res) => {
      let body = "";
      res.setEncoding("utf8");
      res.on("data", (c) => (body += c));
      res.on("end", () => resolve({ status: res.statusCode ?? 0, headers: res.headers, body }));
    });
    req.on("error", reject);
    req.end();
  });
}

/** A minimal SSE client: collects "snapshot" messages. */
function subscribe(port: number) {
  const messages: SnapshotMessage[] = [];
  const waiters: { predicate: (m: SnapshotMessage) => boolean; resolve: (m: SnapshotMessage) => void }[] = [];
  let buffer = "";
  const req = request({ host: "127.0.0.1", port, path: "/api/events", headers: { Host: `127.0.0.1:${port}`, Accept: "text/event-stream" } }, (res) => {
    res.setEncoding("utf8");
    res.on("data", (chunk: string) => {
      buffer += chunk;
      let index;
      while ((index = buffer.indexOf("\n\n")) >= 0) {
        const block = buffer.slice(0, index);
        buffer = buffer.slice(index + 2);
        const data = block.split("\n").find((l) => l.startsWith("data: "));
        if (!block.includes("event: snapshot") || !data) continue;
        const message = JSON.parse(data.slice(6)) as SnapshotMessage;
        messages.push(message);
        for (const w of [...waiters]) {
          if (w.predicate(message)) {
            waiters.splice(waiters.indexOf(w), 1);
            w.resolve(message);
          }
        }
      }
    });
  });
  req.on("error", () => undefined);
  req.end();
  return {
    messages,
    waitFor(predicate: (m: SnapshotMessage) => boolean, timeoutMs = 4000): Promise<SnapshotMessage> {
      const found = messages.find(predicate);
      if (found) return Promise.resolve(found);
      return new Promise((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error(`timed out; got ${messages.length} message(s)`)), timeoutMs);
        waiters.push({
          predicate,
          resolve: (m) => {
            clearTimeout(timer);
            resolve(m);
          },
        });
      });
    },
    close: () => req.destroy(),
  };
}

describe("local server: exposure", () => {
  it("listens on 127.0.0.1 only", async () => {
    const { server } = await serve(makeWorkspace());
    const address = server.server.address();
    expect(typeof address === "object" && address?.address).toBe("127.0.0.1");
  });

  it("serves the built interface with a strict Content-Security-Policy", async () => {
    const { port } = await serve(makeWorkspace());
    const index = await get(port, "/");
    expect(index.status).toBe(200);
    expect(index.body).toContain("<title>app</title>");
    expect(index.headers["content-security-policy"]).toContain("connect-src 'self'");
    expect((await get(port, "/assets/app.js")).status).toBe(200);
  });

  it.each([
    "/../package.json",
    "/%2e%2e/package.json",
    "/assets/../../package.json",
    "/assets/%2e%2e/%2e%2e/etc/passwd",
    "//etc/passwd",
    `/${SYSTEMS}/alpha/system.json`,
    "/alpha/system.json",
    "/requirements.md",
    "/.env",
    "/api/files/../../.env",
  ])("never maps %s to a file", async (path) => {
    const root = makeWorkspace(["alpha"], { ".env": "SECRET=1", "requirements.md": "private" });
    const { port } = await serve(root);
    const reply = await get(port, path);
    expect(reply.status).toBe(404);
    expect(reply.body).not.toContain("SECRET");
    expect(reply.body).not.toContain("minimal");
  });

  it("rejects requests addressed to another host name (DNS rebinding)", async () => {
    const { port } = await serve(makeWorkspace());
    expect((await get(port, "/api/files", { Host: "evil.test" })).status).toBe(403);
    expect((await get(port, "/", { Host: `evil.test:${port}` })).status).toBe(403);
    expect((await get(port, "/api/files", { Host: `localhost:${port}` })).status).toBe(200);
  });

  it("rejects cross-origin and cross-site API requests", async () => {
    const { port } = await serve(makeWorkspace());
    expect((await get(port, "/api/files", { Origin: "http://evil.test" })).status).toBe(403);
    expect((await get(port, "/api/files", { "Sec-Fetch-Site": "cross-site" })).status).toBe(403);
    expect((await get(port, "/api/files", { Origin: `http://127.0.0.1:${port}`, "Sec-Fetch-Site": "same-origin" })).status).toBe(200);
  });

  it("is read-only", async () => {
    const { port } = await serve(makeWorkspace());
    for (const method of ["POST", "PUT", "DELETE", "PATCH"]) {
      expect((await get(port, "/api/files", {}, method)).status).toBe(405);
      expect((await get(port, "/", {}, method)).status).toBe(405);
    }
  });

  it("exposes only the allowlisted system files and the workspace identity", async () => {
    const root = makeWorkspace(["alpha"], { ".env": "SECRET=1" });
    writeFileSync(systemPath(root, "alpha", "requirements.md"), "PRIVATE NOTES");
    const { port } = await serve(root);
    const files = JSON.parse((await get(port, "/api/files")).body) as SnapshotMessage;
    expect(Object.keys(files.files).sort()).toEqual(["alpha/scenarios.json", "alpha/system.json"]);
    expect(JSON.stringify(files)).not.toMatch(/SECRET|PRIVATE NOTES/);
    expect(files.workspace).toEqual({ name: "test", root, frameworkVersion: "9.9.9" });
    expect(JSON.parse((await get(port, "/api/workspace")).body)).toEqual({ name: "test", root, frameworkVersion: "9.9.9" });
    expect((await get(port, "/api/unknown")).status).toBe(404);
  });
});

describe("workspace file API: live snapshots", () => {
  it("sends the current snapshot first, then one ordered snapshot per change", async () => {
    const root = makeWorkspace(["alpha"]);
    const { port } = await serve(root);
    const events = subscribe(port);
    try {
      const first = await events.waitFor(() => true);
      expect(Object.keys(first.files)).toContain("alpha/system.json");

      // Addition of a whole system.
      writeSystemFile(root, "beta", "system.json", JSON.stringify({ ...minimalSystem(), id: "beta" }));
      const added = await events.waitFor((m) => "beta/system.json" in m.files);
      expect(added.seq).toBeGreaterThan(first.seq);

      // Modification.
      writeFileSync(systemPath(root, "alpha", "scenarios.json"), minimalScenarios("no"));
      const modified = await events.waitFor((m) => m.files["alpha/scenarios.json"]?.includes('"no"') === true);
      expect(modified.seq).toBeGreaterThan(added.seq);

      // Removal of a file, then of a whole system.
      rmSync(systemPath(root, "alpha", "scenarios.json"));
      const fileRemoved = await events.waitFor((m) => m.seq > modified.seq && !("alpha/scenarios.json" in m.files));
      rmSync(systemPath(root, "beta"), { recursive: true });
      const removed = await events.waitFor((m) => m.seq > fileRemoved.seq && !("beta/system.json" in m.files));
      expect(removed.seq).toBeGreaterThan(fileRemoved.seq);

      // Strictly increasing within one epoch.
      const seqs = events.messages.map((m) => m.seq);
      expect([...seqs].sort((a, b) => a - b)).toEqual(seqs);
      expect(new Set(events.messages.map((m) => m.epoch)).size).toBe(1);
    } finally {
      events.close();
    }
  });

  it("publishes nothing when a rescan finds identical content", async () => {
    const root = makeWorkspace(["alpha"]);
    const { source } = await serve(root);
    const seq = source.current().seq;
    writeFileSync(systemPath(root, "alpha", "system.json"), JSON.stringify({ ...minimalSystem(), id: "alpha" })); // same bytes
    await source.refresh();
    expect(source.current().seq).toBe(seq);
  });

  it("notices systems/ being created after start", async () => {
    const root = tempDir();
    const { source } = await serve(root);
    expect(source.current().files).toEqual({});
    mkdirSync(systemPath(root));
    writeSystemFile(root, "late", "system.json", "{}");
    await expect.poll(() => Object.keys(source.current().files), { timeout: 4000 }).toContain("late/system.json");
  });

  it.skipIf(isWindows || isRoot)("reports a file that becomes unreadable instead of removing the system", async () => {
    const root = makeWorkspace(["alpha"]);
    const { port } = await serve(root);
    const events = subscribe(port);
    const file = systemPath(root, "alpha", "system.json");
    try {
      await events.waitFor(() => true);
      chmodSync(file, 0o000);
      const broken = await events.waitFor((m) => "alpha/system.json" in m.unreadable);
      expect(broken.files["alpha/system.json"]).toBeUndefined();
      expect(broken.unreadable["alpha/system.json"]).toMatch(/could not be read/);
      chmodSync(file, 0o644);
      const recovered = await events.waitFor((m) => "alpha/system.json" in m.files);
      expect(recovered.unreadable).toEqual({});
    } finally {
      chmodSync(file, 0o644);
      events.close();
    }
  });
});
