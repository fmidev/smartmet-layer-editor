// Line styles of map layers (map, wkt, postgis): roads, railways, waters and borders, so that the weather can be
// located on the map. A cased style (a light line with dark edges, a railway's white dashes on black) needs two lines:
// a copy of the layer under it, named <qid>_under, which choosing another style updates or removes.

import type { JsonEdit } from "../jsondoc/edit.js";
import type { JsonPath, JsonValue } from "../types.js";

type Obj = { [k: string]: JsonValue };
const isObj = (v: JsonValue | undefined): v is Obj => typeof v === "object" && v !== null && !Array.isArray(v);

export interface LineStyle { name: string; title: string; doc: string; top: Obj; under?: Obj }

const ROUND: Obj = { "stroke-linecap": "round", "stroke-linejoin": "round" };

export const LINE_STYLES: LineStyle[] = [
  { name: "motorway", title: "Motorway", doc: "An orange line with dark red edges (a copy of the layer under it): the main routes, easy to follow across the map.",
    top: { stroke: "#f08a3a", "stroke-width": 3, ...ROUND }, under: { stroke: "#7a2e0e", "stroke-width": 5, ...ROUND } },
  { name: "mainroad", title: "Main road", doc: "A yellow line with dark edges (a copy of the layer under it), as on road maps.",
    top: { stroke: "#ffd24a", "stroke-width": 2.5, ...ROUND }, under: { stroke: "#8a6d00", "stroke-width": 4, ...ROUND } },
  { name: "minorroad", title: "Minor road", doc: "A thin white line with grey edges (a copy of the layer under it): visible but quiet.",
    top: { stroke: "#ffffff", "stroke-width": 1.5, ...ROUND }, under: { stroke: "#888888", "stroke-width": 2.5, ...ROUND } },
  { name: "railway", title: "Railway", doc: "White dashes on a dark line (a copy of the layer under it): the classic railway of maps.",
    top: { stroke: "#ffffff", "stroke-width": 1.5, "stroke-dasharray": "6 6" }, under: { stroke: "#333333", "stroke-width": 3 } },
  { name: "tram", title: "Tram or metro", doc: "A thin dark dashed line.", top: { stroke: "#555555", "stroke-width": 1, "stroke-dasharray": "4 2" } },
  { name: "ferry", title: "Ferry route", doc: "A thin dark blue dashed line: visible over a blue sea.", top: { stroke: "#1e3a6e", "stroke-width": 1, "stroke-dasharray": "5 4" } },
  { name: "river", title: "River", doc: "A blue line with round ends.", top: { stroke: "#4a90d9", "stroke-width": 1.5, ...ROUND } },
  { name: "coastline", title: "Coastline or lake shore", doc: "A thin dark blue line.", top: { stroke: "#2b5d8a", "stroke-width": 0.8, ...ROUND } },
  { name: "border", title: "National border", doc: "A purple dash-dot line.", top: { stroke: "#6a3d9a", "stroke-width": 1.5, "stroke-dasharray": "8 3 2 3" } },
  { name: "regionborder", title: "Regional border", doc: "A thin grey dashed line: municipalities, regions.", top: { stroke: "#888888", "stroke-width": 1, "stroke-dasharray": "4 3" } },
];

/** The attributes a line style sets (and clearing it removes). */
const LINE_KEYS = ["fill", "stroke", "stroke-width", "stroke-dasharray", "stroke-linecap", "stroke-linejoin", "stroke-opacity"];

const valueAt = (root: JsonValue, path: JsonPath): JsonValue | undefined => {
  let v: JsonValue | undefined = root;
  for (const k of path) {
    if (Array.isArray(v) && typeof k === "number") v = v[k];
    else if (isObj(v) && typeof k === "string") v = Object.hasOwn(v, k) ? v[k] : undefined;
    else return undefined;
  }
  return v;
};

const qidsOf = (n: JsonValue | undefined, out = new Set<string>()): Set<string> => {
  if (Array.isArray(n)) n.forEach((x) => qidsOf(x, out));
  else if (isObj(n)) { if (typeof n.qid === "string") out.add(n.qid); Object.values(n).forEach((x) => qidsOf(x, out)); }
  return out;
};

const withoutLine = (a: Obj): Obj => Object.fromEntries(Object.entries(a).filter(([k]) => !LINE_KEYS.includes(k)));

/** The style the layer's attributes have (all of its line attributes, and a fill of none), or undefined. */
export function currentLineStyle(product: JsonValue, path: JsonPath): string | undefined {
  const layer = valueAt(product, path);
  const a = isObj(layer) && isObj(layer.attributes) ? layer.attributes : undefined;
  if (!a) return undefined;
  const has = (o: Obj) => Object.entries(o).every(([k, v]) => a[k] === v);
  const keys = (o: Obj) => LINE_KEYS.filter((k) => k !== "fill" && Object.hasOwn(a, k)).every((k) => Object.hasOwn(o, k));
  return LINE_STYLES.find((s) => a.fill === "none" && has(s.top) && keys(s.top))?.name;
}

/**
 * The edits giving the layer at `path` (an item of a layers array) a line style, or "" to clear it: its line
 * attributes replaced, and for a cased style a copy of the layer under it (`<qid>_under`, the layer getting a qid
 * if it has none). An existing copy is updated, or removed for a style without one.
 */
export function lineStyleEdits(product: JsonValue, path: JsonPath, name: string): { ok: true; edits: JsonEdit[] } | { ok: false; reason: string } {
  const i = path[path.length - 1];
  const parent = path.slice(0, -1);
  const arr = valueAt(product, parent);
  const layer = typeof i === "number" && Array.isArray(arr) ? arr[i] : undefined;
  if (typeof i !== "number" || !Array.isArray(arr) || parent[parent.length - 1] !== "layers" || !isObj(layer))
    return { ok: false, reason: "Only a layer of a layers array can get a line style" };
  const style = name === "" ? undefined : LINE_STYLES.find((s) => s.name === name);
  if (name !== "" && !style) return { ok: false, reason: `No line style ${name}` };
  const attrs = isObj(layer.attributes) ? layer.attributes : {};
  const used = qidsOf(product);
  let qid = typeof layer.qid === "string" ? layer.qid : undefined;
  const edits: JsonEdit[] = [];
  if (style?.under && qid === undefined) {
    const base = typeof layer.layer_type === "string" ? layer.layer_type : "line";
    qid = base;
    for (let n = 2; used.has(qid) || used.has(`${qid}_under`); n++) qid = `${base}_${n}`;
    edits.push({ op: "set", path: [...path, "qid"], value: qid });
  }
  const prev = i > 0 ? arr[i - 1] : undefined;
  const underAt = qid !== undefined && isObj(prev) && prev.qid === `${qid}_under` ? i - 1 : -1;
  edits.push({ op: "set", path: [...path, "attributes"], value: { ...withoutLine(attrs), ...(style ? { fill: "none", ...style.top } : {}) } });
  if (style?.under) {
    const { id: _id, ...rest } = withoutLine(attrs);
    const copy: Obj = { ...layer, qid: `${qid}_under`, attributes: { ...rest, fill: "none", ...style.under } };
    if (underAt >= 0) edits.push({ op: "set", path: [...parent, underAt], value: copy });
    else edits.push({ op: "insert", path: parent, index: i, value: copy });
  } else if (underAt >= 0) {
    edits.push({ op: "remove", path: [...parent, underAt] });
  }
  return { ok: true, edits };
}
