// Smoothing of isoband / isoline / isolabel layers: the settings of the three stages with where they
// are written, the rules across settings that the schema cannot express, presets, and the edits that
// change a stage.
//
//   1. grid: `smoother` (Smoother.cpp; applied by the contour engine's smooth_grid) and `sampling`
//   2. cells: `subdivide`, `subdivide_min_cell_pixels` (bilinear cell subdivision in trax)
//   3. contours: `filter` (IsolineFilter.cpp, a low-pass filter of the contour geometry)
//
// The rules follow the code, not only the reference:
// - contour/Engine.cpp smooth_grid: the trax smoother (`method`) is used only when it is active
//   (trax/SmoothOptions.h active(): box, median and morphology need radius > 0 and passes > 0);
//   otherwise `size` / `degree` run a Savitzky-Golay filter (size clamped to 1..6, degree to 1..5).
// - `method: "savitzky-golay"` is active with radius > 0 and degree > 0 (radius is the window
//   half-width, like size). WMS plugin versions before the fix of Smoother.cpp did not pass `degree`
//   to the trax options and never smoothed with it; `size` / `degree` work in every version.
// - GridQueryTools.cpp add_trax_smoother_attributes sends only box, median and morphology to the
//   grid engine, and grid-content ignores size / degree: no Savitzky-Golay for grid engine data.
// - Grid engine data: sampling and subdivide_min_cell_pixels are not applied, and subdivide only
//   for function and metric level parameters (GridQueryTools.cpp, grid-files Message*.cpp).
// - IsolineFilter.cpp: a type without a radius, a radius without a type, or zero iterations filter
//   nothing; lambda and mu are used only by taubin, which requires 0 < lambda < 1 and mu < -lambda.
// - Sampling.cpp getResolution: nothing without resolution or relativeresolution; resolution wins over
//   relativeresolution; minresolution <= resolution < maxresolution must be possible.

import type { Issue, JsonPath, JsonValue, Origin } from "../types.js";
import type { JsonEdit } from "../jsondoc/edit.js";
import { toJson, type RNode, type RObject } from "../resolve/rnode.js";
import { issueAt } from "../util/issues.js";

/** The settings of the stages, in pipeline order. */
export const SMOOTHING_SETTINGS = ["smoother", "sampling", "subdivide", "subdivide_min_cell_pixels", "filter"] as const;
export type SmoothingSetting = (typeof SMOOTHING_SETTINGS)[number];

/** Layer types the panel serves: those that read all of SMOOTHING_SETTINGS. */
export const SMOOTHING_LAYER_TYPES = new Set(["isoband", "isoline", "isolabel"]);

export interface SmoothingValue {
  value: JsonValue;
  origin: Origin;
}

export interface Smoothing {
  layerType: string;
  /** where the layer object is written: a new setting is added there */
  layerOrigin: Origin;
  settings: Partial<Record<SmoothingSetting, SmoothingValue>>;
}

const isObj = (n: RNode | undefined): n is RObject => n?.kind === "object";
const str = (n: RNode | undefined): string | undefined => (n?.kind === "scalar" && typeof n.value === "string" ? n.value : undefined);
const num = (n: RNode | undefined): number | undefined => {
  if (n?.kind !== "scalar") return undefined;
  if (typeof n.value === "number") return n.value;
  if (typeof n.value === "string" && n.value.trim() !== "" && Number.isFinite(Number(n.value))) return Number(n.value);
  return undefined;
};

/** The smoothing settings of a resolved layer object; undefined for other layer types. */
export function readSmoothing(layer: RNode): Smoothing | undefined {
  if (!isObj(layer)) return undefined;
  const type = str(layer.entries.get("layer_type"));
  if (type === undefined || !SMOOTHING_LAYER_TYPES.has(type)) return undefined;
  const settings: Smoothing["settings"] = {};
  for (const k of SMOOTHING_SETTINGS) {
    const n = layer.entries.get(k);
    if (n !== undefined) settings[k] = { value: toJson(n), origin: n.origin };
  }
  return { layerType: type, layerOrigin: layer.origin, settings };
}

