// Settings of the contour layers that the WMS plugin applies to querydata but not to grid engine
// data (the grid paths of IsobandLayer.cpp and IsolineLayer.cpp, which IsolabelLayer uses). The
// smoothing settings are checked by smoothing/smoothing.ts (smoothing-grid).

import type { Issue } from "../types.js";
import type { RNode } from "../resolve/rnode.js";
import { issueAt } from "../util/issues.js";

const CONTOUR_LAYERS = new Set(["isoband", "isoline", "isolabel"]);

/** Settings silently ignored with grid engine data, with the reason shown. */
const IGNORED: Record<string, string> = {
  extrapolation: "extrapolation is not applied to grid engine data",
  strict: "strict is not applied to grid engine data",
  validate: "validate is not applied to grid engine data",
  desliver: "desliver is not applied to grid engine data",
};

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
  for (const [name, message] of Object.entries(IGNORED)) {
    const n = layer.entries.get(name);
    // false / 0 are the defaults: nothing is lost
    if (n === undefined || (n.kind === "scalar" && (n.value === false || n.value === 0))) continue;
    out.push({ severity: "warning", code: "grid-unsupported", message, ...issueAt(n) });
  }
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
