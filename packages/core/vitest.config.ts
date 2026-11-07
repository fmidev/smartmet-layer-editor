import { defineConfig } from "vitest/config";

// Unit tests by default; `vitest run --mode checkout` (npm run test:checkout) runs only the
// whole-checkout suites in test/checkout, which need WMS_CONF.
export default defineConfig(({ mode }) =>
  mode === "checkout"
    ? { test: { include: ["test/checkout/**/*.test.ts"], reporters: ["verbose"], testTimeout: 600_000, hookTimeout: 600_000 } }
    : { test: { include: ["test/**/*.test.ts"], exclude: ["test/checkout/**", "**/node_modules/**"] } },
);
