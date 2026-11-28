// Canvas edits of a press product: move, group and ungroup, as minimal JSON edits of the product file.

import type { JsonEdit } from "../jsondoc/edit.js";
import type { JsonPath, JsonValue } from "../types.js";
import { findNode, pressTree, valueAt, walk, type PressNode } from "./model.js";
import { MAP_BLOCK_TYPE } from "./blocks.js";
import { isPureTranslate, parseTranslate, withTranslate } from "./transform.js";


export type PressEditResult = { ok: true; edits: JsonEdit[] } | { ok: false; reason: string };
type Obj = { [k: string]: JsonValue };
const isObj = (v: JsonValue | undefined): v is Obj => typeof v === "object" && v !== null && !Array.isArray(v);
const refuse = (reason: string): PressEditResult => ({ ok: false, reason });

function nodesOf(product: JsonValue, qids: string[]): PressNode[] | string {
  const tree = pressTree(product);
  const out: PressNode[] = [];
  for (const q of qids) {
    const n = findNode(tree, q);
    if (!n) return `${q} is not written in the product file`;
    if (n.kind === "view") return `${q} is a view; views are not moved on the canvas`;
    out.push(n);
  }
  return out;
}

/** Press layers placed by their own `x`, `y` keys (press-layers.md §4–7). */
export const XY_LAYERS = new Set(["table", "timetext", "textblock", "image", "extreme", "chart", "group", "repeat", MAP_BLOCK_TYPE, "superblock"]);

/** The press blocks that are single layers in the file but draw parts of their own (marked `<qid>.<part>`). */
export const BLOCK_LAYERS = new Set([MAP_BLOCK_TYPE, "superblock"]);

/**
 * How a layer is moved: a legacy `tag: "g"` group by its translate, a `group` layer, a block and a press layer by
 * x/y; others cannot be moved.
 */
export function moveKind(n: PressNode): "translate" | "xy" | undefined {
  if (XY_LAYERS.has(n.kind)) return "xy";
  if (n.group) return "translate";
  return undefined;
}

const num = (v: JsonValue | undefined): number => (typeof v === "number" && Number.isFinite(v) ? v : 0);
const round = (n: number): number => { const r = Math.round(n * 1e4) / 1e4; return Object.is(r, -0) ? 0 : r; };

/** The polygon of a shaped textblock (press-layers.md §6 `shape`): it replaces x, y and width. */
export function shapeOf(layer: JsonValue | undefined): [number, number][] | undefined {
  if (!isObj(layer) || layer.layer_type !== "textblock" || !Array.isArray(layer.shape)) return undefined;
  const pts = layer.shape;
  return pts.every((p) => Array.isArray(p) && p.length === 2 && p.every((c) => typeof c === "number" && Number.isFinite(c)))
    ? (pts as [number, number][]) : undefined;
}
const shifted = (pts: [number, number][], dx: number, dy: number): JsonValue => pts.map(([x, y]) => [round(x + dx), round(y + dy)]);

/** Edits that move one layer by (dx, dy), or a reason it cannot be moved. */
function shiftEdits(product: JsonValue, n: PressNode, dx: number, dy: number): JsonEdit[] | string {
  const layer = valueAt(product, n.path);
  if (!isObj(layer)) return `${n.qid ?? "the layer"} is included from another file`;
  const kind = moveKind(n);
  if (kind === "xy") {
    const shape = shapeOf(layer);
    if (shape) return dx === 0 && dy === 0 ? [] : [{ op: "set", path: [...n.path, "shape"], value: shifted(shape, dx, dy) }];
    const out: JsonEdit[] = [];
    if (dx !== 0) out.push({ op: "set", path: [...n.path, "x"], value: round(num(layer.x) + dx) });
    if (dy !== 0) out.push({ op: "set", path: [...n.path, "y"], value: round(num(layer.y) + dy) });
    return out;
  }
  if (kind === "translate") {
    const attrs = isObj(layer.attributes) ? layer.attributes : undefined;
    const [x, y] = [n.translate[0] + dx, n.translate[1] + dy];
    if (!attrs) return [{ op: "set", path: [...n.path, "attributes"], value: { transform: withTranslate(undefined, x, y) } }];
    const cur = typeof attrs.transform === "string" ? attrs.transform : undefined;
    return [{ op: "set", path: [...n.path, "attributes", "transform"], value: withTranslate(cur, x, y) }];
  }
  return `${n.qid ?? "the layer"} (${n.kind}) has no position of its own; group it to move it`;
}

