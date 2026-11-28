// Which SmartMet Server the preview uses when the command line does not say: the environment variable
// SLAYER_SMARTMET, else the user's configuration file, else none. Both hold the same value: a server's
// base URL (the usual case: the server the user already runs), "managed" (start a smartmetd on the
// checkout) or "off".
//
//   ~/.config/smartmet-layer-editor/config.json   ($XDG_CONFIG_HOME, or the file named by SLAYER_CONFIG)
//   { "smartmet": "http://127.0.0.1:8080" }
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import type { RegionSource } from "./regions.js";

export interface DefaultServer {
  /** a URL (not validated here), "managed" or "off" */
  value: string;
  /** where it came from, for messages (never the value: a URL may hold a password) */
  source: string;
}

export function userConfigFile(env: NodeJS.ProcessEnv = process.env): string {
  if (env.SLAYER_CONFIG !== undefined && env.SLAYER_CONFIG !== "") return env.SLAYER_CONFIG;
  const base = env.XDG_CONFIG_HOME !== undefined && env.XDG_CONFIG_HOME !== "" ? env.XDG_CONFIG_HOME : path.join(os.homedir(), ".config");
  return path.join(base, "smartmet-layer-editor", "config.json");
}

/** The configuration file as an object, or undefined when there is none; throws naming the problem. */
function readConfig(file: string): Record<string, unknown> | undefined {
  let text: string;
  try {
    text = fs.readFileSync(file, "utf8");
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw new Error(`${file} cannot be read (${(err as NodeJS.ErrnoException).code ?? "error"})`);
  }
  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch (err) {
    throw new Error(`${file} is not valid JSON (${(err as Error).message})`);
  }
  if (typeof json !== "object" || json === null || Array.isArray(json)) throw new Error(`${file}: expected an object`);
  for (const k of Object.keys(json)) if (!["smartmet", "gis", "regionSources"].includes(k)) throw new Error(`${file}: unknown setting "${k}"`);
  return json as Record<string, unknown>;
}

/** The default server; throws an Error naming the problem when the configuration file is wrong. */
export function defaultServer(env: NodeJS.ProcessEnv = process.env): DefaultServer | undefined {
  if (env.SLAYER_SMARTMET !== undefined && env.SLAYER_SMARTMET.trim() !== "") return { value: env.SLAYER_SMARTMET.trim(), source: "SLAYER_SMARTMET" };
  const file = userConfigFile(env);
  const json = readConfig(file);
  if (json === undefined) return undefined;
  const v = json.smartmet;
  if (v === undefined) return undefined;
  if (typeof v !== "string" || v.trim() === "") throw new Error(`${file}: "smartmet" must be a URL, "managed" or "off"`);
  return { value: v.trim(), source: file };
}

/**
 * The region picker's settings (regions.ts): "gis", the default GIS database ([user@]host[:port]/database, the
 * password in ~/.pgpass), and "regionSources", tables areas are picked from besides the built-in Finnish
 * municipalities. Throws naming the problem.
 */
export function regionConfig(env: NodeJS.ProcessEnv = process.env): { gis?: string; sources: RegionSource[] } {
  const file = userConfigFile(env);
  const json = readConfig(file);
  if (json === undefined) return { sources: [] };
  const out: { gis?: string; sources: RegionSource[] } = { sources: [] };
  if (json.gis !== undefined) {
    if (typeof json.gis !== "string" || json.gis.trim() === "") throw new Error(`${file}: "gis" must be [user@]host[:port]/database`);
    out.gis = json.gis.trim();
  }
  if (json.regionSources !== undefined) {
    if (!Array.isArray(json.regionSources)) throw new Error(`${file}: "regionSources" must be a list`);
    json.regionSources.forEach((s: unknown, i: number) => {
      const o = (typeof s === "object" && s !== null && !Array.isArray(s) ? s : {}) as Record<string, unknown>;
      for (const k of ["id", "title", "crs", "schema", "table", "key", "name", "group"])
        if (typeof o[k] !== "string" || o[k] === "") throw new Error(`${file}: regionSources[${i}]: "${k}" must be text`);
      for (const k of ["connection", "geom"]) if (o[k] !== undefined && typeof o[k] !== "string") throw new Error(`${file}: regionSources[${i}]: "${k}" must be text`);
      if (o.srid !== undefined && typeof o.srid !== "number") throw new Error(`${file}: regionSources[${i}]: "srid" must be a number`);
      out.sources.push(o as unknown as RegionSource);
    });
  }
  return out;
}
