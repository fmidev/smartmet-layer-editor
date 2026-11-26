// Editor suggestions, part C: rules from the knowledge base (knowledge.json, a copy of the WMS
// docs/editor/suggestions-knowledge.json; design docs/superpowers/specs/2026-11-26-editor-suggestions-design.md
// of the WMS plugin). No measurements: the product file is read as written. Every suggestion states its basis
// and carries the edits of the product file that would apply it; nothing is applied here.

import type { JsonEdit } from "../jsondoc/edit.js";
import type { JsonPath, JsonValue } from "../types.js";
import knowledge from "./knowledge.json" with { type: "json" };

type Obj = { [k: string]: JsonValue };
const isObj = (v: JsonValue | undefined): v is Obj => typeof v === "object" && v !== null && !Array.isArray(v);

/** Why a suggestion is made: reproduces the printed (qdpress/shape2ps) look, what the products use, derived, or a rule of thumb. */
export type SuggestionBasis = "printed style" | "convention" | "computed" | "heuristic";

/** One editor suggestion. `edits` are JSON edits of the product file; none: advice only. */
export interface EditorSuggestion {
  /** stable identity (for dismissal) */
  id: string;
  /** what was checked: smoothing, isoline-interval, overlap, overflow, jagged, speckles, ... */
  kind: string;
  /** the layer or block it is about, as shown (qid, else the layer type and position) */
  group: string;
  qid?: string;
  /** the object in the product file the suggestion is about */
  path?: JsonPath;
  title: string;
  detail?: string;
  basis: SuggestionBasis;
  evidence?: string;
  /** a measurement of text with the browser's fallback fonts, not the server's */
  approximate?: boolean;
  edits?: JsonEdit[];
  /** the undo label of the edits */
  editLabel?: string;
}

export type ParameterClass = "temperature" | "pressure" | "precipitation_sum";

interface Advice { when: string; value: JsonValue; basis: string; evidence?: string }
interface ClassEntry { parameters: string[]; smoothing: Advice[]; isolines?: { interval: number[]; basis: string; evidence?: string }; isobands?: { band_width: number; edge_at: number; basis: string; evidence?: string } }
const CLASSES = knowledge.parameter_classes as unknown as Record<string, ClassEntry>;
const RULE = knowledge.rules["rule:9.8"];

/** The knowledge base's thresholds. */
export const SUGGESTION_THRESHOLDS = {
  colourDifference: knowledge.thresholds.colour_difference_min_ciede2000,
  speckleArea: knowledge.thresholds.speckle_area_px2,
};

/** The parameter class of a parameter name (the knowledge base lists), else undefined. */
export function parameterClass(parameter: JsonValue | undefined): ParameterClass | undefined {
  if (typeof parameter !== "string") return undefined;
  const name = parameter.trim();
  for (const c of ["temperature", "pressure", "precipitation_sum"] as const) if (CLASSES[c]?.parameters.includes(name)) return c;
  if (/^Precipitation\d+(h|d|Days)$/i.test(name)) return "precipitation_sum";
  return undefined;
}

/** The class's isoline intervals (first is preferred) and the isoband convention, if any. */
export function classConventions(c: ParameterClass): { intervals?: number[]; bandWidth?: number; edgeAt?: number; evidence?: string } {
  const e = CLASSES[c];
  return {
    ...(e?.isolines ? { intervals: e.isolines.interval } : {}),
    ...(e?.isobands ? { bandWidth: e.isobands.band_width, edgeAt: e.isobands.edge_at, evidence: e.isobands.evidence } : {}),
  };
}

// ---------------------------------------------------------------------------------------------
// rule 9.8: a box grid smoother matching shape2ps PseudoGaussian(f, a)

/** The per-axis variance (px²) of PseudoGaussian(factor f, radius a px): ½ ∫₀ᵃ r³w dr / ∫₀ᵃ r w dr, w = a²/(a²+(fr)²). */
export function pseudoGaussianVariance(factor: number, radiusPx: number): number {
  const f2 = factor * factor;
  const l = Math.log(1 + f2);
  return 0.5 * radiusPx * radiusPx * (1 - l / f2) / l;
}

const boxVariance = (radius: number, passes: number) => passes * ((2 * radius + 1) ** 2 - 1) / 12;