/** Where the data comes from, as far as the smoothing rules care. */
export interface SmoothingContext {
  /** the layer's `source`, inherited from its view and product ("grid", "querydata"...) */
  source?: string;
}

const SAVITZKY_GOLAY = new Set(["savitzky-golay", "savitzkygolay", "savgol"]);
const RADIUS_METHODS = new Set(["box", "median", "morphology", "morphological"]);

/** Rules across the members of the smoothing settings of one layer (the per-member checks are the schema's). */
export function checkSmoothing(layer: RNode, ctx: SmoothingContext = {}): Issue[] {
  if (!isObj(layer)) return [];
  const type = str(layer.entries.get("layer_type"));
  if (type === undefined || !SMOOTHING_LAYER_TYPES.has(type)) return [];
  const out: Issue[] = [];
  const add = (severity: Issue["severity"], c: Pick<Issue, "code">, message: string, at: RNode) => out.push({ severity, code: c.code, message, ...issueAt(at) });

  const smoother = layer.entries.get("smoother");
  if (isObj(smoother)) {
    const e = smoother.entries;
    const method = str(e.get("method"));
    const radius = num(e.get("radius")) ?? 0;
    const passes = num(e.get("passes")) ?? 3;
    const size = e.get("size");
    const degree = e.get("degree");
    const legacy = size !== undefined || degree !== undefined;
    const sg = method !== undefined && SAVITZKY_GOLAY.has(method);
    const d0 = num(degree) ?? 0;
    const active = method !== undefined && ((RADIUS_METHODS.has(method) && radius > 0 && passes > 0) || (sg && radius > 0 && d0 > 0));
    if (sg && !active)
      add("warning", { code: "smoothing-no-effect" }, `method "${method}" needs a radius (the window half-width, 1..6) and a degree (1..5)${size !== undefined ? "; size and degree run instead" : ""}`, e.get("method")!);
    else if (sg)
      add("info", { code: "smoothing-no-effect" }, `method "${method}" smooths only with WMS plugin versions that pass degree to the smoother; size and degree work in every version`, e.get("method")!);
    else if (method !== undefined && RADIUS_METHODS.has(method) && !active)
      add("warning", { code: "smoothing-no-effect" }, `method "${method}" does nothing with ${radius <= 0 ? "radius 0 (the default); give a radius in grid cells" : "passes 0"}${legacy ? "; size and degree run instead" : ""}`, e.get(radius <= 0 ? "method" : "passes")!);
    if (active && size !== undefined)
      add("warning", { code: "smoothing-no-effect" }, `size is ignored: method "${method}" takes precedence`, size);
    else if (active && !sg && degree !== undefined)
      add("warning", { code: "smoothing-no-effect" }, `degree is ignored: method "${method}" takes precedence`, degree);
    const m = e.get("morphology");
    if (m !== undefined && method !== "morphology" && method !== "morphological")
      add("warning", { code: "smoothing-no-effect" }, "morphology is used only with method \"morphology\"", m);
    if (sg)
      for (const k of ["passes", "boundary", "preserve_missing"]) {
        const n = e.get(k);
        if (n !== undefined) add("warning", { code: "smoothing-no-effect" }, `${k} is not used by Savitzky-Golay`, n);
      }
    if (method === undefined)
      for (const k of ["radius", "passes", "boundary", "preserve_missing"]) {
        const n = e.get(k);
        if (n !== undefined) add("warning", { code: "smoothing-no-effect" }, `${k} is used only with a method; size and degree ignore it`, n);
      }
    const s = num(size);
    if (sg && active && (radius < 1 || radius > 6)) add("warning", { code: "smoothing-no-effect" }, `radius ${radius} is clamped to 1..6 for Savitzky-Golay`, e.get("radius")!);
    if (s !== undefined && !active && (s < 1 || s > 6)) add("warning", { code: "smoothing-no-effect" }, `size ${s} is clamped to 1..6 (the window half-width)`, size!);
    const d = num(degree);
    if (d !== undefined && (!active || sg) && (d < 1 || d > 5)) add("warning", { code: "smoothing-no-effect" }, `degree ${d} is clamped to 1..5`, degree!);
    if (ctx.source === "grid") {
      if (sg || (legacy && !active)) add("warning", { code: "smoothing-grid" }, "Savitzky-Golay is not applied to grid engine data", (sg ? e.get("method") : size ?? degree)!);
      else if (active) add("info", { code: "smoothing-grid" }, "with grid engine data the grid engine applies this smoother only to function and metric level parameters; other parameters are contoured unsmoothed", e.get("method")!);
    }
  }

  const sampling = layer.entries.get("sampling");
  if (sampling !== undefined && ctx.source === "grid")
    add("warning", { code: "smoothing-grid" }, "sampling is not applied to grid engine data", sampling);
  if (isObj(sampling)) {
    const e = sampling.entries;
    if (e.get("resolution") === undefined && e.get("relativeresolution") === undefined)
      add("warning", { code: "smoothing-no-effect" }, "sampling needs resolution or relativeresolution", sampling);
    else if (e.get("resolution") !== undefined && e.get("relativeresolution") !== undefined)
      add("warning", { code: "smoothing-no-effect" }, "relativeresolution is ignored: resolution wins", e.get("relativeresolution")!);
    const lo = num(e.get("minresolution"));
    const hi = num(e.get("maxresolution"));
    if (lo !== undefined && hi !== undefined && lo >= hi)
      add("warning", { code: "smoothing-no-effect" }, `sampling never applies: minresolution ${lo} must be below maxresolution ${hi}`, e.get("minresolution")!);
  }

  const sub = layer.entries.get("subdivide");
  if (num(sub) === 1) add("info", { code: "smoothing-no-effect" }, "subdivide 1 does nothing; use 2..10 or 0", sub!);
  if (ctx.source === "grid") {
    // grid-files Message.cpp / MessageProcessing.cpp contour ordinary parameters with subdivide 0;
    // only grid-content's function and metric level path passes contour.subdivide on
    if ((num(sub) ?? 0) > 1)
      add("info", { code: "smoothing-grid" }, "with grid engine data subdivide applies only to function and metric level parameters", sub!);
    const minpx = layer.entries.get("subdivide_min_cell_pixels");
    if (minpx !== undefined) add("info", { code: "smoothing-grid" }, "subdivide_min_cell_pixels is not applied to grid engine data", minpx);
  }

  const filter = layer.entries.get("filter");
  if (isObj(filter)) {
    const e = filter.entries;
    const ftype = str(e.get("type")) ?? "none";
    const radius = num(e.get("radius")) ?? 0;
    const iterations = num(e.get("iterations")) ?? 1;
    if (ftype === "none" && radius > 0) add("warning", { code: "smoothing-no-effect" }, "a filter radius without a type filters nothing; give type (gaussian or taubin are usual)", e.get("radius")!);
    if (ftype !== "none" && radius <= 0) add("warning", { code: "smoothing-no-effect" }, `filter type "${ftype}" does nothing with radius 0; give a radius in pixels (10-30 is usual)`, e.get("type")!);
    if (ftype !== "none" && radius > 0 && iterations <= 0) add("warning", { code: "smoothing-no-effect" }, "iterations 0 disables the filter", e.get("iterations")!);
    if (ftype !== "taubin")
      for (const k of ["lambda", "mu"]) {
        const n = e.get(k);
        if (n !== undefined) add("warning", { code: "smoothing-no-effect" }, `${k} is used only with type "taubin"`, n);
      }
    else {
      const lambda = num(e.get("lambda")) ?? 0.5;
      const mu = num(e.get("mu")) ?? -0.53;
      if (lambda <= 0 || lambda >= 1) add("error", { code: "schema-value" }, `taubin lambda ${lambda} must be in the open interval (0,1); the server rejects it`, e.get("lambda") ?? filter);
      else if (mu >= -lambda) add("error", { code: "schema-value" }, `taubin mu ${mu} must be negative with |mu| > lambda (${lambda}); the server rejects it`, e.get("mu") ?? filter);
    }
  }
  return out;
}

