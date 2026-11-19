import { defineConfig } from "vitest/config";
import { fileURLToPath } from "node:url";

export default defineConfig({
  resolve: {
    alias: { "@": fileURLToPath(new URL("./src", import.meta.url)) },
  },
  /**
   * `tsconfig.json` sets `jsx: "preserve"` because Next's own compiler wants
   * the JSX untouched. Vitest has no such compiler in front of it, so it is
   * told here to transform JSX itself — without this, importing any `.tsx`
   * from a test fails at parse time.
   *
   * The option is `oxc`, not `esbuild`: Vitest 4 runs on Vite 8, which
   * transforms with Oxc. `esbuild: { jsx: "automatic" }` is silently ignored
   * there and the parse error looks identical, which is worth knowing before
   * spending an afternoon on it.
   */
  oxc: { jsx: { runtime: "automatic" } },
  test: {
    environment: "node",
    include: ["tests/**/*.test.ts"],
    globalSetup: ["./tests/global-setup.ts"],
    setupFiles: ["./tests/setup.ts"],
    fileParallelism: false,
    testTimeout: 20_000,
    hookTimeout: 60_000,
  },
});