/**
 * A station mark: `<layer qid>/<index>`, a location of a pointgrid (press-layers.md §11, §12.3) or a town of a
 * weather map (8.5, drawn in its `<qid>.towns<k>/<index>` parts).
 */
export function stationOf(product: JsonValue, mark: string): { node: PressNode; index: number; list: "locations" | "towns" } | undefined {
  const m = /^(.*)\/(\d+)$/.exec(mark);
  if (!m) return undefined;
  const node = findNode(pressTree(product), m[1]!);
  const list = node?.kind === "pointgrid" ? "locations" : node?.kind === MAP_BLOCK_TYPE ? "towns" : undefined;
  if (!node || !list) return undefined;
  const locs = valueAt(product, [...node.path, list]);
  const index = Number(m[2]);
  return Array.isArray(locs) && index < locs.length ? { node, index, list } : undefined;
}

/**
 * Moves a station's drawn position: a place in pixels ({x, y}) by x/y, any other (a lon/lat place, only an
 * offset, or none: the data point) by the pixel offset place.dx/dy, so it stays anchored to its town.
 */
function stationEdits(product: JsonValue, s: { node: PressNode; index: number; list: "locations" | "towns" }, dx: number, dy: number): JsonEdit[] {
  const lp = [...s.node.path, s.list, s.index];
  const loc = valueAt(product, lp);
  const place = isObj(loc) && isObj(loc.place) ? loc.place : undefined;
  // a town not placed by hand: its own dx, dy (8.5)
  if (s.list === "towns" && !(place && place.x !== undefined && place.longitude === undefined)) {
    const out: JsonEdit[] = [];
    if (dx !== 0) out.push({ op: "set", path: [...lp, "dx"], value: round(num(isObj(loc) ? loc.dx : undefined) + dx) });
    if (dy !== 0) out.push({ op: "set", path: [...lp, "dy"], value: round(num(isObj(loc) ? loc.dy : undefined) + dy) });
    return out;
  }
  if (!place) return [{ op: "set", path: [...lp, "place"], value: { dx: round(dx), dy: round(dy) } }];
  const pixels = place.x !== undefined && place.longitude === undefined;
  const [kx, ky] = pixels ? ["x", "y"] : ["dx", "dy"];
  const out: JsonEdit[] = [];
  if (dx !== 0) out.push({ op: "set", path: [...lp, "place", kx], value: round(num(place[kx]) + dx) });
  if (dy !== 0) out.push({ op: "set", path: [...lp, "place", ky], value: round(num(place[ky]) + dy) });
  return out;
}

/** Moves the layers (and pointgrid stations, by their `<qid>/<i>` marks) by (dx, dy) in their parents' units. */
export function moveEdits(product: JsonValue, qids: string[], dx: number, dy: number): PressEditResult {
  const stations = qids.map((q) => stationOf(product, q));
  const stationEditsAll = stations.flatMap((s) => (s ? stationEdits(product, s, dx, dy) : []));
  qids = qids.filter((_, i) => !stations[i]);
  if (qids.length === 0) return { ok: true, edits: stationEditsAll };
  const nodes = nodesOf(product, qids);
  if (typeof nodes === "string") return refuse(nodes);
  // A layer inside another selected layer moves with it.
  const chosen = new Set(nodes);
  const top = nodes.filter((n) => { for (let p = n.parent; p; p = p.parent) if (chosen.has(p)) return false; return true; });
  const edits: JsonEdit[] = [...stationEditsAll];
  for (const n of top) {
    const e = shiftEdits(product, n, dx, dy);
    if (typeof e === "string") return refuse(e);
    edits.push(...e);
  }
  return { ok: true, edits };
}

function freshQid(product: JsonValue, base: string): string {
  const used = new Set<string>();
  for (const n of walk(pressTree(product))) if (n.qid) used.add(n.qid);
  if (!used.has(base)) return base;
  for (let i = 2; ; i++) if (!used.has(`${base}_${i}`)) return `${base}_${i}`;
}

const parentPath = (p: JsonPath): JsonPath => p.slice(0, -1);
const indexOf = (p: JsonPath): number => p[p.length - 1] as number;
const samePath = (a: JsonPath, b: JsonPath) => a.length === b.length && a.every((s, i) => s === b[i]);

