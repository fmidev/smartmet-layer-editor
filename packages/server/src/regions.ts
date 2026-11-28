// Regional maps (press regional maps design 2026-11-28): the areas a region is picked from, read from PostGIS with
// psql (run.ts; the password from ~/.pgpass, never given or kept here), and the area of a regional map fitted to
// its hand-placed towns or to the region's extent.

import type { FastifyInstance } from "fastify";
import { extentArea, fitArea, regionWhere } from "@smartmet-layer-editor/core";
import { runProcess } from "./run.js";

export interface GisConnection { user?: string; host: string; port?: number; database: string }

/** A table areas are picked from: key, name and group columns, its geometry and the map projection of its region. */
export interface RegionSource {
  id: string;
  title: string;
  /** another database than the default connection, as --gis */
  connection?: string;
  crs: string;
  schema: string;
  table: string;
  key: string;
  name: string;
  group: string;
  /** the geometry column (default the_geom) and its SRID when the table does not set one (default 4326) */
  geom?: string;
  srid?: number;
}

export const FI_KUNNAT: RegionSource = {
  id: "fi-kunnat", title: "Finnish municipalities", crs: "EPSG:3067",
  schema: "fminames", table: "kunnat", key: "kuntano", name: "kuntanimi", group: "maaknimi",
};

const IDENT = /^[A-Za-z_][A-Za-z0-9_]*$/;
const NO_DB = "No GIS database: start Slayer with --gis user@host:port/database";

/** `[user@]host[:port]/database`. */
export function parseGis(text: string): GisConnection | { problem: string } {
  const m = /^(?:([A-Za-z0-9_.-]+)@)?([A-Za-z0-9_.-]+)(?::(\d{1,5}))?\/([A-Za-z0-9_.-]+)$/.exec(text.trim());
  if (!m) return { problem: "--gis must be [user@]host[:port]/database" };
  return { ...(m[1] ? { user: m[1] } : {}), host: m[2]!, ...(m[3] ? { port: Number(m[3]) } : {}), database: m[4]! };
}

/** The rows of one query as tab-separated fields, or a one-line problem. */
async function query(conn: GisConnection, sql: string): Promise<string[][] | { problem: string }> {
  const args = ["-X", "-A", "-t", "-F", "\t", "-v", "ON_ERROR_STOP=1", "-h", conn.host, "-d", conn.database];
  if (conn.port !== undefined) args.push("-p", String(conn.port));
  if (conn.user !== undefined) args.push("-U", conn.user);
  args.push("-w", "-c", sql); // -w: never ask for a password (it comes from ~/.pgpass)
  const env: NodeJS.ProcessEnv = { PATH: process.env.PATH ?? "/usr/bin:/bin", PGCONNECT_TIMEOUT: "10" };
  for (const k of ["HOME", "PGPASSFILE", "FAKE_PSQL_LOG"]) if (process.env[k] !== undefined) env[k] = process.env[k];
  const r = await runProcess("psql", args, process.cwd(), { env, timeoutMs: 30_000, maxOutput: 32 * 1024 * 1024 });
  if (r.spawnError === "ENOENT") return { problem: "psql is not installed" };
  if (r.timedOut) return { problem: "The GIS database did not answer in 30 s" };
  if (r.code !== 0) return { problem: `The GIS database refused the query: ${r.stderr.trim().split("\n")[0] ?? ""}` };
  return r.stdout.toString("utf8").split("\n").filter((l) => l !== "").map((l) => l.split("\t"));
}

const checked = (s: RegionSource): string | undefined =>
  [s.schema, s.table, s.key, s.name, s.group, s.geom ?? "the_geom"].find((x) => !IDENT.test(x));
const keyOf = (text: string): number | string => (/^-?\d+(\.\d+)?$/.test(text) ? Number(text) : text);
const sridOf = (crs: string): number | undefined => { const m = /^EPSG:(\d+)$/i.exec(crs); return m ? Number(m[1]) : undefined; };

