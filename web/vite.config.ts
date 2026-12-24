import { fileURLToPath } from "node:url";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";
import { workspaceApi } from "../cli/workspace/vite-plugin";

const path = (relative: string) => fileURLToPath(new URL(relative, import.meta.url));

export default defineConfig({
  root: path("."),
  // Relative asset URLs, so the built interface can be served from any local origin.
  base: "./",
  plugins: [
    react(),
    // The framework repo's own systems/ is opened as a workspace through the same file
    // API that `orchestration-studio open` serves, with the same live refresh.
    workspaceApi(path("..")),
  ],
  server: {
    port: 5173,
    // The interface imports ../engine. Nothing else outside web/ is served; the
    // workspace's systems are only reachable through the workspace API.
    fs: { allow: [path("."), path("../engine"), path("../node_modules")] },
  },
  build: {
    target: "es2022",
    outDir: path("../dist/web"),
    emptyOutDir: true,
    sourcemap: false,
    // The bundle includes third-party packages (React, React Flow, dagre, Lucide, html-to-image…).
    // Their licences are written next to it, generated from the bundle's own module graph.
    license: { fileName: "THIRD-PARTY-LICENSES.md" },
  },
});