/**
 * Rule 9.8 (press-layers.md): the box smoother {radius, passes} whose variance in cells² matches the
 * PseudoGaussian's for grid cells of `cellPx` output pixels; undefined when the target is below 0.5 cells².
 */
export function rule98(cellPx: number, factor = RULE.default_pseudogaussian.factor, radiusPx = RULE.default_pseudogaussian.radius_px): { radius: number; passes: number } | undefined {
  if (!(cellPx > 0)) return undefined;
  const target = pseudoGaussianVariance(factor, radiusPx) / (cellPx * cellPx);
  if (target < 0.5) return undefined;
  let best: { radius: number; passes: number; err: number } | undefined;
  for (let passes = 2; passes <= 4; passes++) {
    const r = Math.max(1, Math.round((Math.sqrt(12 * target / passes + 1) - 1) / 2));
    const err = Math.abs(boxVariance(r, passes) - target) / target;
    if (err <= 0.15) return { radius: r, passes };
    if (!best || err < best.err) best = { radius: r, passes, err };
  }
  return best && { radius: best.radius, passes: best.passes };
}

const CELLS = (knowledge as unknown as { producer_cells?: Record<string, { cell_m?: number; grid?: string } | string> }).producer_cells ?? {};

/** Grid cell sizes of the producers (knowledge base producer_cells, from qdinfo dx), metres. */
export const KNOWN_GRID_CELLS_M: Record<string, number> = Object.fromEntries(Object.entries(CELLS)
  .flatMap(([k, v]) => (typeof v === "object" && typeof v.cell_m === "number" ? [[k, v.cell_m]] : [])));

/** The grid cell of a producer; approximate for a lat-lon grid (the cell size varies with latitude). */
export function gridCellOf(producer: string | undefined): { cellM: number; approximate: boolean } | undefined {
  const v = producer === undefined ? undefined : CELLS[producer];
  return typeof v === "object" && typeof v.cell_m === "number" ? { cellM: v.cell_m, approximate: v.grid === "latlon" } : undefined;
}

const GEOGRAPHIC = /^(EPSG:4326|WGS84|CRS:84|EPSG:4258)$|\+proj=(longlat|latlong)/i;

/**
 * Metres per output pixel of a projection object {crs, bboxcrs, x1, y1, x2, y2, xsize}: bounds in metres
 * of a projected bbox CRS, or in degrees of a geographic one (scaled at the mid latitude). Undefined when
 * the object does not tell.
 */
export function metresPerPixel(projection: JsonValue | undefined, xsize?: number): number | undefined {
  if (!isObj(projection)) return undefined;
  const p = projection;
  const n = (k: string) => (typeof p[k] === "number" ? p[k] as number : undefined);
  const x1 = n("x1"), x2 = n("x2"), y1 = n("y1"), y2 = n("y2");
  const width = xsize ?? n("xsize");
  if (x1 === undefined || x2 === undefined || !width || !(x2 > x1)) return undefined;
  const crs = typeof p.bboxcrs === "string" ? p.bboxcrs : typeof p.crs === "string" ? p.crs : undefined;
  if (crs === undefined) return undefined;
  if (GEOGRAPHIC.test(crs)) {
    if (y1 === undefined || y2 === undefined) return undefined;
    return (x2 - x1) * 111320 * Math.cos(((y1 + y2) / 2) * Math.PI / 180) / width;
  }
  return (x2 - x1) / width;
}

// ---------------------------------------------------------------------------------------------
// the rules

/** What the rules know besides the product: the customer's area presets (press). */
export interface RuleContext {
  areas?: { name: string; cellM?: number; geographic?: boolean; /** grid.producer of the preset: the grid its cell size is of */ gridProducer?: string }[];
}

const BEZIER = { bezier: { accuracy: 2, maxdepth: 8 } };
const advice = (c: ParameterClass, pal: boolean): Advice | undefined => {
  const list = CLASSES[c]?.smoothing ?? [];
  if (c === "precipitation_sum") return list[0];
  return list.find((a) => (pal ? /pal grid/.test(a.when) : !/pal grid/.test(a.when)));
};
const isPal = (producer: string | undefined) => producer !== undefined && /(^|_)pal(_|$)/i.test(producer);
const label = (o: Obj, fallback: string) => (typeof o.qid === "string" && o.qid !== "" ? o.qid : fallback);
const num = (v: JsonValue | undefined) => (typeof v === "number" && Number.isFinite(v) ? v : undefined);

