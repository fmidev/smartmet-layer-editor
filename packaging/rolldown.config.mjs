// The server, core and their dependencies as one ESM file for the RPM (no node_modules at run time).
// Input is the tsc output (npm run build first).
export default {
  input: "packages/server/dist/cli.js",
  platform: "node",
  // the ESM builds: jsonc-parser's "main" is a UMD build whose requires a bundle cannot follow
  resolve: { mainFields: ["module", "main"] },
  output: {
    file: "build/rpm/smartmet-layer-editor.mjs",
    format: "esm",
    codeSplitting: false,
  },
};
