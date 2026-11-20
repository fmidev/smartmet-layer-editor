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

/** Issues of a contour layer whose inherited `source` is "grid". */
export function checkGridSupport(layer: RNode, source: string | undefined): Issue[] {
  if (source !== "grid" || layer.kind !== "object") return [];
  const t = layer.entries.get("layer_type");
  if (t?.kind !== "scalar" || typeof t.value !== "string" || !CONTOUR_LAYERS.has(t.value)) return [];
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
