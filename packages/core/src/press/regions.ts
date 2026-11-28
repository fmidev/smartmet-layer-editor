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
