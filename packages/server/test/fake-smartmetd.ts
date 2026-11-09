// A stand-in for smartmetd for the manager and CLI tests.
import * as fs from "node:fs";
import * as path from "node:path";

/** A stand-in for smartmetd: FAKE_MODE=ready serves the readiness URL; exit prints and exits 3; stubborn ignores SIGTERM. */
export const FAKE = `#!/usr/bin/env node
const fs = require("node:fs");
const http = require("node:http");
const arg = (n) => process.argv[process.argv.indexOf(n) + 1];
const reactor = fs.readFileSync(arg("--configfile"), "utf8");
const wmsConf = /wms: \\{ configfile = "([^"]+)"/.exec(reactor)[1];
const roots = [...fs.readFileSync(wmsConf, "utf8").matchAll(/^\\s*root\\s*=\\s*"([^"]+)"/gm)].map((m) => m[1]);
if (process.env.FAKE_ARGS) fs.writeFileSync(process.env.FAKE_ARGS, JSON.stringify({ argv: process.argv.slice(2), cwd: process.cwd(), preload: process.env.LD_PRELOAD ?? null }));
for (const r of roots) console.log("Using root " + r);
const mode = process.env.FAKE_MODE ?? "ready";
if (mode === "dberror") {
  console.log("\\x1b[31m* Engine [Avi] starting\\x1b[39m");
  console.log("Failed to open PostgreSQL connection to smartmet-test:5444/avi after 2 attempts: Connection error");
  console.log("EXCEPTION Operation failed");
  for (let i = 0; i < 50; i++) console.log("* Engine shutdown step " + i);
  process.exit(0);
}
if (mode === "longline") {
  process.stdout.write("x".repeat(20000));
  process.stdout.write("\\nError: after a long line in " + roots[0] + "/x " + require("node:path").dirname(roots[0]) + "-sibling " + require("node:path").dirname(roots[0]) + ".d in " + require("node:path").dirname(roots[0]) + ".\\n");
  process.exit(4);
}
if (mode === "manyerrors") {
  for (let i = 0; i < 25; i++) console.log("Error: warning " + i);
  console.log("could not translate host name \\"smartmet-test\\" to address");
  process.exit(1);
}
if (mode === "crashlater" || mode === "silentcrash") {
  console.log("Error: harmless startup warning");
  setTimeout(() => {
    if (mode === "crashlater") console.log("Error: late crash");
    process.exit(mode === "crashlater" ? 5 : 6);
  }, 400);
}
if (mode === "exit") {
  console.error("Error: cannot read " + roots[0] + "/customers");
  process.exit(3);
}
if (mode === "stubborn") process.on("SIGTERM", () => console.log("ignoring SIGTERM"));
if (mode === "slow") setInterval(() => {}, 1000);
else
  http.createServer((req, res) => {
    if (req.url.startsWith("/wms?service=WMS&request=GetCapabilities&version=1.3.0")) { res.writeHead(200, { "content-type": "text/xml" }); res.end("<WMS_Capabilities/>"); }
    else { res.writeHead(404); res.end(); }
  }).listen(Number(arg("--port")), "127.0.0.1", () => console.log("listening"));
`;

/** Writes the fake as `<dir>/smartmetd` (executable); returns its path. */
export function writeFakeSmartmetd(dir: string): string {
  const bin = path.join(dir, "smartmetd");
  fs.writeFileSync(bin, FAKE, { mode: 0o755 });
  return bin;
}