/** A ready-made value of one setting. */
export interface SmoothingPreset {
  setting: SmoothingSetting;
  name: string;
  doc: string;
  value: JsonValue;
}

/** Starting points from the reference's advice, to adjust in the panel. */
export const SMOOTHING_PRESETS: SmoothingPreset[] = [
  { setting: "smoother", name: "Box", doc: "Separable box blur; 3 passes approximate a Gaussian. Cheap, but attenuates extrema.", value: { method: "box", radius: 2, passes: 3 } },
  { setting: "smoother", name: "Median", doc: "Removes spikes of either sign and keeps step edges sharp; never invents values.", value: { method: "median", radius: 1, passes: 1 } },
  { setting: "smoother", name: "Morphology", doc: "Opening and closing: removes small features while keeping the value of larger ones.", value: { method: "morphology", radius: 2, passes: 1, morphology: "openclose" } },
  { setting: "smoother", name: "Savitzky-Golay", doc: "Local polynomial fit: keeps fine structure and extrema best, at the highest cost.", value: { size: 2, degree: 2 } },
  { setting: "subdivide", name: "Subdivide 4", doc: "Bilinear level curves inside cells; rounder isobands where cells are large on screen.", value: 4 },
  { setting: "filter", name: "Gaussian", doc: "Plain smoothing of the contours; shrinks narrow features.", value: { type: "gaussian", radius: 10, iterations: 2 } },
  { setting: "filter", name: "Taubin", doc: "Smooths while preserving feature sizes.", value: { type: "taubin", radius: 10, iterations: 2 } },
  { setting: "filter", name: "Bezier", doc: "Cubic Bezier curves through the contours (SVG and PNG output).", value: { bezier: 5 } },
];

