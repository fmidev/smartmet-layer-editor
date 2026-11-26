// Editor suggestions, part B: probe renders, started only from the Suggestions panel. A probe is a normal Dali
// request with substitutions (`<qid>.<member>` = JSON, as a variant), a temporary product that is never saved;
// at most one extra render per check. Contour entries are sent expanded (the resolved product), as Dali applies
// substitutions after it has expanded the includes.

import {
  jaggedness, LAYOUT_THRESHOLDS, pathRings, type EditorSuggestion, type JsonValue, type Ring,
} from "@smartmet-layer-editor/core";

type Obj = { [k: string]: JsonValue };
const isObj = (v: JsonValue | undefined): v is Obj => typeof v === "object" && v !== null && !Array.isArray(v);
const valueAt = (root: JsonValue, path: (string | number)[]): JsonValue | undefined =>
  path.reduce<JsonValue | undefined>((c, k) => (Array.isArray(c) ? c[k as number] : isObj(c) ? c[k as string] : undefined), root);

/** A contour a probe can vary: a weathermap contour entry, or an isoband layer with a qid. */
export interface ContourTarget {
  /** shown as the group of its suggestions (the mark of the drawn contour) */
  group: string;
  /** the mark of the contour's isobands in the page */
  mark: string;
  kind: "weathermap" | "layer";
  /** the block's or the layer's qid (the substitution key's start) */
  qid: string;
  /** the contour entry's index (weathermap) */
  index?: number;
  path: (string | number)[];
  parameter?: string;
  /** the entry or layer as resolved (includes expanded) */
  resolved: Obj;
}

/** The contours of a product that probes can vary (the resolved product: the same paths, includes expanded). */
export function contourTargets(root: JsonValue, resolved: JsonValue | undefined): ContourTarget[] {
  const out: ContourTarget[] = [];
  const walk = (o: JsonValue | undefined, path: (string | number)[]) => {
    if (Array.isArray(o)) { o.forEach((x, i) => walk(x, [...path, i])); return; }
    if (!isObj(o)) return;
    const qid = typeof o.qid === "string" ? o.qid : undefined;
    const r = resolved !== undefined ? valueAt(resolved, path) : undefined;
    if (qid && o.layer_type === "weathermap" && Array.isArray(o.contours) && isObj(r) && Array.isArray(r.contours))
      o.contours.forEach((c, i) => {
        const rc = (r.contours as JsonValue[])[i];
        if (!isObj(c) || !isObj(rc) || !Array.isArray(rc.isobands)) return;
        const part = typeof c.qid === "string" ? c.qid : `contour${i + 1}`;
        out.push({ group: `${qid}.${part}`, mark: `${qid}.${part}.isobands`, kind: "weathermap", qid, index: i, path: [...path, "contours", i],
          ...(typeof c.parameter === "string" ? { parameter: c.parameter } : {}), resolved: rc });
      });
    if (qid && o.layer_type === "isoband" && isObj(r) && Array.isArray(r.isobands))
      out.push({ group: qid, mark: qid, kind: "layer", qid, path, ...(typeof o.parameter === "string" ? { parameter: o.parameter } : {}), resolved: r });
    for (const k of ["views", "layers"]) walk(o[k], [...path, k]);
  };
  walk(root, []);
  return out;
}

/** The substitutions that draw the target as `change` makes it (members to set; undefined removes). */
export function substitutionsFor(t: ContourTarget, resolved: JsonValue, change: Obj): Obj {
  const apply = (o: Obj): Obj => {
    const n: Obj = { ...o };
    for (const [k, v] of Object.entries(change)) if (v === undefined || v === null) delete n[k]; else n[k] = v;
    return n;
  };
  if (t.kind === "weathermap") {
    const block = valueAt(resolved, t.path.slice(0, -2));
    const list = isObj(block) && Array.isArray(block.contours) ? block.contours : [];
    return { [`${t.qid}.contours`]: list.map((c, i) => (i === t.index && isObj(c) ? apply(c) : c)) };
  }
  const out: Obj = {};
  for (const [k, v] of Object.entries(change)) out[`${t.qid}.${k}`] = v ?? null;
  return out;
}

