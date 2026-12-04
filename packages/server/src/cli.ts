#!/usr/bin/env node
// The `smartmet-layer-editor` command: serves the editor for one WMS/Dali checkout on 127.0.0.1.
import * as fs from "node:fs";
import * as path from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { createApp } from "./app.js";
import type { EventDto } from "./dto.js";
import { newToken } from "./security.js";
import { assetDir, checkNodeVersion } from "./assets.js";
import { ROOTS_NOT_VERIFIED, SmartmetManager, type SmartmetConfig } from "./smartmetd.js";
import { FI_KUNNAT, parseGis } from "./regions.js";
import { defaultServer, regionConfig, userConfigFile } from "./userconfig.js";

const USAGE =
  "Usage: smartmet-layer-editor --conf <dir> [--port <n>] [--no-watch] [--references <dir>] [--gis [user@]host[:port]/db] [--compare <url>] " +
  "[--smartmet <url> | --no-smartmet | --managed-smartmet [--smartmetd <path>] [--smartmet-engines <dir>]]";

function fail(code: number, message: string): never {
  console.error(message);
  process.exit(code);
}

function parse() {
  try {
    return parseArgs({
      options: {
        conf: { type: "string" },
        port: { type: "string" },
        watch: { type: "boolean", default: true },
        "no-watch": { type: "boolean", default: false },
        smartmet: { type: "string" },
        "no-smartmet": { type: "boolean", default: false },
        "managed-smartmet": { type: "boolean", default: false },
        smartmetd: { type: "string" },
        "smartmet-engines": { type: "string" },
        references: { type: "string" },
        gis: { type: "string" },
        compare: { type: "string" },
      },
      allowNegative: true,
      strict: true,
    }).values;
  } catch (err) {
    return fail(2, `${(err as Error).message}. ${USAGE}`);
  }
}

const tooOld = checkNodeVersion(process.versions.node);
if (tooOld) fail(1, tooOld);

const values = parse();
if (values.conf === undefined) fail(2, `--conf is required. ${USAGE}`);
// Without --port: 8765, or a free port when 8765 is taken (several users on one host).
// An explicit --port is used as given. Decimal digits only (Number() would take "1e3", "0x50" or " 80"); 0 picks a free port.
const DEFAULT_PORT = 8765;
const explicitPort = values.port !== undefined;
const port = !explicitPort ? DEFAULT_PORT : /^\d+$/.test(values.port!) ? Number(values.port) : NaN;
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

