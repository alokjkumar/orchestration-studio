/**
 * `orchestration-studio open [dir] [--port <n>] [--no-browser]`: serve the interface
 * for an existing workspace on 127.0.0.1. Never creates or changes any file.
 */
import { spawn } from "node:child_process";
import { join } from "node:path";
import { frameworkPackage, type Workspace } from "../workspace/resolve";
import { startServer } from "../workspace/server";
import { createWorkspaceSource } from "../workspace/watch";

export async function runOpen(workspace: Workspace, options: { port: number; browser: boolean }): Promise<number> {
  const framework = frameworkPackage();
  const webDir = join(framework.root, "dist", "web");
  const source = createWorkspaceSource(workspace.root, workspace.systemsDir);
  await source.ready;

  let server;
  try {
    server = await startServer({
      source,
      webDir,
      port: options.port,
      info: () => ({ name: workspace.name, root: workspace.root, frameworkVersion: framework.version }),
    });
  } catch (err) {
    source.close();
    console.error((err as Error).message);
    return 2;
  }

  const snapshot = source.current();
  const systems = new Set([...Object.keys(snapshot.files), ...Object.keys(snapshot.unreadable)].map((k) => k.split("/")[0])).size;
  console.log(`Orchestration Studio ${framework.version}`);
  console.log(`  Workspace: ${workspace.name}`);
  console.log(`  Location:  ${workspace.root}`);
  console.log(`  Systems:   ${systems}`);
  console.log(`  Open:      ${server.url}`);
  console.log("\nServing only systems/<name>/{system,scenarios,presentation}.json, read-only, to this computer.");
  console.log("Changes to those files appear live. Press Ctrl+C to stop.");

  if (options.browser) openBrowser(server.url);

  await new Promise<void>((resolve) => {
    const stop = () => resolve();
    process.once("SIGINT", stop);
    process.once("SIGTERM", stop);
  });
  source.close();
  await server.close();
  return 0;
}

/** Best effort; the URL is printed either way. The URL is generated here, never user input. */
function openBrowser(url: string): void {
  const [command, args] =
    process.platform === "darwin" ? ["open", [url]] : process.platform === "win32" ? ["cmd", ["/c", "start", "", url]] : ["xdg-open", [url]];
  try {
    const child = spawn(command, args, { stdio: "ignore", detached: true, windowsHide: true });
    child.on("error", () => undefined);
    child.unref();
  } catch {
    // Ignore: the user can open the printed URL.
  }
}
