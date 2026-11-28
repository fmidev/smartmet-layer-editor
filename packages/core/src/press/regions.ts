import type { JsonValue } from "../types.js";
import type { PressEditResult } from "./edits.js";
import { findNode, pressTree, valueAt } from "./model.js";

// Regional maps (press regional maps design 2026-11-28): the area of a weather map fitted to its hand-placed
// towns, the area of a region's extent, and the where clause naming the areas of a region.

/** A town: projected coordinates (e, n) and its hand-set place on the page (x, y; y down). */
export interface FitTown { e: number; n: number; x: number; y: number }
export interface FittedArea { x1: number; y1: number; x2: number; y2: number; residual: number }

/** The least-squares line v = a·u + b. */
function line(u: number[], v: number[]): { a: number; b: number } {
  const n = u.length;
  const mu = u.reduce((s, x) => s + x, 0) / n, mv = v.reduce((s, x) => s + x, 0) / n;
  let suv = 0, suu = 0;
  for (let i = 0; i < n; i++) { suv += (u[i]! - mu) * (v[i]! - mv); suu += (u[i]! - mu) ** 2; }
  const a = suv / suu;
  return { a, b: mv - a * mu };
}

/**
 * The area (projected bbox of a width × height block) that puts every town nearest to its hand-set place: one
 * least-squares line per axis, x = a·e + b and y = c·n + d; the residual is the largest distance of a town from
 * its fitted place, in page units.
 */
export function fitArea(towns: FitTown[], width: number, height: number): FittedArea | { problem: string } {
  const spans = (vals: number[]) => Math.max(...vals) - Math.min(...vals) > 0;
  if (towns.length < 2 || !spans(towns.map((t) => t.e)) || !spans(towns.map((t) => t.n)) || !spans(towns.map((t) => t.x)) || !spans(towns.map((t) => t.y)))
    return { problem: "The towns do not span an area: at least two towns apart in both directions are needed" };
  const { a, b } = line(towns.map((t) => t.e), towns.map((t) => t.x));
  const { a: c, b: d } = line(towns.map((t) => t.n), towns.map((t) => t.y));
  const residual = Math.max(...towns.map((t) => Math.hypot(a * t.e + b - t.x, c * t.n + d - t.y)));
  return { x1: -b / a, x2: (width - b) / a, y2: -d / c, y1: (height - d) / c, residual };
}

/** The extent widened by the margin (a fraction of its size) and to the block's aspect, centred. */
export function extentArea(ext: { x1: number; y1: number; x2: number; y2: number }, width: number, height: number, margin = 0.05): { x1: number; y1: number; x2: number; y2: number } {
  let w = (ext.x2 - ext.x1) * (1 + margin), h = (ext.y2 - ext.y1) * (1 + margin);
  if (w / h < width / height) w = h * (width / height); else h = w * (height / width);
  const cx = (ext.x1 + ext.x2) / 2, cy = (ext.y1 + ext.y2) / 2;
  return { x1: cx - w / 2, x2: cx + w / 2, y1: cy - h / 2, y2: cy + h / 2 };
}

/** `<key> IN (...)` of the chosen areas: numbers as they are, text quoted; refuses what could change the query. */
export function regionWhere(keyColumn: string, keys: (number | string)[]): string | { problem: string } {
  if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(keyColumn)) return { problem: `${keyColumn} is not a column name` };
  if (keys.length === 0) return { problem: "No areas chosen" };
  const bad = keys.find((k) => typeof k === "number" ? !Number.isFinite(k) : typeof k !== "string");
  if (bad !== undefined) return { problem: `${String(bad)} is not a key` };
  return `${keyColumn} IN (${keys.map((k) => (typeof k === "number" ? String(k) : `'${k.replace(/'/g, "''")}'`)).join(", ")})`;
}

// ----------------------------------------------------------------------
// A converted local map often draws its towns at several times side by side in one block (times with dx, dy).
// A region (the map's background) is drawn once per block: such a map becomes a repeat, one copy per time.

type Obj = { [k: string]: JsonValue };
const isObj = (v: JsonValue | undefined): v is Obj => typeof v === "object" && v !== null && !Array.isArray(v);
const offsetOf = (t: JsonValue): [number, number] => (isObj(t) ? [typeof t.dx === "number" ? t.dx : 0, typeof t.dy === "number" ? t.dy : 0] : [0, 0]);