/** The areas of the source: key, name and group, by group and name. */
export async function listAreas(conn: GisConnection, s: RegionSource): Promise<{ areas: { key: number | string; name: string; group: string }[] } | { problem: string }> {
  const bad = checked(s);
  if (bad !== undefined) return { problem: `${bad} is not a column or table name` };
  const rows = await query(conn, `SELECT ${s.key}, ${s.name}, ${s.group} FROM ${s.schema}.${s.table} ORDER BY 3, 2`);
  if ("problem" in rows) return rows;
  return { areas: rows.map(([k, n, g]) => ({ key: keyOf(k ?? ""), name: n ?? "", group: g ?? "" })) };
}

export interface RegionAreaDto {
  projection: { crs: string; x1: number; y1: number; x2: number; y2: number };
  residual?: number;
  missing: (number | string)[];
  note?: string;
  /** a map without a size: one that holds the whole region (the towns keep their places) */
  size?: { width: number; height: number };
  /** with size: how far the block moves (its x, y) to the region's top-left corner; the towns' places move back */
  shift?: { dx: number; dy: number };
}

/**
 * The area of a regional map of width × height: fitted to the hand-placed towns (each with its coordinates and
 * its place on the page), else the extent of the chosen areas; and the chosen keys not in the table.
 */
export async function regionArea(conn: GisConnection, s: RegionSource, keys: (number | string)[], width: number, height: number,
  towns: { longitude: number; latitude: number; x: number; y: number }[]): Promise<RegionAreaDto | { problem: string }> {
  const bad = checked(s);
  if (bad !== undefined) return { problem: `${bad} is not a column or table name` };
  const where = regionWhere(s.key, keys);
  if (typeof where !== "string") return where;
  const srid = sridOf(s.crs);
  if (srid === undefined) return { problem: `${s.crs} is not an EPSG code` };
  const sized = width > 0 && height > 0;
  const geom = `ST_SetSRID(${s.geom ?? "the_geom"}, ${s.srid ?? 4326})`;

  const found = await query(conn, `SELECT ${s.key} FROM ${s.schema}.${s.table} WHERE ${where}`);
  if ("problem" in found) return found;
  const have = new Set(found.map(([k]) => String(keyOf(k ?? ""))));
  const missing = keys.filter((k) => !have.has(String(k)));

  const usable = towns.filter((t) => [t.longitude, t.latitude, t.x, t.y].every((v) => typeof v === "number" && Number.isFinite(v)));
  if (usable.length >= 2) {
    const values = usable.map((t, i) => `(${i + 1}, ST_Transform(ST_SetSRID(ST_MakePoint(${t.longitude}, ${t.latitude}), 4326), ${srid}))`).join(", ");
    const rows = await query(conn, `SELECT i, ST_X(p), ST_Y(p) FROM (VALUES ${values}) AS t(i, p)`);
    if ("problem" in rows) return rows;
    const projected = new Map(rows.map(([i, e, n]) => [Number(i), [Number(e), Number(n)] as const]));
    const fitTowns = usable.map((t, i) => ({ e: projected.get(i + 1)?.[0] ?? Number.NaN, n: projected.get(i + 1)?.[1] ?? Number.NaN, x: t.x, y: t.y }));
    const unit = fitArea(fitTowns, 1, 1);
    if (!("problem" in unit)) {
      let size: { width: number; height: number } | undefined;
      let shift: { dx: number; dy: number } | undefined;
      let shifted = fitTowns;
      if (!sized) {
        // the page lines x = a·e + b, y = c·n + d of the fit; the region's extent through them gives the size
        const a = 1 / (unit.x2 - unit.x1), b = -a * unit.x1, c = 1 / (unit.y1 - unit.y2), d = -c * unit.y2;
        const ext = await query(conn, `SELECT ST_XMin(e), ST_YMin(e), ST_XMax(e), ST_YMax(e) FROM (SELECT ST_Extent(ST_Transform(${geom}, ${srid})) AS e FROM ${s.schema}.${s.table} WHERE ${where}) t`);
        if ("problem" in ext) return ext;
        const [e0, n0, e1, n1] = (ext[0] ?? []).map(Number);
        if (![e0, n0, e1, n1].every((v) => Number.isFinite(v))) return { problem: "None of the chosen areas is in the table" };
        // the region on the page (y down: its north edge on top), and the block moved to its top-left corner
        const left = a * e0! + b, right = a * e1! + b, top = c * n1! + d, bottom = c * n0! + d;
        shift = { dx: Math.floor(left) - 2, dy: Math.floor(top) - 2 };
        size = { width: Math.ceil(right - shift.dx + 2), height: Math.ceil(bottom - shift.dy + 2) };
        shifted = fitTowns.map((t) => ({ ...t, x: t.x - shift!.dx, y: t.y - shift!.dy }));
      }
      const fit = fitArea(shifted, size?.width ?? width, size?.height ?? height);
      if (!("problem" in fit)) {
        const { residual, ...box } = fit;
        return { projection: { crs: s.crs, ...box }, residual, missing, ...(size ? { size } : {}), ...(shift ? { shift } : {}) };
      }
    }
  }
  if (!sized) return { problem: "The map has no width and height, and no hand-placed towns to size it by" };
  const ext = await query(conn, `SELECT ST_XMin(e), ST_YMin(e), ST_XMax(e), ST_YMax(e) FROM (SELECT ST_Extent(ST_Transform(${geom}, ${srid})) AS e FROM ${s.schema}.${s.table} WHERE ${where}) t`);
  if ("problem" in ext) return ext;
  const [x1, y1, x2, y2] = (ext[0] ?? []).map(Number);
  if (![x1, y1, x2, y2].every((v) => Number.isFinite(v))) return { problem: "None of the chosen areas is in the table" };
  return { projection: { crs: s.crs, ...extentArea({ x1: x1!, y1: y1!, x2: x2!, y2: y2! }, width, height) }, missing,
    note: usable.length >= 2 ? "Fitted to the region: the towns do not span an area" : "Fitted to the region: the map has no hand-placed towns" };
}

