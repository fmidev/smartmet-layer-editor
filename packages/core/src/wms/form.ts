// The settings form of a WMS layer or view: the documented settings in groups of what they do (the data, the
// contour limits, unit conversion, time aggregation, special parameters, masks, smoothing), with menus where the
// plugin accepts a fixed set of values, each value described.

import { commonSettings, layerSettings, type SettingDoc } from "../schema/schema.js";
import type { JsonValue } from "../types.js";

export interface FormGroup {
  id: string;
  title: string;
  /** what the group is for (the fold's tooltip and first line) */
  doc: string;
  settings: SettingDoc[];
  /** open at first: the data, and a group with a setting set */
  open: boolean;
}

interface GroupDef { id: string; title: string; doc: string; names: string[];
  /** common settings shown for every layer type (not only when set) */
  always?: string[];
  /** common settings shown when the layer type documents another setting of the group */
  siblings?: boolean }

const GROUPS: GroupDef[] = [
  { id: "data", title: "Data", doc: "What is drawn: the producer, the parameter and the level and time of the data.",
    names: ["producer", "source", "parameter", "level", "levelId", "elevation_unit", "origintime", "time_offset", "forecastType", "forecastNumber", "geometryId"],
    always: ["producer", "parameter", "level", "time_offset"] },
  { id: "limits", title: "Contour limits", doc: "The limits of the isobands or isolines, whether the last band is closed, how values between grid points are interpolated, and the classes and qids made from the limits.",
    names: ["isobands", "isolines", "closed_range", "interpolation", "autoclass", "autoqid"] },
  { id: "style", title: "Style", doc: "The stylesheet whose rules colour the classes of the bands, lines or symbols.", names: ["css"], always: ["css"] },
  { id: "units", title: "Unit conversion", doc: "Data values converted before contouring: a named conversion of the server's configuration, or a multiplier and an offset (value × multiplier + offset). A named conversion overrides the multiplier and offset.",
    names: ["unit_conversion", "multiplier", "offset"] },
  { id: "time", title: "Time aggregation", doc: "Contour a sum over time instead of a single time step: e.g. 72 h precipitation from hourly data.",
    names: ["time_aggregate", "interval_start"], siblings: true },
  { id: "special", title: "Special parameters", doc: "Values computed from the data instead of drawn as such: the thermal front parameter (with parameter TFP) and heatmaps of point data.",
    names: ["tfp", "heatmap"] },
  { id: "masks", title: "Masks", doc: "Where the contours are drawn: inside a map (e.g. land), outside it (e.g. sea), or where other data is within limits (intersect).",
    names: ["inside", "outside", "intersect"] },
  { id: "smoothing", title: "Smoothing and geometry", doc: "Smoothing of the grid and of the contours, extrapolation, and the removal of small polygons.",
    names: ["smoother", "filter", "sampling", "extrapolation", "subdivide", "subdivide_min_cell_pixels", "desliver", "minarea", "areaunit", "precision"] },
  { id: "zoom", title: "Zoom levels", doc: "The scales the layer is drawn at: minresolution <= km per pixel < maxresolution. Hide symbols or labels when zoomed out, details when zoomed in. The preview's Zoom levels strip sets these by clicking.",
    names: ["minresolution", "maxresolution"], always: ["minresolution", "maxresolution"] },
  { id: "other", title: "Other settings", doc: "The other settings of the layer.", names: [] },
  { id: "debug", title: "Debugging", doc: "Checks of the contour geometries: slow, for finding faults.", names: ["strict", "validate"] },
];

const STRUCTURAL = ["layer_type", "qid", "tag", "layers", "views", "attributes"];
const CONTOURS = ["isoband", "isoline", "isolabel"];

const INTERPOLATION = {
  linear: "Values between grid points are interpolated linearly: the usual choice for continuous fields (temperature, pressure).",
  midpoint: "Each grid cell keeps its own value (nearest neighbour): bands follow the grid, for classified data such as precipitation form. Also written nearest or discrete.",
  logarithmic: "Interpolation on a logarithmic scale: for values over orders of magnitude, such as radar reflectivity or precipitation intensity.",
};

