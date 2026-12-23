/**
 * Serves the workspace file API from the Vite dev server, so the framework repo's
 * `npm run dev` reads systems/ exactly the way an installed `orchestration-studio open`
 * does: one code path, the same live-refresh and ordering guarantees.
 */
import type { Plugin } from "vite";
import { createApiHandler } from "./api";
import { frameworkPackage, resolveWorkspace } from "./resolve";
import { createWorkspaceSource } from "./watch";

export function workspaceApi(workspaceDir: string): Plugin {
  return {
    name: "orchestration-studio-workspace-api",
    configureServer(server) {
      const workspace = resolveWorkspace(workspaceDir);
      const source = createWorkspaceSource(workspace.root, workspace.systemsDir);
      const api = createApiHandler(source, () => ({ name: workspace.name, root: workspace.root, frameworkVersion: frameworkPackage().version }));
      server.middlewares.use((req, res, next) => {
        if (!api(req, res)) next();
      });
      server.httpServer?.on("close", () => source.close());
    },
  };
}