/** Where an edit of one setting is written, or why it cannot be. */
export type SmoothingTarget =
  | { ok: true; file: string; path: JsonPath; exists: boolean; current?: JsonValue; via?: Origin["via"] }
  | { ok: false; reason: string };

/** The file and path an edit of `setting` writes: where it is written now, else the layer object. */
export function smoothingTarget(s: Smoothing, setting: SmoothingSetting): SmoothingTarget {
  const cur = s.settings[setting];
  if (cur !== undefined) {
    if (cur.origin.via === "substitution") return { ok: false, reason: `${setting} is set by the variant; edit it in the variant` };
    return { ok: true, file: cur.origin.file, path: cur.origin.path, exists: true, current: cur.value, ...(cur.origin.via !== undefined ? { via: cur.origin.via } : {}) };
  }
  if (s.layerOrigin.via === "substitution") return { ok: false, reason: "This layer is set by the variant; edit it in the variant" };
  return { ok: true, file: s.layerOrigin.file, path: [...s.layerOrigin.path, setting], exists: false, ...(s.layerOrigin.via !== undefined ? { via: s.layerOrigin.via } : {}) };
}

const isPlain = (v: JsonValue | undefined): v is Record<string, JsonValue> => v !== null && typeof v === "object" && !Array.isArray(v);

/**
 * The edits of the target's file that change the setting to `value` (undefined: remove it). An object
 * replacing an object is edited member by member, so untouched members keep their text.
 */
export function smoothingEdits(t: Extract<SmoothingTarget, { ok: true }>, value: JsonValue | undefined): JsonEdit[] {
  if (value === undefined) return t.exists ? [{ op: "remove", path: t.path }] : [];
  if (t.exists && isPlain(t.current) && isPlain(value)) {
    const edits: JsonEdit[] = [];
    for (const k of Object.keys(t.current)) if (!(k in value)) edits.push({ op: "remove", path: [...t.path, k] });
    for (const [k, v] of Object.entries(value))
      if (JSON.stringify(t.current[k]) !== JSON.stringify(v)) edits.push({ op: "set", path: [...t.path, k], value: v });
    return edits;
  }
  if (t.exists && JSON.stringify(t.current) === JSON.stringify(value)) return [];
  return [{ op: "set", path: t.path, value }];
}