/** The menus and units the reference does not state as such (from the WMS plugin source). */
function override(layerType: string | undefined, d: SettingDoc): SettingDoc {
  switch (d.name) {
    case "interpolation":
      if (layerType === "isoband") return { ...d, values: (["linear", "midpoint", "logarithmic"] as const).map((v) => ({ value: v, doc: INTERPOLATION[v] })) };
      if (layerType === "isoline" || layerType === "isolabel") return { ...d, values: (["linear", "logarithmic"] as const).map((v) => ({ value: v, doc: INTERPOLATION[v] })) };
      return d;
    case "time_aggregate":
      return { ...d, values: [{ value: "sum", doc: "The sum of the time steps in (valid time − interval_start, valid time]: set interval_start to the length of the period." }] };
    case "unit_conversion":
      return { ...d, other: true, doc: `${d.doc} The list shows the conversions of the example configuration; the server's wms.conf (unit_conversion) may define others.`,
        values: [
          { value: "ms_to_knots", doc: "m/s to knots (× 1.94384)" },
          { value: "celsius_to_fahrenheit", doc: "°C to °F (× 1.8 + 32)" },
          { value: "celsius_to_kelvin", doc: "°C to K (+ 273.15)" },
        ] };
    case "areaunit":
      return { ...d, values: [{ value: "km^2", doc: "minarea in square kilometres on the ground" }, { value: "px^2", doc: "minarea in square pixels of the image" }] };
    case "tfp":
      return { ...d, type: "TFP", doc: "The thermal front parameter: set parameter to TFP and give here the field it is computed on. Not for grid engine data; not with heatmap." };
    case "interval_start":
      return { ...d, unit: "minutes", ...(CONTOURS.includes(layerType ?? "") ? { doc: "Minutes backward from the valid time: with time_aggregate sum the length of the summed period (4320 = 72 h)." } : {}) };
    case "minresolution":
    case "maxresolution":
      return { ...d, unit: "km/pixel" };
    default:
      return d;
  }
}

const isObj = (v: JsonValue | undefined): v is { [k: string]: JsonValue } => typeof v === "object" && v !== null && !Array.isArray(v);

/**
 * The groups of a layer type's settings (a view's when undefined): the type's own settings (with those of the
 * types it derives from), and the common ones that are set, that the group always shows, or with `all` every one.
 * Empty groups are left out.
 */
export function wmsForm(layerType: string | undefined, value: JsonValue | undefined, all: boolean): FormGroup[] {
  const common = commonSettings();
  const set = isObj(value) ? value : {};
  // layerSettings ends with the common settings themselves (the same documents)
  const typed = layerType === undefined ? [] : (layerSettings(layerType) ?? []).filter((d) => common[d.name] !== d && !STRUCTURAL.includes(d.name));
  const typedNames = new Set(typed.map((d) => d.name));
  const shownCommon = (g: GroupDef | undefined, name: string): boolean =>
    all || Object.hasOwn(set, name) || (g?.always?.includes(name) ?? false) || (g?.siblings === true && g.names.some((n) => typedNames.has(n)));
  const groupOf = (name: string) => GROUPS.find((g) => g.names.includes(name));
  const docs = new Map<string, SettingDoc[]>(GROUPS.map((g) => [g.id, []]));
  const add = (d: SettingDoc) => docs.get(groupOf(d.name)?.id ?? "other")!.push(override(layerType, d));
  typed.forEach(add);
  for (const d of Object.values(common)) if (!typedNames.has(d.name) && !STRUCTURAL.includes(d.name) && shownCommon(groupOf(d.name), d.name)) add(d);
  return GROUPS.flatMap((g) => {
    const list = docs.get(g.id)!;
    if (list.length === 0) return [];
    const order = (d: SettingDoc) => { const i = g.names.indexOf(d.name); return i < 0 ? g.names.length : i; };
    const settings = g.names.length ? [...list].sort((a, b) => order(a) - order(b)) : list;
    return [{ id: g.id, title: g.title, doc: g.doc, settings, open: g.id === "data" || settings.some((d) => Object.hasOwn(set, d.name)) }];
  });
}
