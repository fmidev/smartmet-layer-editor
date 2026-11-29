// Zoom levels of a WMS product: a strip of map boxes around the view, each a factor 2 apart, and which layers the
// plugin draws at each. A layer is drawn when minresolution <= resolution < maxresolution, the resolution being the
// km per pixel of the request: for EPSG:3857 the Mercator box width / image width / 1000. Clicking a level of a layer
// toggles it, moving the limit to between that level and its neighbour.

import type { JsonEdit } from "../jsondoc/edit.js";
import type { JsonPath, JsonValue } from "../types.js";

export type ZoomBox = [number, number, number, number];
export interface ZoomLevel { bbox: ZoomBox; resolution: number; current: boolean }
export interface ZoomLimits { min?: number; max?: number }
export interface ZoomLayer extends ZoomLimits { path: JsonPath; qid?: string; layerType?: string }
export type ZoomToggle = ({ ok: true } & ZoomLimits) | { ok: false; reason: string };

type Obj = { [k: string]: JsonValue };
const isObj = (v: JsonValue | undefined): v is Obj => typeof v === "object" && v !== null && !Array.isArray(v);
const num = (v: JsonValue | undefined) => (typeof v === "number" && Number.isFinite(v) ? v : undefined);

/** km per pixel of a Mercator box drawn `width` pixels wide. */
export const resolutionOf = (b: ZoomBox, width: number): number => (b[2] - b[0]) / width / 1000;

/** `n` boxes around the centre of `b`, coarse to fine, each a factor 2 apart; the middle one is `b`. */
export function zoomStrip(b: ZoomBox, width: number, n = 5): ZoomLevel[] {
  const cx = (b[0] + b[2]) / 2, cy = (b[1] + b[3]) / 2, hw = (b[2] - b[0]) / 2, hh = (b[3] - b[1]) / 2;
  const mid = Math.floor(n / 2);
  return Array.from({ length: n }, (_, i) => {
    const f = 2 ** (mid - i);
    const bbox: ZoomBox = i === mid ? b : [cx - hw * f, cy - hh * f, cx + hw * f, cy + hh * f];
    return { bbox, resolution: resolutionOf(bbox, width), current: i === mid };
  });
}

/** Every layer of the product (nested ones too) with its limits, in document order. */
export function zoomLayers(product: JsonValue): ZoomLayer[] {
  const out: ZoomLayer[] = [];
  const walk = (v: JsonValue | undefined, path: JsonPath) => {
    if (Array.isArray(v)) v.forEach((x, i) => walk(x, [...path, i]));
    else if (isObj(v)) {
      for (const [k, x] of Object.entries(v)) {
        if (k === "layers" && Array.isArray(x)) {
          x.forEach((l, i) => {
            if (!isObj(l)) return;
            const p = [...path, k, i];
            const min = num(l.minresolution), max = num(l.maxresolution);
            out.push({ path: p, ...(typeof l.qid === "string" ? { qid: l.qid } : {}), ...(typeof l.layer_type === "string" ? { layerType: l.layer_type } : {}),
              ...(min !== undefined ? { min } : {}), ...(max !== undefined ? { max } : {}) });
            walk(l, p);
          });
        } else if (k === "views") walk(x, [...path, k]);
      }
    }
  };
  walk(product, []);
  return out;
}

/** Whether the plugin draws a layer with these limits at this resolution. */
export const visibleAt = (l: ZoomLimits, r: number): boolean => (l.min === undefined || r >= l.min) && (l.max === undefined || r < l.max);

/** Two significant digits, kept strictly between lo and hi (else the exact value). */
function tidy(v: number, lo: number, hi: number): number {
  const p = Number(v.toPrecision(2));
  return p > lo && p < hi ? p : Number(v.toPrecision(6));
}
const between = (fine: number, coarse: number) => tidy(Math.sqrt(fine * coarse), fine, coarse);

/**
 * The limits after toggling level `i` of `resolutions` (coarse to fine): the levels drawn must stay one range.
 * A limit beyond the strip is kept while the strip's end on its side stays drawn.
 */
export function toggleZoomLimits(l: ZoomLimits, resolutions: number[], i: number): ZoomToggle {
  const vis = resolutions.map((r) => visibleAt(l, r));
  vis[i] = !vis[i];
  const a = vis.indexOf(true), b = vis.lastIndexOf(true);
  if (a < 0) return { ok: false, reason: "The layer would be hidden at every level: remove it or its limits instead" };
  if (vis.slice(a, b + 1).includes(false)) return { ok: false, reason: "A layer is drawn at one range of zoom levels: hide the coarsest or the finest level drawn first" };
  const n = resolutions.length;
  const max = a > 0 ? between(resolutions[a]!, resolutions[a - 1]!) : l.max !== undefined && l.max > resolutions[0]! ? l.max : undefined;
  const min = b < n - 1 ? between(resolutions[b + 1]!, resolutions[b]!) : l.min !== undefined && l.min <= resolutions[n - 1]! ? l.min : undefined;
  return { ok: true, ...(min !== undefined ? { min } : {}), ...(max !== undefined ? { max } : {}) };
}

/** The edits giving the layer at `path` these limits (an absent limit removed). */
export function zoomLimitEdits(product: JsonValue, path: JsonPath, l: ZoomLimits): JsonEdit[] {
  let layer: JsonValue | undefined = product;
  for (const k of path) layer = Array.isArray(layer) && typeof k === "number" ? layer[k] : isObj(layer) && typeof k === "string" ? layer[k] : undefined;
  const has = (k: string) => isObj(layer) && Object.hasOwn(layer, k);
  const edits: JsonEdit[] = [];
  for (const [k, v] of [["minresolution", l.min], ["maxresolution", l.max]] as const) {
    if (v !== undefined) edits.push({ op: "set", path: [...path, k], value: v });
    else if (has(k)) edits.push({ op: "remove", path: [...path, k] });
  }
  return edits;
}
