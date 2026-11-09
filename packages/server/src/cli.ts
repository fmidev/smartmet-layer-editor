#!/usr/bin/env node
// The `smartmet-layer-editor` command: serves the editor for one WMS/Dali checkout on 127.0.0.1.
import * as fs from "node:fs";
import * as path from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { createApp } from "./app.js";
import type { EventDto } from "./dto.js";
import { newToken } from "./security.js";

const USAGE = "Usage: smartmet-layer-editor --conf <dir> [--port <n>] [--no-watch] [--smartmet <url>]";

function fail(code: number, message: string): never {
  console.error(message);
  process.exit(code);
}

function parse() {
  try {
    return parseArgs({
      options: {
        conf: { type: "string" },
        port: { type: "string", default: "8765" },
        watch: { type: "boolean", default: true },
        "no-watch": { type: "boolean", default: false },
        smartmet: { type: "string" },
      },
      allowNegative: true,
      strict: true,
    }).values;
  } catch (err) {
    return fail(2, `${(err as Error).message}. ${USAGE}`);
  }
}

const values = parse();
if (values.conf === undefined) fail(2, `--conf is required. ${USAGE}`);
// Decimal digits only (Number() would take "1e3", "0x50" or " 80"); 0 picks a free port.
const port = /^\d+$/.test(values.port) ? Number(values.port) : NaN;
if (!(port >= 0 && port <= 65535)) fail(2, `Invalid --port ${values.port}; expected 0–65535`);

let conf: string;
try {
  conf = fs.realpathSync.native(values.conf);
  if (!fs.statSync(conf).isDirectory()) throw new Error();
} catch {
  fail(2, `--conf ${values.conf} is not a directory`);
}
if (!["wms", "dali", "csection"].some((r) => fs.existsSync(path.join(conf, r)))) {
  fail(2, `${values.conf} has none of wms/, dali/ or csection/`);
}

const watch = values.watch && !values["no-watch"];
const token = newToken();
let listening = port;
const uiDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../ui/dist");
const hasUi = fs.existsSync(path.join(uiDir, "index.html"));

const { app, state } = await createApp({ conf, token, port: () => listening, watch, ...(hasUi ? { uiDir } : {}) });

const startedAt = Date.now();

let shuttingDown = false;
const shutdown = () => {
  if (shuttingDown) return;
  shuttingDown = true;
  app.close().then(
    () => process.exit(0),
    () => process.exit(1),
  );
};
process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);

try {
  await app.listen({ host: "127.0.0.1", port });
} catch (err) {
  await app.close().catch(() => undefined);
  if ((err as NodeJS.ErrnoException).code === "EADDRINUSE") fail(1, `Port ${port} is in use; try --port <other>`);
  fail(1, `Cannot listen: ${(err as Error).message}`);
}
const addr = app.server.address();
if (addr !== null && typeof addr === "object") listening = addr.port;

console.log(`Slayer: http://127.0.0.1:${listening}/?token=${token}`);
if (values.smartmet !== undefined) console.log("Preview arrives in a later version; --smartmet is ignored for now");
if (!hasUi) console.log("UI not built; run npm run build");

let lastProgress = 0;
let ready = false;
const onIndex = (e: EventDto) => {
  if (e.type !== "index" || ready) return;
  if (e.state === "ready") {
    ready = true;
    console.log(`Index ready in ${((Date.now() - startedAt) / 1000).toFixed(1)} s`);
  } else if (e.total > 0 && Date.now() - lastProgress >= 1000) {
    lastProgress = Date.now();
    console.log(`Indexing ${e.done}/${e.total}`);
  }
};
// Subscribed after the URL line so it comes first; the build may already be done.
state.subscribe(onIndex);
const now = state.status();
if (now.state === "ready") onIndex({ type: "index", ...now });
