import { fileURLToPath } from "node:url";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

const repoRoot = fileURLToPath(new URL("..", import.meta.url));

export default defineConfig({
  root: fileURLToPath(new URL(".", import.meta.url)),
  plugins: [
    react(),
    {
      // systems/ lies outside the Vite root, so it is not watched by default. Watching it
      // lets Vite re-evaluate the systems glob when definitions are added or removed.
      name: "watch-systems",
      configureServer(server) {
        server.watcher.add(fileURLToPath(new URL("../systems", import.meta.url)));
      },
    },
  ],
  server: {
    port: 5173,
    // The app reads ../engine and ../systems, which sit outside web/.
    fs: { allow: [repoRoot] },
  },
  build: { target: "es2022", outDir: "dist", emptyOutDir: true },
});
