import { defineConfig } from "vitest/config";

// Unit tests by default; `vitest run --mode checkout` (npm run test:checkout) runs only the
// whole-checkout suites in test/checkout, which need WMS_CONF. The "source" condition resolves
// @smartmet-layer-editor/* packages to their TypeScript source (see the package exports); tests run in Vite's
// server (ssr) environment, which takes its conditions from ssr.resolve. The other conditions are
// Vite's defaults, which setting conditions replaces.
export default defineConfig(({ mode }) => ({
  resolve: { conditions: ["source", "module", "browser", "development|production"] },
  ssr: { resolve: { conditions: ["source", "module", "node", "development|production"] } },
  test:
    mode === "checkout"
      ? { include: ["test/checkout/**/*.test.ts"], reporters: ["verbose"], testTimeout: 600_000, hookTimeout: 600_000 }
      : { include: ["test/**/*.test.ts"], exclude: ["test/checkout/**", "**/node_modules/**"] },
}));
