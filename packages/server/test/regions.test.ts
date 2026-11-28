import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { createApp } from "../src/app.js";
import { FI_KUNNAT, listAreas, parseGis, regionArea } from "../src/regions.js";
import { newToken } from "../src/security.js";
import { writeFixture } from "./fixture.js";

// A fake psql on PATH: answers by the query it is given and logs every call.
let bin: string;
let log: string;
const calls = () => (fs.existsSync(log) ? fs.readFileSync(log, "utf8").trim().split("\n").filter(Boolean) : []);
const PSQL = `#!/bin/sh
sql=""; while [ $# -gt 0 ]; do [ "$1" = "-c" ] && sql="$2"; shift; done
echo "$sql" >> "$FAKE_PSQL_LOG"
case "$sql" in
  *"refuse"*) echo 'psql: error: connection to server failed: FATAL: password authentication failed' >&2; exit 2 ;;
  *"ORDER BY"*) printf '140\\tIisalmi\\tPohjois-Savo\\n239\\tKeitele\\tPohjois-Savo\\n91\\tHelsinki\\tUusimaa\\n' ;;
  *"ST_MakePoint"*) printf '1\\t450000\\t7000000\\n2\\t520000\\t7050000\\n3\\t480000\\t6960000\\n' ;;
  *"ST_Extent"*) printf '453506\\t6984769\\t557737\\t7101116\\n' ;;
  *"SELECT kuntano FROM"*) printf '140\\n239\\n' ;;
esac
`;
beforeAll(() => {
  bin = fs.mkdtempSync(path.join(os.tmpdir(), "slayer-psql-"));
  fs.writeFileSync(path.join(bin, "psql"), PSQL, { mode: 0o755 });
  log = path.join(bin, "calls.log");
  process.env.FAKE_PSQL_LOG = log;
  process.env.PATH = `${bin}:${process.env.PATH}`;
});
afterAll(() => { fs.rmSync(bin, { recursive: true, force: true }); });
beforeEach(() => { fs.rmSync(log, { force: true }); });

const conn = parseGis("gis_user@smartmet-test:5444/gis") as Exclude<ReturnType<typeof parseGis>, { problem: string }>;

describe("the GIS connection", () => {
  it("user@host:port/db; the user and port may be left out; nothing else", () => {
    expect(conn).toEqual({ user: "gis_user", host: "smartmet-test", port: 5444, database: "gis" });
    expect(parseGis("db.example:5432/gis")).toEqual({ host: "db.example", port: 5432, database: "gis" });
    expect(parseGis("db.example/gis")).toEqual({ host: "db.example", database: "gis" });
    expect(parseGis("x; rm -rf /")).toEqual({ problem: "--gis must be [user@]host[:port]/database" });
  });
});

describe("areas of a source", () => {
  it("lists key, name and group of the table", async () => {
    expect(await listAreas(conn, FI_KUNNAT)).toEqual({ areas: [
      { key: 140, name: "Iisalmi", group: "Pohjois-Savo" }, { key: 239, name: "Keitele", group: "Pohjois-Savo" }, { key: 91, name: "Helsinki", group: "Uusimaa" },
    ] });
    expect(calls()).toEqual(["SELECT kuntano, kuntanimi, maaknimi FROM fminames.kunnat ORDER BY 3, 2"]);
  });
  it("a refused connection is one line, without the password", async () => {
    const r = await listAreas(conn, { ...FI_KUNNAT, table: "refuse" });
    expect(r).toEqual({ problem: "The GIS database refused the query: psql: error: connection to server failed: FATAL: password authentication failed" });
  });
});

