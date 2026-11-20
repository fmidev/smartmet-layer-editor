// Settings that the WMS plugin applies on one data path only. With grid engine data the contour
// layers (IsobandLayer.cpp, IsolineLayer.cpp and IsolabelLayer) cannot compute the TFP
// metaparameter; extrapolation, strict, validate and desliver are applied with grid-files and
// grid-content 26.11.20 or later. The smoothing settings are checked by smoothing/smoothing.ts
// (smoothing-grid).

import type { Issue } from "../types.js";
import type { RNode } from "../resolve/rnode.js";
import { issueAt } from "../util/issues.js";

const CONTOUR_LAYERS = new Set(["isoband", "isoline", "isolabel"]);

/**
 * Issues of a layer whose settings depend on the data path: contour layers whose inherited
 * `source` is "grid", and raster layers on querydata (RasterLayer.cpp interpolates querydata
 * bilinearly whatever `interpolation` says).
 */
export function checkGridSupport(layer: RNode, source: string | undefined): Issue[] {
  if (layer.kind !== "object") return [];
  const t = layer.entries.get("layer_type");
  if (t?.kind !== "scalar" || typeof t.value !== "string") return [];
  if (t.value === "raster") return rasterIssues(layer.entries.get("interpolation"), source);
  if (source !== "grid" || !CONTOUR_LAYERS.has(t.value)) return [];
  const out: Issue[] = [];
  const tfp = layer.entries.get("tfp");
  const param = layer.entries.get("parameter");
  if (tfp !== undefined && param?.kind === "scalar" && param.value === "TFP")
    out.push({ severity: "error", code: "grid-unsupported", message: "the TFP metaparameter is not supported for grid engine data; the server fails the layer", ...issueAt(param) });
  return out;
}

/** A raster `interpolation` other than linear is used with grid engine data only. */
function rasterIssues(interpolation: RNode | undefined, source: string | undefined): Issue[] {
  if (source === "grid" || interpolation?.kind !== "scalar") return [];
  const v = interpolation.value;
  if (v !== "nearest" && v !== "transfer") return [];
  return [
    {
      severity: "info",
      code: "querydata-unsupported",
      message: `interpolation "${v}" is used with grid engine data only; querydata is interpolated bilinearly`,
      ...issueAt(interpolation),
    },
  ];
}