/** Wraps sibling layers into a new `group` layer placed where the first of them was. */
export function groupEdits(product: JsonValue, qids: string[], qid?: string): PressEditResult {
  if (qids.length === 0) return refuse("Nothing selected");
  const nodes = nodesOf(product, qids);
  if (typeof nodes === "string") return refuse(nodes);
  const arr = parentPath(nodes[0]!.path);
  if (!nodes.every((n) => samePath(parentPath(n.path), arr))) return refuse("Only layers of the same group can be grouped");
  const sorted = [...nodes].sort((a, b) => indexOf(a.path) - indexOf(b.path));
  const layers = sorted.map((n) => valueAt(product, n.path)!);
  const group: Obj = { qid: qid ?? freshQid(product, "group"), layer_type: "group", layers };
  const first = indexOf(sorted[0]!.path);
  const edits: JsonEdit[] = [...sorted].reverse().map((n) => ({ op: "remove", path: n.path }) as JsonEdit);
  edits.push({ op: "insert", path: arr, index: first, value: group });
  return { ok: true, edits };
}

/**
 * Wraps sibling layers into a new `repeat` of two copies side by side, `dx` apart (press-layers.md 8.9). Repeats nest:
 * the layers may be inside a repeat or be repeats themselves.
 */
export function repeatEdits(product: JsonValue, qids: string[], dx: number): PressEditResult {
  if (qids.length === 0) return refuse("Nothing selected");
  const nodes = nodesOf(product, qids);
  if (typeof nodes === "string") return refuse(nodes);
  const arr = parentPath(nodes[0]!.path);
  if (!nodes.every((n) => samePath(parentPath(n.path), arr))) return refuse("Only layers of the same group can be repeated together");
  const sorted = [...nodes].sort((a, b) => indexOf(a.path) - indexOf(b.path));
  const layers = sorted.map((n) => valueAt(product, n.path)!);
  const repeat: Obj = { qid: freshQid(product, `${sorted[0]!.qid ?? "layers"}_repeat`), layer_type: "repeat", count: 2, grid: { dx: round(dx) }, layers };
  const edits: JsonEdit[] = [...sorted].reverse().map((n) => ({ op: "remove", path: n.path }) as JsonEdit);
  edits.push({ op: "insert", path: arr, index: indexOf(sorted[0]!.path), value: repeat });
  return { ok: true, edits };
}

/** Replaces a `g` group by its layers, passing the group's translate to each of them. */
export function ungroupEdits(product: JsonValue, qid: string): PressEditResult {
  const nodes = nodesOf(product, [qid]);
  if (typeof nodes === "string") return refuse(nodes);
  const g = nodes[0]!;
  if (!g.group) return refuse(`${qid} is not a group`);
  if (g.kind === "repeat") return refuse(`${qid} is a repeat: delete its copies by setting the count or times to one copy`);
  const v = valueAt(product, g.path) as Obj;
  const attrs = isObj(v.attributes) ? v.attributes : {};
  const transform = typeof attrs.transform === "string" ? attrs.transform : undefined;
  if (Object.keys(attrs).some((k) => k !== "transform")) return refuse(`${qid} has attributes other than transform; its layers would lose them`);
  if (!isPureTranslate(transform)) return refuse(`${qid} is rotated or scaled; only a translated group can be ungrouped`);
  // a `group` layer is placed by its x/y and its translate; a legacy `tag: "g"` by its translate
  const own = v.layer_type === "group" ? ["qid", "layer_type", "x", "y", "attributes", "layers"] : ["qid", "tag", "attributes", "layers"];
  const keys = Object.keys(v).filter((k) => !own.includes(k));
  if (keys.length > 0) return refuse(`${qid} has settings (${keys.join(", ")}) its layers would lose`);
  const [tx, ty] = parseTranslate(transform);
  const gx = tx + (v.layer_type === "group" ? num(v.x) : 0), gy = ty + (v.layer_type === "group" ? num(v.y) : 0);
  const kids: JsonValue[] = [];
  for (const child of g.children) {
    const c = valueAt(product, child.path)!;
    if (gx === 0 && gy === 0) { kids.push(c); continue; }
    if (!isObj(c)) return refuse(`${qid} contains an included layer that cannot take the group's position`);
    const kind = moveKind(child);
    if (kind === "xy") {
      const shape = shapeOf(c);
      kids.push(shape ? { ...c, shape: shifted(shape, gx, gy) } : { ...c, x: round(num(c.x) + gx), y: round(num(c.y) + gy) });
      continue;
    }
    if (kind !== "translate") return refuse(`${child.qid ?? "a layer"} (${child.kind}) in ${qid} has no position of its own and would lose the group's position`);
    const a = isObj(c.attributes) ? c.attributes : {};
    const t = typeof a.transform === "string" ? a.transform : undefined;
    kids.push({ ...c, attributes: { ...a, transform: withTranslate(t, child.translate[0] + gx, child.translate[1] + gy) } });
  }
  const arr = parentPath(g.path);
  const at = indexOf(g.path);
  const edits: JsonEdit[] = [{ op: "remove", path: g.path }];
  kids.forEach((k, i) => edits.push({ op: "insert", path: arr, index: at + i, value: k }));
  return { ok: true, edits };
}