/** The routes of the region picker; gis is the default connection (--gis), sources the configured ones. */
export function registerRegionApi(app: FastifyInstance, gis: string | undefined, sources: RegionSource[] = [FI_KUNNAT]): void {
  const connectionOf = (s: RegionSource): GisConnection | { problem: string } => {
    const text = s.connection ?? gis;
    return text === undefined ? { problem: NO_DB } : parseGis(text);
  };
  app.get("/api/press/region-sources", async () => ({ configured: gis !== undefined || sources.some((s) => s.connection !== undefined), sources }));
  app.get("/api/press/regions", async (request, reply) => {
    const id = (request.query as Record<string, unknown>).source;
    const s = sources.find((x) => x.id === id);
    if (!s) return reply.code(404).send({ error: "No such region source" });
    const conn = connectionOf(s);
    if ("problem" in conn) return reply.code(503).send({ error: conn.problem });
    const r = await listAreas(conn, s);
    return "problem" in r ? reply.code(502).send({ error: r.problem }) : r;
  });
  app.post("/api/press/region-area", async (request, reply) => {
    const b = (request.body ?? {}) as { source?: unknown; keys?: unknown; width?: unknown; height?: unknown; towns?: unknown };
    const s = sources.find((x) => x.id === b.source);
    if (!s) return reply.code(404).send({ error: "No such region source" });
    if (!Array.isArray(b.keys) || typeof b.width !== "number" || typeof b.height !== "number") return reply.code(400).send({ error: "source, keys, width and height are required" });
    const conn = connectionOf(s);
    if ("problem" in conn) return reply.code(503).send({ error: conn.problem });
    const towns = Array.isArray(b.towns) ? b.towns as { longitude: number; latitude: number; x: number; y: number }[] : [];
    const r = await regionArea(conn, s, b.keys as (number | string)[], b.width, b.height, towns);
    return "problem" in r ? reply.code(r.problem.startsWith("The GIS") || r.problem.startsWith("psql") ? 502 : 400).send({ error: r.problem }) : r;
  });
}
