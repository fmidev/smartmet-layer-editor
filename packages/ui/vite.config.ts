import react from "@vitejs/plugin-react";
import { defineConfig } from "vitest/config";

// "source" resolves @smartmet-layer-editor packages to their TypeScript source. Vite 8 needs both lists, with
// its defaults spelled out (setting conditions replaces them); tests run in the ssr environment.
export default defineConfig({
  plugins: [react()],
  resolve: { conditions: ["source", "module", "browser", "development|production"] },
  ssr: { resolve: { conditions: ["source", "module", "node", "development|production"] } },
  // changeOrigin: the server accepts only Host 127.0.0.1:<port> / localhost:<port>, not the dev server's.
  // SLAYER_PORT: the server's port when it is not the default 8765.
  server: { proxy: { "/api": { target: `http://127.0.0.1:${process.env.SLAYER_PORT ?? 8765}`, changeOrigin: true } } },
  test: { environment: "jsdom", setupFiles: ["test/setup.ts"], include: ["test/**/*.test.{ts,tsx}"] },
});