/** The common step of an ascending list of values, if they are evenly spaced. */
function stepOf(values: number[]): number | undefined {
  if (values.length < 2) return undefined;
  const s = [...values].sort((a, b) => a - b);
  const d = s[1]! - s[0]!;
  if (!(d > 0)) return undefined;
  return s.every((v, i) => i === 0 || Math.abs(v - s[i - 1]! - d) < 1e-9) ? d : undefined;
}

/** Isoline entries [{value, ...}] that differ only by value (and a value-named qid): rebuilt with another step. */
function uniformIsolines(list: JsonValue[]): { values: number[]; rest: Obj } | undefined {
  const values: number[] = [];
  let rest: string | undefined;
  for (const e of list) {
    if (!isObj(e) || typeof e.value !== "number") return undefined;
    values.push(e.value);
    const { value: _v, ...r } = e;
    const key = JSON.stringify(r);
    if (rest !== undefined && key !== rest) return undefined;
    rest = key;
  }
  return values.length >= 2 ? { values, rest: JSON.parse(rest!) as Obj } : undefined;
}

/**
 * The C suggestions of a product (the product file's JSON): smoothing that reproduces the printed style for
 * the parameter (isoband and isoline layers, weathermap contours), and the conventional isoline interval.
 */
export function ruleSuggestions(root: JsonValue | undefined, ctx: RuleContext = {}): EditorSuggestion[] {
  const out: EditorSuggestion[] = [];
  const add = (s: Omit<EditorSuggestion, "id">) => out.push({ ...s, id: `${s.kind}:${JSON.stringify(s.path)}:${JSON.stringify(s.edits ?? s.title)}` });

  const walk = (o: Obj, path: JsonPath, inherited: { producer?: string; projection?: JsonValue }, where: string) => {
    const producer = typeof o.producer === "string" ? o.producer : inherited.producer;
    const projection = isObj(o.projection) ? o.projection : inherited.projection;
    const type = typeof o.layer_type === "string" ? o.layer_type : undefined;
    if (type === "isoband" || type === "isoline") layerRules(o, path, type, producer, projection, where);
    if (type === "weathermap" && Array.isArray(o.contours)) weathermapRules(o, path, producer, where);
    for (const key of ["views", "layers"]) {
      const arr = o[key];
      if (Array.isArray(arr)) arr.forEach((c, i) => { if (isObj(c)) walk(c, [...path, key, i], { ...(producer ? { producer } : {}), ...(projection ? { projection } : {}) }, `${key === "views" ? "view" : "layer"} ${i + 1}`); });
    }
  };

  const layerRules = (o: Obj, path: JsonPath, type: string, producer: string | undefined, projection: JsonValue | undefined, where: string) => {
    const c = parameterClass(o.parameter);
    if (!c) return;
    const group = label(o, `${type} ${where}`);
    const qid = typeof o.qid === "string" ? o.qid : undefined;
    const base = { group, ...(qid ? { qid } : {}), path };
    const a = advice(c, isPal(producer));
    if (c === "precipitation_sum") {
      if (o.smoother !== undefined)
        add({ ...base, kind: "smoothing", title: `Remove the grid smoother of ${o.parameter}`, basis: "printed style",
          detail: "Grid smoothing moved precipitation contours away from the printed maps; keep the Bezier filter only.",
          ...(a?.evidence ? { evidence: a.evidence } : {}),
          edits: [{ op: "remove", path: [...path, "smoother"] }, ...(o.filter === undefined ? [{ op: "set", path: [...path, "filter"], value: BEZIER } as JsonEdit] : [])],
          editLabel: `${group}: printed-style smoothing` });
      return;
    }
    if (type === "isoline") intervalRule(o, path, c, base, ["isolines"]);
    if (o.smoother !== undefined || o.filter !== undefined || !a) return;
    const v = isObj(a.value) ? a.value : {};
    const edits: JsonEdit[] = [];
    let detail = "Reproduces the look of the qdpress/shape2ps maps; it is not a claim of accuracy.";
    if (isObj(v.smoother)) {
      const cell = gridCellOf(producer);
      const cellM = cell?.cellM;
      const mpp = metresPerPixel(projection);
      const box = cellM && mpp ? rule98(cellM / mpp) : undefined;
      if (box) {
        edits.push({ op: "set", path: [...path, "smoother"], value: { method: "box", radius: box.radius, passes: box.passes } });
        detail += ` Box smoother of rule 9.8 for ${cellM} m cells at ${mpp!.toFixed(0)} m per pixel${cell?.approximate ? " (a lat-lon grid: the cell size is approximate)" : ""}.`;
      } else detail += " The box grid smoother of rule 9.8 needs the grid cell and the map scale: set it in the Smoothing panel.";
    }
    if (isObj(v.filter)) edits.push({ op: "set", path: [...path, "filter"], value: v.filter });
    add({ ...base, kind: "smoothing", title: `Printed-style smoothing for ${o.parameter}`, detail, basis: "printed style",
      ...(a.evidence ? { evidence: a.evidence } : {}), ...(gridCellOf(producer)?.approximate ? { approximate: true } : {}), edits, editLabel: `${group}: printed-style smoothing` });
  };

  const intervalRule = (o: Obj, path: JsonPath, c: ParameterClass, base: Pick<EditorSuggestion, "group" | "path" | "qid">, key: string[]) => {
    const conv = classConventions(c).intervals;
    if (!conv?.length) return;
    const list = o[key[0]!];
    const want = conv[0]!;
    const what = c === "pressure" ? "hPa" : c === "temperature" ? "°C" : "";
    const title = `Isolines every ${want} ${what}`.trim();
    const evidence = CLASSES[c]?.isolines?.evidence;
    const common = { ...base, kind: "isoline-interval", title, basis: "convention" as const, ...(evidence ? { evidence } : {}) };
    if (isObj(list) && num(list.interval) !== undefined) {
      if (conv.includes(list.interval as number)) return;
      add({ ...common, detail: `The interval is ${list.interval}; ${conv.join(" or ")} is the usual one.`,
        edits: [{ op: "set", path: [...path, key[0]!, "interval"], value: want }], editLabel: `${base.group}: isolines every ${want}` });
      return;
    }
    if (Array.isArray(list)) {
      const u = uniformIsolines(list);
      const step = u ? stepOf(u.values) : undefined;
      if (!u || step === undefined || conv.includes(step)) return;
      const lo = Math.ceil(Math.min(...u.values) / want) * want, hi = Math.floor(Math.max(...u.values) / want) * want;
      const values: JsonValue[] = [];
      for (let v = lo; v <= hi + 1e-9; v += want) values.push({ value: Number(v.toPrecision(12)), ...u.rest });
      if (values.length < 2) return;
      add({ ...common, detail: `The isolines are ${step} apart; ${conv.join(" or ")} is the usual interval.`,
        edits: [{ op: "set", path: [...path, key[0]!], value: values }], editLabel: `${base.group}: isolines every ${want}` });
    }
  };

  const weathermapRules = (block: Obj, path: JsonPath, producer: string | undefined, where: string) => {
    const areaName = typeof block.area === "string" ? block.area : undefined;
    const area = areaName ? ctx.areas?.find((a) => a.name === areaName) : undefined;
    (block.contours as JsonValue[]).forEach((e, i) => {
      if (!isObj(e)) return;
      const c = parameterClass(e.parameter);
      if (!c) return;
      const ep = [...path, "contours", i];
      const prod = typeof e.producer === "string" ? e.producer : producer;
      const group = `${label(block, `weathermap ${where}`)}.${typeof e.qid === "string" ? e.qid : `contour${i + 1}`}`;
      const base = { group, path: ep };
      const sm = e.smoothing;
      const none = sm === undefined || sm === "none";
      const a = advice(c, isPal(prod ?? area?.gridProducer));
      if (c === "precipitation_sum") {
        const smoothed = sm === "shape2ps" || (isObj(sm) && (sm.method === "shape2ps" || sm.smoother !== undefined));
        if (none || smoothed)
          add({ ...base, kind: "smoothing", title: smoothed ? `Bezier only for ${e.parameter}` : `Smooth contours for ${e.parameter}`, basis: "printed style",
            detail: smoothed ? "Grid smoothing moved precipitation contours away from the printed maps." : "The Bezier filter makes the curves smooth without moving them.",
            ...(a?.evidence ? { evidence: a.evidence } : {}),
            edits: [{ op: "set", path: [...ep, "smoothing"], value: { filter: BEZIER } }], editLabel: `${group}: printed-style smoothing` });
        return;
      }
      if (Array.isArray(e.isolines)) intervalRule(e, ep, c, base, ["isolines"]);
      if (!none || !a) return;
      const pal = isPal(prod ?? area?.gridProducer);
      const usable = area?.cellM !== undefined && !area.geographic;
      const value: JsonValue = pal || !usable ? { filter: BEZIER } : "shape2ps";
      add({ ...base, kind: "smoothing", title: `Printed-style smoothing for ${e.parameter}`, basis: "printed style",
        detail: value === "shape2ps" ? `"shape2ps": the box smoother of rule 9.8 from the area's ${area!.cellM} m grid cells and the Bezier filter.`
          : pal ? "shape2ps used no grid smoother on the pal grid: the Bezier filter only."
          : "The area has no grid.cell_m (or is geographic), so the rule 9.8 smoother cannot be sized: the Bezier filter only.",
        ...(a.evidence ? { evidence: a.evidence } : {}),
        edits: [{ op: "set", path: [...ep, "smoothing"], value }], editLabel: `${group}: printed-style smoothing` });
    });
  };

  if (isObj(root)) walk(root, [], {}, "");
  return out;
}