describe("the area of a regional map", () => {
  it("fitted to hand-placed towns, with the keys not in the table", async () => {
    const towns = [{ longitude: 27.2, latitude: 63.5, x: 50, y: 90 }, { longitude: 26.4, latitude: 63.2, x: 120, y: 40 }, { longitude: 27, latitude: 63.8, x: 80, y: 130 }];
    const r = await regionArea(conn, FI_KUNNAT, [140, 239, 174], 200, 240, towns);
    if ("problem" in r) throw new Error(r.problem);
    expect(r.projection.crs).toBe("EPSG:3067");
    expect(r.missing).toEqual([174]);
    expect(typeof r.residual).toBe("number");
    expect(calls().some((c) => c.includes("ST_MakePoint(27.2, 63.5)"))).toBe(true);
  });
  it("a map without a size gets one that holds the region, with the area fitted to its towns", async () => {
    const towns = [{ longitude: 27.2, latitude: 63.5, x: 50, y: 90 }, { longitude: 26.4, latitude: 63.2, x: 120, y: 40 }, { longitude: 27, latitude: 63.8, x: 80, y: 130 }];
    const r = await regionArea(conn, FI_KUNNAT, [140, 239], 0, 0, towns);
    if ("problem" in r) throw new Error(r.problem);
    expect(r.size!.width).toBeGreaterThan(0);
    expect(r.size!.height).toBeGreaterThan(0);
    // the block moves to the region's top-left corner: the region's corners land inside 0..width, 0..height
    const { x1, x2, y1, y2 } = r.projection;
    const px = (e: number) => (e - x1) / (x2 - x1) * r.size!.width, py = (n: number) => (y2 - n) / (y2 - y1) * r.size!.height;
    for (const v of [px(453506), px(557737)]) { expect(v).toBeGreaterThanOrEqual(0); expect(v).toBeLessThanOrEqual(r.size!.width); }
    for (const v of [py(6984769), py(7101116)]) { expect(v).toBeGreaterThanOrEqual(0); expect(v).toBeLessThanOrEqual(r.size!.height); }
    expect(r.shift).toBeDefined();
    expect(r.note).toBeUndefined();
  });
  it("a scale shrinks or grows the region about the towns' centre; the towns stay where they are", async () => {
    const towns = [{ longitude: 27.2, latitude: 63.5, x: 50, y: 90 }, { longitude: 26.4, latitude: 63.2, x: 120, y: 40 }, { longitude: 27, latitude: 63.8, x: 80, y: 130 }];
    const full = await regionArea(conn, FI_KUNNAT, [140, 239], 200, 240, towns);
    const small = await regionArea(conn, FI_KUNNAT, [140, 239], 200, 240, towns, 0.8);
    if ("problem" in full || "problem" in small) throw new Error("no fit");
    const span = (r: typeof full) => r.projection.x2 - r.projection.x1;
    // a smaller region on the page: the same page width covers more ground
    expect(span(small) / span(full)).toBeCloseTo(1 / 0.8, 6);
    // the towns' centre (page 83.33, 86.67) shows the same ground point in both
    const ground = (r: typeof full, px: number) => r.projection.x1 + px / 200 * span(r);
    expect(ground(small, 250 / 3)).toBeCloseTo(ground(full, 250 / 3), 3);
    const unsized = await regionArea(conn, FI_KUNNAT, [140, 239], 0, 0, towns, 0.8);
    const unsizedFull = await regionArea(conn, FI_KUNNAT, [140, 239], 0, 0, towns);
    if ("problem" in unsized || "problem" in unsizedFull) throw new Error("no fit");
    expect(unsized.size!.width).toBeLessThan(unsizedFull.size!.width);
  });
  it("without hand-placed towns: the region's extent, with a note", async () => {
    const r = await regionArea(conn, FI_KUNNAT, [140, 239], 200, 240, []);
    if ("problem" in r) throw new Error(r.problem);
    expect(r.note).toBe("Fitted to the region: the map has no hand-placed towns");
    expect(r.projection.x1).toBeLessThan(453506);
    expect(r.projection.y2).toBeGreaterThan(7101116);
  });
  it("keys that are not numbers or text never reach psql", async () => {
    const r = await regionArea(conn, FI_KUNNAT, [Number.NaN], 200, 240, []);
    expect(r).toEqual({ problem: "NaN is not a key" });
    expect(calls()).toEqual([]);
  });
});

describe("the routes", () => {
  let fx: ReturnType<typeof writeFixture>;
  beforeAll(() => { fx = writeFixture(); });
  afterAll(() => fx.cleanup());
  const headers = (t: string) => ({ authorization: `Bearer ${t}`, host: "127.0.0.1:41000" });
  it("without a GIS database the sources say so; with one the areas are listed", async () => {
    const token = newToken();
    const off = await createApp({ conf: fx.conf, token, port: () => 41000, watch: false });
    try {
      const r = await off.app.inject({ method: "GET", url: "/api/press/region-sources", headers: headers(token) });
      expect(r.json()).toMatchObject({ configured: false, sources: [{ id: "fi-kunnat" }] });
      const a = await off.app.inject({ method: "GET", url: "/api/press/regions?source=fi-kunnat", headers: headers(token) });
      expect(a.statusCode).toBe(503);
      expect(a.json().error).toBe("No GIS database: start Slayer with --gis user@host:port/database");
    } finally { await off.app.close(); }
    const on = await createApp({ conf: fx.conf, token, port: () => 41000, watch: false, gis: "gis_user@smartmet-test:5444/gis" });
    try {
      const a = await on.app.inject({ method: "GET", url: "/api/press/regions?source=fi-kunnat", headers: headers(token) });
      expect(a.json().areas).toHaveLength(3);
      expect((await on.app.inject({ method: "GET", url: "/api/press/regions?source=nope", headers: headers(token) })).statusCode).toBe(404);
      const b = await on.app.inject({ method: "POST", url: "/api/press/region-area", headers: headers(token),
        payload: { source: "fi-kunnat", keys: [140, 239], width: 200, height: 240, towns: [] } });
      expect(b.json().note).toMatch(/no hand-placed towns/);
    } finally { await on.app.close(); }
  });
});