/** How many times the weather map draws its towns side by side (times with offsets); 0 when it does not. */
export function sideBySideTimes(map: JsonValue | undefined): number {
  if (!isObj(map) || !Array.isArray(map.times) || map.times.length < 2) return 0;
  return map.times.some((t) => { const [dx, dy] = offsetOf(t); return dx !== 0 || dy !== 0; }) ? map.times.length : 0;
}

/**
 * Edits turning the weather map `qid`, whose towns are drawn at several times side by side, into a repeat
 * `<qid>_times`: one copy per time (the times' `at`), the offsets as the grid (even steps) or the copies' places;
 * the map keeps its qid and is drawn at the first time.
 */
export function timesToRepeatEdits(product: JsonValue, qid: string): PressEditResult {
  const node = findNode(pressTree(product), qid);
  if (!node) return { ok: false, reason: `${qid} is not written in the product file` };
  for (let p = node.parent; p; p = p.parent) if (p.kind === "repeat") return { ok: false, reason: `${qid} is inside the repeat ${p.qid ?? ""} already` };
  const map = valueAt(product, node.path);
  if (!isObj(map) || sideBySideTimes(map) === 0) return { ok: false, reason: `${qid} draws its towns at one time only` };
  const times = map.times as JsonValue[];
  const at = (t: JsonValue): Obj => {
    if (isObj(t) && isObj(t.at)) return t.at;
    const { dx: _dx, dy: _dy, ...rest } = isObj(t) ? t : {};
    return rest;
  };
  const offs = times.map(offsetOf);
  const steps = (k: 0 | 1) => offs.slice(1).map((o, i) => Math.round((o[k] - offs[i]![k]) * 1e6) / 1e6);
  const even = (k: 0 | 1) => { const s = steps(k); return s.every((v) => v === s[0]) ? s[0]! : undefined; };
  const dx = even(0), dy = even(1);
  const placed: Obj = dy === 0 && dx !== undefined && dx !== 0 ? { grid: { dx } }
    : dx === 0 && dy !== undefined && dy !== 0 ? { grid: { columns: 1, dy } }
    : { copies: offs.map(([x, y], i): Obj => (i === 0 && x === 0 && y === 0 ? {} : { x, y })) };
  const { times: _t, ...inner } = map;
  const repeat: Obj = { qid: `${qid}_times`, layer_type: "repeat", times: times.map(at), ...placed, layers: [{ ...inner, at: at(times[0]!) }] };
  const list = node.path.slice(0, -1);
  const index = node.path[node.path.length - 1] as number;
  return { ok: true, edits: [{ op: "remove", path: node.path }, { op: "insert", path: list, index, value: repeat }] };
}

/**
 * A weather map's area moved on the page: `pan` drags the content by (dx, dy) page units (right, down), `zoom`
 * shows the content `zoom` times larger about the centre. The area is an inline `{projection: {x1, y1, x2, y2,
 * ...}, ...}`; its other keys stay. An area by its centre (cx, cy, resolution) is not moved here.
 */
export function moveArea(area: JsonValue | undefined, op: { pan: [number, number] } | { zoom: number }, width: number, height: number): Obj | { problem: string } {
  if (!(width > 0 && height > 0)) return { problem: "The map has no width and height" };
  const p = isObj(area) && isObj(area.projection) ? area.projection : undefined;
  if (!p) return { problem: "The map has no area to move" };
  const { x1, y1, x2, y2 } = p;
  if (typeof x1 !== "number" || typeof y1 !== "number" || typeof x2 !== "number" || typeof y2 !== "number")
    return { problem: "The area is given by its centre and resolution: change cx, cy and resolution in its settings" };
  const r = (v: number) => Math.round(v * 1000) / 1000;
  let box: { x1: number; y1: number; x2: number; y2: number };
  if ("pan" in op) {
    const ex = (x2 - x1) / width, ey = (y2 - y1) / height;
    const [dx, dy] = op.pan;
    box = { x1: r(x1 - dx * ex), x2: r(x2 - dx * ex), y1: r(y1 + dy * ey), y2: r(y2 + dy * ey) };
  } else {
    if (!(op.zoom > 0)) return { problem: "The zoom must be more than 0" };
    const cx = (x1 + x2) / 2, cy = (y1 + y2) / 2, hw = (x2 - x1) / 2 / op.zoom, hh = (y2 - y1) / 2 / op.zoom;
    box = { x1: r(cx - hw), x2: r(cx + hw), y1: r(cy - hh), y2: r(cy + hh) };
  }
  return { ...(area as Obj), projection: { ...p, ...box } };
}
