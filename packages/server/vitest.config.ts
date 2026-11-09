import { defineConfig } from "vitest/config";

// Unit tests by default; `vitest run --mode checkout` (npm run test:checkout) runs only the
// whole-checkout suite in test/checkout, which needs WMS_CONF. "source" resolves @smartmet-layer-editor/core to
// its TypeScript source (see the package's exports). Tests run in Vite's server (ssr) environment,
// which takes its conditions from ssr.resolve; the rest are Vite's defaults, which setting
// conditions replaces.
export default defineConfig(({ mode }) => ({
  resolve: { conditions: ["source", "module", "browser", "development|production"] },
  ssr: { resolve: { conditions: ["source", "module", "node", "development|production"] } },
  test:
    mode === "checkout"
      ? { include: ["test/checkout/**/*.test.ts"], reporters: ["verbose"], testTimeout: 600_000, hookTimeout: 600_000 }
      : { include: ["test/**/*.test.ts"], exclude: ["test/checkout/**", "**/node_modules/**"] },
}));
