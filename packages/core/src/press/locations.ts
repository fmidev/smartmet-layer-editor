// The locations of a customer's press products (table, pointgrid, extreme, chart, condition.data): the same place
// (name and coordinates) is usually written in many products, so renaming or moving it is one change of all of them.

import type { JsonEdit } from "../jsondoc/edit.js";
import type { JsonPath, JsonValue } from "../types.js";

type Obj = { [k: string]: JsonValue };
const isObj = (v: JsonValue | undefined): v is Obj => typeof v === "object" && v !== null && !Array.isArray(v);

export interface FoundLocation { path: JsonPath; name: string; longitude: number; latitude: number }

/** The location objects of a product: items of a `locations` array, or a `location` object, with numeric coordinates. */
export function findLocations(v: JsonValue, path: JsonPath = []): FoundLocation[] {
  const out: FoundLocation[] = [];
  const isLoc = (o: JsonValue | undefined): o is Obj => isObj(o) && typeof o.longitude === "number" && typeof o.latitude === "number";
  const at = (o: Obj, p: JsonPath) => out.push({ path: p, name: typeof o.name === "string" ? o.name : "", longitude: o.longitude as number, latitude: o.latitude as number });
  const walk = (x: JsonValue, p: JsonPath) => {
    if (Array.isArray(x)) { x.forEach((y, i) => walk(y, [...p, i])); return; }
    if (!isObj(x)) return;
    for (const [k, y] of Object.entries(x)) {
      if (k === "locations" && Array.isArray(y)) y.forEach((l, i) => { if (isLoc(l)) at(l, [...p, k, i]); });
      else if (k === "location" && isLoc(y)) at(y, [...p, k]);
      if (k !== "place") walk(y, [...p, k]);
    }
  };
  walk(v, path);
  return out;
}

export interface LocationUse { file: string; path: JsonPath }
export interface LocationGroup { name: string; longitude: number; latitude: number; uses: LocationUse[] }

/** The locations of several products grouped by name and coordinates, by name. */
export function groupLocations(products: { file: string; value: JsonValue }[]): LocationGroup[] {
  const groups = new Map<string, LocationGroup>();
  for (const p of products)
    for (const l of findLocations(p.value)) {
      const key = `${l.name}\u0000${l.longitude}\u0000${l.latitude}`;
      let g = groups.get(key);
      if (!g) groups.set(key, (g = { name: l.name, longitude: l.longitude, latitude: l.latitude, uses: [] }));
      g.uses.push({ file: p.file, path: l.path });
    }
  return [...groups.values()].sort((a, b) => a.name.localeCompare(b.name) || a.latitude - b.latitude || a.longitude - b.longitude);
}

/** Per file, the edits that give every use of the group the new name and/or coordinates. */
export function locationEdits(g: LocationGroup, change: { name?: string; longitude?: number; latitude?: number }): Map<string, JsonEdit[]> {
  const out = new Map<string, JsonEdit[]>();
  for (const u of g.uses) {
    const e = out.get(u.file) ?? [];
    for (const k of ["name", "longitude", "latitude"] as const)
      if (change[k] !== undefined && change[k] !== g[k]) e.push({ op: "set", path: [...u.path, k], value: change[k]! });
    if (e.length > 0) out.set(u.file, e);
  }
  return out;
}

/**
 * Names whose places are more than `limit` degrees apart in latitude or longitude: usually a deliberate data point
 * (qdpress reads data at one point and draws at the town), but FMI's old coordinate list has degrees.minutes read as
 * decimal degrees (up to ~0.4° off), so a large spread is worth a look.
 */
export function spreadNames(groups: LocationGroup[], limit = 0.3): Map<string, { lat: number; lon: number }> {
  const by = new Map<string, LocationGroup[]>();
  for (const g of groups) if (g.name !== "") by.set(g.name, [...(by.get(g.name) ?? []), g]);
  const out = new Map<string, { lat: number; lon: number }>();
  for (const [name, gs] of by) {
    const lats = gs.map((g) => g.latitude), lons = gs.map((g) => g.longitude);
    const lat = Math.max(...lats) - Math.min(...lats), lon = Math.max(...lons) - Math.min(...lons);
    if (lat > limit || lon > limit) out.set(name, { lat: Math.round(lat * 100) / 100, lon: Math.round(lon * 100) / 100 });
  }
  return out;
}