/** The area (page units²) of each class of the contours drawn under `mark` (paths, or uses of paths in defs). */
export function classAreas(svgText: string, mark?: string): Map<string, number> {
  const doc = new DOMParser().parseFromString(svgText, "image/svg+xml");
  const scope = mark ? [...doc.querySelectorAll("[data-qid]")].find((e) => e.getAttribute("data-qid") === mark) ?? doc.documentElement : doc.documentElement;
  const out = new Map<string, number>();
  for (const el of scope.querySelectorAll("[class]")) {
    const tag = el.tagName.toLowerCase();
    let d: string | null = null;
    if (tag === "path") d = el.getAttribute("d");
    else if (tag === "use") {
      const href = el.getAttribute("href") ?? el.getAttribute("xlink:href");
      const p = href?.startsWith("#") ? doc.getElementById(href.slice(1)) : null;
      if (p?.tagName.toLowerCase() === "path") d = p.getAttribute("d");
    }
    if (!d) continue;
    // holes run the other way: the signed areas of the rings sum to the filled area
    let signed = 0;
    for (const r of pathRings(d)) {
      if (!r.closed) continue;
      const p = r.points;
      let s = 0;
      for (let k = 0; k < p.length; k++) { const a = p[k]!, b = p[(k + 1) % p.length]!; s += a[0] * b[1] - b[0] * a[1]; }
      signed += s / 2;
    }
    const cls = el.getAttribute("class")!.split(/\s+/)[0]!;
    out.set(cls, (out.get(cls) ?? 0) + Math.abs(signed));
  }
  return out;
}

interface Band { lo?: number; hi?: number; cls?: string }
const bandsOf = (o: Obj): Band[] => (Array.isArray(o.isobands) ? o.isobands : []).flatMap((b) => {
  if (!isObj(b)) return [];
  const a = isObj(b.attributes) && typeof b.attributes.class === "string" ? b.attributes.class : undefined;
  const lo = typeof b.lolimit === "number" ? b.lolimit : undefined, hi = typeof b.hilimit === "number" ? b.hilimit : undefined;
  return [{ ...(lo !== undefined ? { lo } : {}), ...(hi !== undefined ? { hi } : {}), ...(a ? { cls: a } : {}) }];
});
const fmt = (x: number) => String(Number(x.toPrecision(4)));
const pct = (x: number) => `${(x * 100).toFixed(x < 0.1 ? 1 : 0)} %`;

/** The 40 narrow test bands of a coverage probe and their range: the scale's limits widened by half their span. */
export function coverageBands(t: ContourTarget): { bands: JsonValue[]; lo: number; step: number } | undefined {
  const lim = bandsOf(t.resolved).flatMap((b) => [b.lo, b.hi]).filter((x): x is number => x !== undefined);
  if (lim.length < 2) return undefined;
  const min = Math.min(...lim), max = Math.max(...lim);
  const span = max - min || 1;
  const lo = min - span / 2, step = (span * 2) / 40;
  return { lo, step, bands: Array.from({ length: 40 }, (_, k) => ({ lolimit: Number((lo + k * step).toPrecision(10)), hilimit: Number((lo + (k + 1) * step).toPrecision(10)), attributes: { class: `slayer_probe_${k}`, fill: "#000" } })) };
}

/** Coverage findings: how much of the map falls outside the scale's closed limits, and where it concentrates. */
export function coverageFindings(t: ContourTarget, areas: Map<string, number>, probe: { lo: number; step: number }): EditorSuggestion[] {
  const share = Array.from({ length: 40 }, (_, k) => areas.get(`slayer_probe_${k}`) ?? 0);
  const total = share.reduce((a, b) => a + b, 0);
  const out: EditorSuggestion[] = [];
  const base = { group: t.group, path: t.path, basis: "computed" as const };
  if (!(total > 0)) {
    out.push({ ...base, id: `coverage:${t.group}:none`, kind: "coverage", title: "No data in the test range", detail: "The probe drew nothing: the data may be outside the scale's range, or missing at this time." });
    return out;
  }
  const bands = bandsOf(t.resolved);
  const closed = bands.flatMap((b) => [b.lo, b.hi]).filter((x): x is number => x !== undefined);
  const min = Math.min(...closed), max = Math.max(...closed);
  const mid = (k: number) => probe.lo + (k + 0.5) * probe.step;
  const below = share.reduce((a, s, k) => a + (mid(k) < min ? s : 0), 0) / total;
  const above = share.reduce((a, s, k) => a + (mid(k) > max ? s : 0), 0) / total;
  const unit = t.parameter ? ` (${t.parameter})` : "";
  const openLo = bands.some((b) => b.lo === undefined), openHi = bands.some((b) => b.hi === undefined);
  if (below >= 0.05) out.push({ ...base, id: `coverage:${t.group}:below`, kind: "coverage", title: `${pct(below)} of the map is below ${fmt(min)}${unit}`,
    detail: openLo ? "It is all drawn in the open bottom band: bands below the limits would show it." : "It is not drawn at all: the scale has no band there. Extend the scale downwards." });
  if (above >= 0.05) out.push({ ...base, id: `coverage:${t.group}:above`, kind: "coverage", title: `${pct(above)} of the map is above ${fmt(max)}${unit}`,
    detail: openHi ? "It is all drawn in the open top band: bands above the limits would show it." : "It is not drawn at all: the scale has no band there. Extend the scale upwards." });
  // concentration in the scale's own bands
  const inBand = bands.filter((b) => b.lo !== undefined && b.hi !== undefined).map((b) => ({ b, s: share.reduce((a, x, k) => a + (mid(k) >= b.lo! && mid(k) < b.hi! ? x : 0), 0) / total }))
    .sort((a, b) => b.s - a.s);
  if (inBand.length >= 5) {
    // the fewest bands that hold 60 % of the area: a few of many means one or two colours over most of the map
    const top: typeof inBand = [];
    let s = 0;
    for (const x of inBand) { if (s >= 0.6 || x.s <= 0) break; top.push(x); s += x.s; }
    if (s >= 0.6 && top.length <= Math.max(1, Math.floor(inBand.length * 0.2))) {
      const lo = Math.min(...top.map((x) => x.b.lo!)), hi = Math.max(...top.map((x) => x.b.hi!));
      out.push({ ...base, id: `coverage:${t.group}:dense`, kind: "coverage", title: `${pct(s)} of the map is in ${top.length} of ${inBand.length} bands (${fmt(lo)}…${fmt(hi)})`,
        detail: "Most of the map has one or two colours: Densify in the colour scale splits those bands." });
    }
  }
  if (out.length === 0) out.push({ ...base, id: `coverage:${t.group}:ok`, kind: "coverage", title: "The scale covers the data", detail: `Less than 5 % of the map is outside ${fmt(min)}…${fmt(max)}, and the area is spread over the bands.` });
  return out;
}

