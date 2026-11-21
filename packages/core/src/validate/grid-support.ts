// Settings that the WMS plugin applies on one data path only (see docs/grid-support.md of the
// plugin and docs/wms-grid-querydata-audit-2026-11-21.md here). With grid engine data the
// contour layers cannot compute the TFP metaparameter, isobands have no heatmap, the positions
// of the point layers have no "data" layout and no direction offset, and there is no
// Hovmoeller layer. With querydata only `level` selects the level: pressure, levelId,
// elevation_unit, forecastType, forecastNumber and geometryId are ignored, and so is the
// .raw parameter suffix. The smoothing settings are checked by smoothing/smoothing.ts
// (smoothing-grid).

import type { Issue } from "../types.js";
import type { RNode } from "../resolve/rnode.js";
import { issueAt } from "../util/issues.js";

const CONTOUR_LAYERS = new Set(["isoband", "isoline", "isolabel"]);

const POINT_LAYERS = new Set(["arrow", "number", "symbol"]);
const GRID_ONLY_SETTINGS = ["pressure", "levelId", "elevation_unit", "forecastType", "forecastNumber", "geometryId"];
const PARAMETER_SETTINGS = ["parameter", "direction", "speed", "u", "v"];

/**
 * Issues of a layer whose settings depend on the data path. `source` is the inherited
 * `source` of the layer; undefined means the server decides (querydata unless configured
 * otherwise), and the querydata rules are then given as infos only.
 */
export function checkGridSupport(layer: RNode, source: string | undefined): Issue[] {
  if (layer.kind !== "object") return [];
  const t = layer.entries.get("layer_type");
  if (t?.kind !== "scalar" || typeof t.value !== "string") return [];
  const out: Issue[] = [];
  if (t.value === "raster") out.push(...rasterIssues(layer.entries.get("interpolation"), source));
  if (source === "grid") out.push(...gridIssues(layer, t));
  else out.push(...querydataIssues(layer, source === undefined ? "info" : "warning"));
  return out;
}

/** Settings and layers that do not work with grid engine data. */
function gridIssues(layer: RNode & { kind: "object" }, t: RNode & { kind: "scalar" }): Issue[] {
  const out: Issue[] = [];
  const type = t.value as string;
  if (type === "hovmoeller")
    out.push({ severity: "error", code: "grid-unsupported", message: "the hovmoeller layer reads querydata only; the server fails the layer with grid engine data", ...issueAt(t) });
  if (CONTOUR_LAYERS.has(type)) {
    const tfp = layer.entries.get("tfp");
    const param = layer.entries.get("parameter");
    if (tfp !== undefined && param?.kind === "scalar" && param.value === "TFP")
      out.push({ severity: "error", code: "grid-unsupported", message: "the TFP metaparameter is not supported for grid engine data; the server fails the layer", ...issueAt(param) });
  }
  const heatmap = layer.entries.get("heatmap");
  if (type === "isoband" && heatmap !== undefined)
    out.push({ severity: "warning", code: "grid-unsupported", message: "heatmap is not applied to grid engine data", ...issueAt(heatmap) });
  const positions = layer.entries.get("positions");
  if (POINT_LAYERS.has(type) && positions?.kind === "object") {
    const layout = positions.entries.get("layout");
    if (layout?.kind === "scalar" && layout.value === "data")
      out.push({ severity: "warning", code: "grid-unsupported", message: 'positions layout "data" gives no points with grid engine data', ...issueAt(layout) });
    const offset = positions.entries.get("directionoffset");
    if (offset?.kind === "scalar" && offset.value !== 0)
      out.push({ severity: "warning", code: "grid-unsupported", message: "directionoffset is not applied to grid engine data", ...issueAt(offset) });
  }
  return out;
}

/** Settings that only the grid engine uses. */
function querydataIssues(layer: RNode & { kind: "object" }, severity: "info" | "warning"): Issue[] {
  const out: Issue[] = [];
  for (const name of GRID_ONLY_SETTINGS) {
    const node = layer.entries.get(name);
    if (node !== undefined)
      out.push({ severity, code: "querydata-unsupported", message: `${name} is used with grid engine data only; querydata uses only "level"`, ...issueAt(node) });
  }
  for (const name of PARAMETER_SETTINGS) {
    const node = layer.entries.get(name);
    if (node?.kind === "scalar" && typeof node.value === "string" && node.value.endsWith(".raw"))
      out.push({ severity, code: "querydata-unsupported", message: "the .raw suffix (nearest neighbour) is for grid engine data only", ...issueAt(node) });
  }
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
