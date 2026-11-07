import { defineConfig } from "vitest/config";

// "source" resolves @tessera/core to its TypeScript source (see the package's exports). Tests
// run in Vite's server (ssr) environment, which takes its conditions from ssr.resolve; the rest
// are Vite's defaults, which setting conditions replaces.
export default defineConfig({
  resolve: { conditions: ["source", "module", "browser", "development|production"] },
  ssr: { resolve: { conditions: ["source", "module", "node", "development|production"] } },
  test: { include: ["test/**/*.test.ts"] },
});