/** A smoothing preset from the knowledge base for one parameter: the value of one setting, with its basis. */
export interface PrintedStylePreset { setting: "smoother" | "filter"; name: string; doc: string; value: JsonValue; basis: SuggestionBasis; evidence?: string }

/**
 * The knowledge base's smoothing for a parameter on a producer's grid: the rule 9.8 box smoother (when the
 * grid cell and the map scale are known) and the Bezier filter, or the Bezier filter alone (pal grid,
 * precipitation). `missing` says what the box smoother needs; empty presets for parameters without advice.
 */
export function printedStylePresets(parameter: string | undefined, producer: string | undefined, opts: { cellM?: number; metresPerPixel?: number } = {}): { presets: PrintedStylePreset[]; missing?: string; parameterClass?: ParameterClass } {
  const c = parameterClass(parameter);
  if (!c) return { presets: [] };
  const a = advice(c, isPal(producer));
  if (!a || !isObj(a.value)) return { presets: [], parameterClass: c };
  const presets: PrintedStylePreset[] = [];
  const basis = a.basis as SuggestionBasis;
  const ev = a.evidence !== undefined ? { evidence: a.evidence } : {};
  let missing: string | undefined;
  if (isObj(a.value.smoother)) {
    const known = gridCellOf(producer);
    const cellM = opts.cellM ?? known?.cellM;
    const mpp = opts.metresPerPixel;
    const box = cellM && mpp ? rule98(cellM / mpp) : undefined;
    if (box) presets.push({ setting: "smoother", name: `Printed style: box R${box.radius} P${box.passes}`, basis, ...ev,
      doc: `Rule 9.8 for ${cellM} m cells at ${mpp!.toFixed(0)} m per pixel (${(cellM! / mpp!).toFixed(2)} px per cell): the shape2ps look.${known?.approximate && opts.cellM === known.cellM ? " The producer's grid is lat-lon: the cell size is approximate." : ""}`, value: { method: "box", radius: box.radius, passes: box.passes } });
    else if (cellM && mpp) missing = `The cells are ${(cellM / mpp).toFixed(1)} px: shape2ps smoothing is below half a cell there, so no grid smoother.`;
    else missing = cellM ? "The metres per pixel of the map" : "The grid cell size of the producer";
  } else if (c === "precipitation_sum") {
    presets.push({ setting: "smoother", name: "Printed style: none", basis, ...ev, doc: "No grid smoother: it moved precipitation contours away from the printed maps (Remove).", value: null });
  }
  if (isObj(a.value.filter)) presets.push({ setting: "filter", name: "Printed style: Bezier", basis, ...ev, doc: "Bezier {accuracy 2, maxdepth 8}: smooth curves without moving them.", value: a.value.filter });
  return { presets, ...(missing ? { missing } : {}), parameterClass: c };
}