// The SmartMet Server for the preview. The command line decides: --smartmet <url> (the user's own server),
// --managed-smartmet (with or implied by --smartmetd / --smartmet-engines) or --no-smartmet. Without them:
// SLAYER_SMARTMET, else the user configuration file, else no preview.
/** An external server's URL, checked; `what` names its source in messages (the value is never echoed). */
function externalUrl(value: string, what: string): string {
  let url: URL | undefined;
  try {
    url = new URL(value);
  } catch {
    url = undefined;
  }
  // The value is never echoed: it may hold a password even when it does not parse.
  if ((url !== undefined && (url.username !== "" || url.password !== "")) || /\/\/[^/?#]*@/.test(value))
    fail(2, `Invalid ${what}: a user name or password in the URL is not supported (it would be shown and logged)`);
  if (url === undefined || !["http:", "https:"].includes(url.protocol) || url.search !== "" || url.hash !== "")
    fail(2, `Invalid ${what} URL; expected an http(s) base URL without a query, such as http://host:8080`);
  return url.href.replace(/\/+$/, "");
}

let smartmetCfg: SmartmetConfig;
const managedOnly = values.smartmetd !== undefined || values["smartmet-engines"] !== undefined;
const managedFlag = values["managed-smartmet"] === true;
// allowNegative parses --no-smartmet as smartmet = false (and --smartmet x --no-smartmet as false too).
const smartmetArgs = process.argv.filter((a) => /^--(no-)?smartmet(=|$)/.test(a)).length;
const smartmetUrl = typeof values.smartmet === "string" ? values.smartmet : undefined;
const offFlag = values["no-smartmet"] || (values.smartmet as unknown) === false;
let engines: string | undefined;
if (values["smartmet-engines"] !== undefined && !offFlag && smartmetUrl === undefined) {
  try {
    engines = fs.realpathSync.native(values["smartmet-engines"]);
    if (!fs.statSync(engines).isDirectory()) throw new Error();
  } catch {
    fail(2, `--smartmet-engines ${values["smartmet-engines"]} is not a directory`);
  }
}
const managed = (): SmartmetConfig => ({
  mode: "managed",
  conf,
  ...(values.smartmetd !== undefined ? { binary: values.smartmetd } : {}),
  ...(engines !== undefined ? { engines } : {}),
});
if (offFlag) {
  if (smartmetArgs > 1 || managedOnly || managedFlag) fail(2, `--no-smartmet excludes the other --smartmet options. ${USAGE}`);
  smartmetCfg = { mode: "off", reason: "--no-smartmet" };
} else if (smartmetUrl !== undefined) {
  if (smartmetArgs > 1) fail(2, `--smartmet given more than once. ${USAGE}`);
  if (managedOnly || managedFlag)
    fail(2, `--managed-smartmet, --smartmetd and --smartmet-engines apply to the managed server, not --smartmet <url>. ${USAGE}`);
  smartmetCfg = { mode: "external", url: externalUrl(smartmetUrl, "--smartmet"), conf };
} else if (managedFlag || managedOnly) {
  smartmetCfg = managed();
} else {
  let def: ReturnType<typeof defaultServer>;
  try {
    def = defaultServer();
  } catch (err) {
    fail(2, (err as Error).message);
  }
  if (def === undefined) {
    smartmetCfg = {
      mode: "off",
      reason: `no SmartMet Server given: use --smartmet <url> for your server (or set it in SLAYER_SMARTMET or ${userConfigFile()}), or --managed-smartmet`,
    };
  } else if (def.value === "off") {
    smartmetCfg = { mode: "off", reason: `off in ${def.source}` };
  } else if (def.value === "managed") {
    smartmetCfg = managed();
  } else {
    smartmetCfg = { mode: "external", url: externalUrl(def.value, def.source), conf };
  }
}
const smartmet = new SmartmetManager(smartmetCfg);
// Never leave the child behind: SIGINT/SIGTERM/SIGHUP stop it through app.close; any other exit kills it.
process.on("exit", () => smartmet.killSync());

const watch = values.watch && !values["no-watch"];
// The region picker's GIS database (--gis, else the configuration file) and its sources (regions.ts).
let regions: ReturnType<typeof regionConfig>;
try {
  regions = regionConfig();
} catch (err) {
  fail(2, (err as Error).message);
}
const gis = values.gis ?? regions.gis;
if (gis !== undefined) {
  const parsed = parseGis(gis);
  if ("problem" in parsed) fail(2, parsed.problem);
}
// The published pages of press products, laid over the rendered page (references.ts).
let references: string | undefined;
if (values.references !== undefined) {
  try {
    references = fs.realpathSync.native(values.references);
    if (!fs.statSync(references).isDirectory()) throw new Error();
  } catch {
    fail(2, `--references ${values.references} is not a directory`);
  }
}
// --compare <url>: a second SmartMet Server (e.g. production) the preview renders the same view on, side by side.
const compare = values.compare === undefined ? undefined : externalUrl(values.compare, "--compare");
const token = newToken();
let listening = port;
const uiDir = assetDir(path.dirname(fileURLToPath(import.meta.url)), "ui", "../../ui/dist");
const hasUi = fs.existsSync(path.join(uiDir, "index.html"));

const { app, state } = await createApp({ conf, token, port: () => listening, watch, smartmet, ...(references ? { references } : {}), ...(gis !== undefined ? { gis } : {}), ...(compare !== undefined ? { preview: { compare } } : {}), regionSources: [FI_KUNNAT, ...regions.sources], ...(hasUi ? { uiDir } : {}) });

const startedAt = Date.now();

let shuttingDown = false;
const shutdown = () => {
  // A second signal does not wait for the SmartMet Server's graceful stop (the exit handler kills it).
  if (shuttingDown) process.exit(1);
  shuttingDown = true;
  app.close().then(
    () => process.exit(0),
    () => process.exit(1),
  );
};
process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);
process.on("SIGHUP", shutdown);

const inUse = (err: unknown) => (err as NodeJS.ErrnoException).code === "EADDRINUSE";
try {
  try {
    await app.listen({ host: "127.0.0.1", port });
  } catch (err) {
    if (explicitPort || !inUse(err)) throw err;
    console.log(`Port ${port} is in use; using a free port`);
    await app.listen({ host: "127.0.0.1", port: 0 });
  }
} catch (err) {
  await app.close().catch(() => undefined);
  if (inUse(err)) fail(1, `Port ${port} is in use; try --port <other>`);
  fail(1, `Cannot listen: ${(err as Error).message}`);
}
const addr = app.server.address();
if (addr !== null && typeof addr === "object") listening = addr.port;

console.log(`Slayer: http://127.0.0.1:${listening}/?token=${token}`);
reportSmartmet();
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

/** Prints the SmartMet Server line, then its state changes, and starts it. */
function reportSmartmet(): void {
  if (compare !== undefined) console.log(`Compare with: ${new URL(compare).host}`);
  const s = smartmet.status();
  if (s.mode === "off") return console.log(`SmartMet Server: off${s.reason !== undefined && s.reason !== "--no-smartmet" ? ` (${s.reason})` : ""}`);
  if (s.mode === "external") {
    console.log(`SmartMet Server: external ${s.url}${s.reason === ROOTS_NOT_VERIFIED ? " (roots not verified)" : ""}`);
    let last: string | undefined;
    let lastCheck: string | undefined;
    smartmet.onChange((now) => {
      if (now.state === "unreachable" && last !== "unreachable") console.log(`SmartMet Server at ${now.url} is unreachable`);
      else if (now.state === "ready" && last === "unreachable") console.log(`SmartMet Server at ${now.url} is reachable again`);
      last = now.state;
      if (now.rootCheck !== undefined && now.rootCheck !== lastCheck) {
        if (now.rootCheck === "checking") console.log("SmartMet Server: checking that it reads this checkout");
        else if (now.rootCheck === "verified") console.log("SmartMet Server reads this checkout");
        else console.log(`Warning: ${now.reason ?? "cannot check which files the SmartMet Server reads"}`);
      }
      lastCheck = now.rootCheck;
    });
    return void smartmet.start();
  }
  let began = Date.now();
  smartmet.onChange((now) => {
    if (now.mode === "off") {
      if (now.reason !== "stopped") console.log(`SmartMet Server: off (${now.reason ?? "unknown reason"}); running without a preview`);
    } else if (now.state === "starting") {
      began = Date.now();
      const roots = (now.roots ?? []).map((r) => path.join(conf, r)).join(", ");
      console.log(`SmartMet Server: managed on ${now.url} (roots ${roots})`);
      if (now.note !== undefined) console.log(`Warning: ${now.note}`);
    } else if (now.state === "ready") {
      console.log(`SmartMet Server ready in ${((Date.now() - began) / 1000).toFixed(1)} s`);
    } else if (now.state === "exited") {
      const how = [now.exitCode !== undefined && now.exitCode !== null ? ` with code ${now.exitCode}` : "", now.reason !== undefined ? ` (${now.reason})` : ""].join("");
      console.log(`SmartMet Server exited${how}; running without a preview. Last lines:`);
      for (const line of (now.log ?? []).slice(-10)) console.log(`  ${line}`);
    }
  });
  void smartmet.start();
}
