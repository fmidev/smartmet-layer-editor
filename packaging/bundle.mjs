// The server, core and their dependencies as one ESM file for the RPM (no node_modules at run time).
// Input is the tsc output (npm run build first). Run through the API: the rolldown command
// crashed (SIGSEGV) in the cibase containers while the API works.
import { rolldown } from "rolldown";

const bundle = await rolldown({
  input: "packages/server/dist/cli.js",
  platform: "node",
  // the ESM builds: jsonc-parser's "main" is a UMD build whose requires a bundle cannot follow
  resolve: { mainFields: ["module", "main"] },
});
await bundle.write({ file: "build/rpm/smartmet-layer-editor.mjs", format: "esm", codeSplitting: false });
await bundle.close();
