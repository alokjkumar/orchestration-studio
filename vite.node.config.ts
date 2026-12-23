/**
 * Builds the package's Node entry points into dist/: the public engine API, the testing
 * helpers and the CLI. The interface is built separately (web/vite.config.ts → dist/web).
 * zod is the only runtime dependency and stays external; so do Node built-ins.
 */
import { fileURLToPath } from "node:url";
import { defineConfig } from "vite";

const path = (relative: string) => fileURLToPath(new URL(relative, import.meta.url));

export default defineConfig({
  build: {
    ssr: true,
    target: "node20",
    outDir: path("dist"),
    emptyOutDir: false,
    sourcemap: false,
    minify: false,
    copyPublicDir: false,
    rolldownOptions: {
      input: {
        "engine/index": path("engine/index.ts"),
        "testing/index": path("testing/index.ts"),
        "cli/main": path("cli/main.ts"),
      },
      external: [/^node:/, "zod", "vite"],
      output: {
        format: "es",
        entryFileNames: "[name].js",
        chunkFileNames: "chunks/[name]-[hash].js",
      },
    },
  },
  ssr: { noExternal: [] },
});
