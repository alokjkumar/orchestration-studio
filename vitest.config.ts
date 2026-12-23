import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

const path = (relative: string) => fileURLToPath(new URL(relative, import.meta.url));

export default defineConfig({
  resolve: {
    // In the framework repo, the package's public entry points resolve to their source,
    // so system tests import exactly what an installed workspace imports.
    alias: [
      { find: /^orchestration-studio\/testing$/, replacement: path("./testing/index.ts") },
      { find: /^orchestration-studio$/, replacement: path("./engine/index.ts") },
    ],
  },
  test: {
    exclude: ["**/node_modules/**", "**/dist/**", "**/.git/**"],
  },
});