/** Press layers sized by their own keys: both width and height, or only the wrap width. */
export const RESIZABLE: Record<string, ("width" | "height")[]> = {
  chart: ["width", "height"], image: ["width", "height"], textblock: ["width"], [MAP_BLOCK_TYPE]: ["width", "height"],
};

/** Edits that give a layer a new size (rounded to 0.1; at least 1), for the keys its type has. */
export function resizeEdits(product: JsonValue, qid: string, width: number, height: number): PressEditResult {
  const nodes = nodesOf(product, [qid]);
  if (typeof nodes === "string") return refuse(nodes);
  const n = nodes[0]!;
  const keys = RESIZABLE[n.kind];
  if (!keys) return refuse(`${qid} (${n.kind}) has no size of its own`);
  const layer = valueAt(product, n.path);
  if (!isObj(layer)) return refuse(`${qid} is included from another file`);
  if (shapeOf(layer)) return refuse(`${qid} is shaped: its polygon sets the line widths`);
  const size = { width, height };
  const edits: JsonEdit[] = [];
  for (const k of keys) {
    const v = Math.max(1, Math.round(size[k] * 10) / 10);
    if (layer[k] !== v) edits.push({ op: "set", path: [...n.path, k], value: v });
  }
  return { ok: true, edits };
}

/** Edits that give a shaped textblock a new polygon (points rounded to 0.1; at least 3, all finite). */
export function shapeEdits(product: JsonValue, qid: string, points: readonly (readonly [number, number])[]): PressEditResult {
  const nodes = nodesOf(product, [qid]);
  if (typeof nodes === "string") return refuse(nodes);
  const n = nodes[0]!;
  const layer = valueAt(product, n.path);
  if (!isObj(layer)) return refuse(`${qid} is included from another file`);
  if (!shapeOf(layer)) return refuse(`${qid} is not a shaped textblock`);
  if (points.length < 3) return refuse("A shape needs at least 3 points");
  if (!points.every((p) => p.every(Number.isFinite))) return refuse("A shape point is not a number");
  const r1 = (v: number) => { const r = Math.round(v * 10) / 10; return Object.is(r, -0) ? 0 : r; };
  const value: JsonValue = points.map(([x, y]) => [r1(x), r1(y)]);
  return JSON.stringify(value) === JSON.stringify(layer.shape) ? { ok: true, edits: [] } : { ok: true, edits: [{ op: "set", path: [...n.path, "shape"], value }] };
}

/**
 * Turns a text block's box into a polygon (press-layers.md §6 `shape`) to edit on the canvas: the corners of its
 * x, y, wrap width and the given height; x, y and width are removed (the shape replaces them).
 */
export function makeShapeEdits(product: JsonValue, qid: string, height: number): PressEditResult {
  const nodes = nodesOf(product, [qid]);
  if (typeof nodes === "string") return refuse(nodes);
  const n = nodes[0]!;
  const layer = valueAt(product, n.path);
  if (!isObj(layer) || layer.layer_type !== "textblock") return refuse(`${qid} is not a text block written in the product file`);
  if (layer.shape !== undefined) return refuse(`${qid} has a shape already`);
  const x = num(layer.x), y = num(layer.y), w = typeof layer.width === "number" && layer.width > 0 ? layer.width : 100;
  const h = Math.max(10, Math.round(height * 10) / 10);
  const edits: JsonEdit[] = [{ op: "set", path: [...n.path, "shape"], value: [[x, y], [round(x + w), y], [round(x + w), round(y + h)], [x, round(y + h)]] }];
  for (const k of ["x", "y", "width"]) if (layer[k] !== undefined) edits.push({ op: "remove", path: [...n.path, k] });
  return { ok: true, edits };
}
