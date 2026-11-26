// Geometry of contour paths for the editor suggestions (part A): the vertices of SVG path data, and per path the
// jaggedness (vertices per 100 px, the length against the length after a 5-point moving average) and the small
// rings (speckles). Lengths in the path's units times `scale` (pixels of the page).

import knowledge from "./knowledge.json" with { type: "json" };

export interface Ring { points: [number, number][]; closed: boolean; curved: boolean }

const ARGS: Record<string, number> = { M: 2, L: 2, H: 1, V: 1, C: 6, S: 4, Q: 4, T: 2, A: 7, Z: 0 };

/** The rings (subpaths) of SVG path data as their vertices; curves count by their end points. */
export function pathRings(d: string): Ring[] {
  const rings: Ring[] = [];
  let cur: Ring | undefined;
  let x = 0, y = 0, sx = 0, sy = 0;
  const tokens = d.match(/[MLHVCSQTAZmlhvcsqtaz]|[-+]?(?:\d+\.?\d*|\.\d+)(?:[eE][-+]?\d+)?/g) ?? [];
  let i = 0;
  let cmd = "";
  const start = () => { cur = { points: [[x, y]], closed: false, curved: false }; rings.push(cur); };
  while (i < tokens.length) {
    const t = tokens[i]!;
    if (/[A-Za-z]/.test(t)) { cmd = t; i++; if (cmd === "Z" || cmd === "z") { if (cur) { cur.closed = true; x = sx; y = sy; } cur = undefined; continue; } }
    else if (cmd === "") { i++; continue; }
    const up = cmd.toUpperCase();
    const n = ARGS[up]!;
    if (n === 0) continue;
    const a: number[] = [];
    for (let k = 0; k < n && i < tokens.length && !/[A-Za-z]/.test(tokens[i]!); k++) a.push(Number(tokens[i++]));
    if (a.length < n) break;
    const rel = cmd !== up;
    const ex = (vx: number) => (rel ? x + vx : vx), ey = (vy: number) => (rel ? y + vy : vy);
    switch (up) {
      case "M":
        x = ex(a[0]!); y = ey(a[1]!); sx = x; sy = y; start();
        cmd = rel ? "l" : "L"; // following pairs are line-tos
        continue;
      case "L": x = ex(a[0]!); y = ey(a[1]!); break;
      case "H": x = rel ? x + a[0]! : a[0]!; break;
      case "V": y = rel ? y + a[0]! : a[0]!; break;
      case "C": x = ex(a[4]!); y = ey(a[5]!); if (cur) cur.curved = true; break;
      case "S": case "Q": x = ex(a[2]!); y = ey(a[3]!); if (cur) cur.curved = true; break;
      case "T": x = ex(a[0]!); y = ey(a[1]!); if (cur) cur.curved = true; break;
      case "A": x = ex(a[5]!); y = ey(a[6]!); if (cur) cur.curved = true; break;
    }
    if (!cur) start(); else cur.points.push([x, y]);
  }
  return rings;
}

const dist = (p: [number, number], q: [number, number]) => Math.hypot(q[0] - p[0], q[1] - p[1]);
function lengthOf(pts: [number, number][], closed: boolean): number {
  let l = 0;
  for (let k = 1; k < pts.length; k++) l += dist(pts[k - 1]!, pts[k]!);
  if (closed && pts.length > 2) l += dist(pts[pts.length - 1]!, pts[0]!);
  return l;
}

/** The ring's area (shoelace, absolute) in scaled units². */
export function ringArea(r: Ring, scale = 1): number {
  const p = r.points;
  let s = 0;
  for (let k = 0; k < p.length; k++) { const a = p[k]!, b = p[(k + 1) % p.length]!; s += a[0] * b[1] - b[0] * a[1]; }
  return Math.abs(s) / 2 * scale * scale;
}

export interface Jaggedness {
  /** rings of at least `minLength` px with straight segments only, measured */
  rings: number;
  /** total length, px */
  length: number;
  /** vertices per 100 px */
  density: number;
  /** length / length after a 5-point moving average of the vertices (1 = smooth) */
  ratio: number;
}

/** The jaggedness of rings drawn with straight segments (curved rings are smooth by construction). */
export function jaggedness(rings: Ring[], scale = 1, minLength = 30): Jaggedness {
  let n = 0, len = 0, smoothLen = 0, vertices = 0;
  for (const r of rings) {
    if (r.curved || r.points.length < 6) continue;
    const pts = r.points.map(([x, y]) => [x * scale, y * scale] as [number, number]);
    const l = lengthOf(pts, r.closed);
    if (l < minLength) continue;
    const m = pts.length;
    const avg: [number, number][] = pts.map((_, k) => {
      let sx = 0, sy = 0, c = 0;
      for (let j = -2; j <= 2; j++) {
        const idx = r.closed ? (k + j + m) % m : k + j;
        if (idx < 0 || idx >= m) continue;
        sx += pts[idx]![0]; sy += pts[idx]![1]; c++;
      }
      return [sx / c, sy / c];
    });
    n++; len += l; smoothLen += lengthOf(avg, r.closed); vertices += m;
  }
  return { rings: n, length: len, density: len > 0 ? vertices / len * 100 : 0, ratio: smoothLen > 0 ? len / smoothLen : 1 };
}

/** The rings smaller than `maxArea` scaled units² (open rings are not areas). */
export function speckles(rings: Ring[], scale = 1, maxArea = 20): { count: number; area: number } {
  let count = 0, area = 0;
  for (const r of rings) {
    if (!r.closed || r.points.length < 3) continue;
    const a = ringArea(r, scale);
    if (a < maxArea) { count++; area += a; }
  }
  return { count, area };
}

/**
 * The thresholds of the layout analysis, from the knowledge base (calibrated by Slayer on the converted partials,
 * 2026-11-26; the evidence is in knowledge.json): straight-segment contours longer than `jaggedRatio` times their
 * 5-point average are jagged; `speckleCount` rings under the speckle area are speckles; boxes overlapping by
 * `overlapShare` of the smaller one overlap.
 */
export const LAYOUT_THRESHOLDS = {
  jaggedRatio: knowledge.thresholds.jagged_ratio,
  speckleCount: knowledge.thresholds.speckle_count,
  overlapShare: knowledge.thresholds.overlap_share,
};