/** Lost extremes: the scale's bands that shrink by more than half (or vanish) with the smoother. */
export function extremesFindings(t: ContourTarget, smoothed: Map<string, number>, raw: Map<string, number>): EditorSuggestion[] {
  const total = [...raw.values()].reduce((a, b) => a + b, 0);
  const base = { group: t.group, path: t.path, basis: "computed" as const };
  if (!(total > 0)) return [];
  const lost: string[] = [];
  for (const b of bandsOf(t.resolved)) {
    if (!b.cls) continue;
    const r = raw.get(b.cls) ?? 0, s = smoothed.get(b.cls) ?? 0;
    if (r / total < 0.002 || s >= r * 0.5) continue;
    lost.push(`${b.lo !== undefined ? fmt(b.lo) : "−∞"}…${b.hi !== undefined ? fmt(b.hi) : "∞"}: ${pct(r / total)} → ${pct(s / total)}`);
  }
  if (lost.length === 0) return [{ ...base, id: `extremes:${t.group}:ok`, kind: "extremes", title: "The smoother keeps the extremes", detail: "No band shrinks to less than half of its unsmoothed area." }];
  return [{ ...base, id: `extremes:${t.group}`, kind: "extremes", title: `The smoother removes ${lost.length} band${lost.length > 1 ? "s" : ""} (small cores or maxima)`,
    detail: `${lost.slice(0, 4).join("; ")}${lost.length > 4 ? "; …" : ""}. A smaller radius, or Savitzky-Golay, keeps them better.` }];
}

/** The jaggedness of the target's contours in a probe drawn at another size. */
export function sizeFindings(t: ContourTarget, svgText: string, factor: number): EditorSuggestion[] {
  const doc = new DOMParser().parseFromString(svgText, "image/svg+xml");
  const m = [...doc.querySelectorAll("[data-qid]")].find((e) => e.getAttribute("data-qid") === t.mark);
  if (!m) return [];
  const ds: string[] = [...m.querySelectorAll("path")].map((p) => p.getAttribute("d") ?? "");
  for (const u of m.querySelectorAll("use")) {
    const href = u.getAttribute("href") ?? u.getAttribute("xlink:href");
    const p = href?.startsWith("#") ? doc.getElementById(href.slice(1)) : null;
    if (p?.tagName.toLowerCase() === "path") ds.push(p.getAttribute("d") ?? "");
  }
  const rings: Ring[] = ds.flatMap((d) => pathRings(d));
  const j = jaggedness(rings);
  const base = { group: t.group, path: t.path, basis: "computed" as const };
  return j.rings > 0 && j.ratio >= LAYOUT_THRESHOLDS.jaggedRatio
    ? [{ ...base, id: `size:${t.group}`, kind: "size", title: `Jagged at ${factor} × the size`, detail: `Drawn ${factor} times larger the contours are ${((j.ratio - 1) * 100).toFixed(0)} % longer than when averaged: the smoothing is too light for a bigger print. The Bezier filter or a grid smoother sized for that scale helps.` }]
    : [{ ...base, id: `size:${t.group}:ok`, kind: "size", title: `Smooth at ${factor} × the size`, detail: "The contours stay smooth when the map is drawn larger." }];
}
