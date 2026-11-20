// Gridded producers defined in the layer configuration repository: the JSON files of the top-level
// gridding/ directory, which the WMS plugin reads on each request (wms/gridding/Config.cpp,
// parseDefinition; docs/gridding.md, "Definition files"). This module lists them, checks a
// definition the way the plugin does (gridding-invalid: the plugin rejects it), gives advice per
// parameter (gridding-advice: what the gridding validation and the documentation recommend), and
// checks the layers that use a gridded producer.

import type { Issue, JsonValue } from "../types.js";
import { parseJsonDoc } from "../jsondoc/parse.js";
import { fromParsed, toJson, type RNode, type RObject } from "../resolve/rnode.js";
import type { Checkout } from "../tree/tree.js";
import { issueAt } from "../util/issues.js";

/** The directory of the definition files, relative to the checkout. */
export const GRIDDING_DIR = "gridding";

/** Names of producers and variants: letters, digits, '_' and '-' (Config.cpp valid_name). */
export const GRIDDED_NAME = /^[A-Za-z0-9_-]+$/;

export interface GriddedParameter {
  name: string;
  lolimit?: number;
  hilimit?: number;
}

/** One definition file. */
export interface GriddedProducer {
  name: string;
  file: string;
  /** the named variants; empty without variants */
  variants: string[];
  /** the variant the plain name means, with variants */
  defaultVariant?: string;
  parameters: GriddedParameter[];
  area?: string;
  issues: Issue[];
}

const TOP = new Set(["title", "area", "source", "producer", "timestep", "delay", "history", "time_tolerance", "max_times", "parameters", "default", "variants"]);
const PARAMETER = new Set([
  "name", "source", "method", "residuals", "qc", "qc_threshold", "damping", "prior_lapse_rate", "local_sigma", "regional_sigma",
  "lolimit", "hilimit", "bilateral_sigma_h", "oi_sigma_h", "residual_sigmas", "oi_scales", "oi_error_ratio", "use_sea_fraction", "background",
]);
const BACKGROUND = new Set(["producer", "parameter", "orography", "lapse_rate", "weight", "taper"]);
const VARIANT = new Set(["name", "title", "area", "parameters"]);
const POSITIVE_KM = ["local_sigma", "regional_sigma"];
const NUMBERS = ["qc_threshold", "damping", "prior_lapse_rate", "local_sigma", "regional_sigma", "lolimit", "hilimit", "bilateral_sigma_h", "oi_sigma_h", "oi_error_ratio"];

// ---- knowledge: what the gridding validation and docs/gridding.md recommend per parameter ----

type Kind = "temperature" | "dewpoint" | "humidity" | "wind" | "pressure" | "snow" | "caution" | "unsupported";
interface Profile {
  kind: Kind;
  lolimit?: number;
  hilimit?: number;
  note?: string;
}

const PROFILES: Record<string, Profile> = {
  temperature: { kind: "temperature" },
  maximumtemperature: { kind: "temperature" },
  minimumtemperature: { kind: "temperature" },
  dewpoint: { kind: "dewpoint" },
  humidity: { kind: "humidity", lolimit: 0, hilimit: 100 },
  windspeedms: { kind: "wind", lolimit: 0 },
  windgust: { kind: "wind", lolimit: 0 },
  maximumwind: { kind: "wind", lolimit: 0 },
  pressure: { kind: "pressure" },
  snowdepth: { kind: "snow", lolimit: 0 },
  precipitation1h: { kind: "caution", lolimit: 0, note: "precipitation needs a treatment of dry and wet areas that the gridding does not have; radar is the better source for maps" },
  precipitationamount: { kind: "caution", lolimit: 0, note: "precipitation needs a treatment of dry and wet areas that the gridding does not have" },
  totalcloudcover: { kind: "caution", lolimit: 0, hilimit: 100, note: "point observations represent cloud cover poorly; satellite data is the better source" },
  lowcloudcover: { kind: "caution", lolimit: 0, hilimit: 100, note: "point observations represent cloud cover poorly" },
  visibility: { kind: "caution", lolimit: 0, note: "visibility is very local; the gridded field is indicative only" },
  radiationglobal: { kind: "caution", lolimit: 0, note: "radiation depends on the sun elevation; satellite data is the better source" },
  winddirection: { kind: "unsupported", note: "a direction cannot be gridded as a scalar (350° and 10° average to 180°); it needs u and v components" },
  presentweather: { kind: "unsupported", note: "categorical values cannot be interpolated" },
  weathersymbol3: { kind: "unsupported", note: "categorical values cannot be interpolated" },
  precipitationform: { kind: "unsupported", note: "categorical values cannot be interpolated" },
  precipitationtype: { kind: "unsupported", note: "categorical values cannot be interpolated" },
};

const profileOf = (name: string): Profile | undefined => PROFILES[name.toLowerCase()];

// ---- helpers ----

const isObj = (n: RNode | undefined): n is RObject => n?.kind === "object";
const str = (n: RNode | undefined) => (n?.kind === "scalar" && typeof n.value === "string" ? n.value : undefined);
const num = (n: RNode | undefined) => (n?.kind === "scalar" && typeof n.value === "number" ? n.value : undefined);

class Out {
  issues: Issue[] = [];
  invalid(message: string, at: RNode) {
    this.issues.push({ severity: "error", code: "gridding-invalid", message: `${message}; the server rejects the definition`, ...issueAt(at) });
  }
  advice(severity: "warning" | "info", message: string, at: RNode) {
    this.issues.push({ severity, code: "gridding-advice", message, ...issueAt(at) });
  }
}

function unknownKeys(o: RObject, known: Set<string>, what: string, out: Out) {
  for (const [k, v] of o.entries) if (!known.has(k)) out.invalid(`'${k}' is not a setting of ${what}`, v);
}

function checkParameter(p: RObject, out: Out): void {
  unknownKeys(p, PARAMETER, "a gridded parameter", out);
  for (const k of NUMBERS) {
    const v = p.entries.get(k);
    if (v !== undefined && num(v) === undefined) out.invalid(`'${k}' must be a number`, v);
  }
  for (const k of POSITIVE_KM) {
    const v = num(p.entries.get(k));
    if (v !== undefined && v <= 0) out.invalid(`'${k}' must be positive`, p.entries.get(k)!);
  }
  const method = p.entries.get("method");
  if (method !== undefined && str(method) !== "terrain" && str(method) !== "barnes") out.invalid("'method' must be \"terrain\" or \"barnes\"", method);
  const residuals = p.entries.get("residuals");
  if (residuals !== undefined && str(residuals) !== "oi" && str(residuals) !== "barnes") out.invalid("'residuals' must be \"oi\" or \"barnes\"", residuals);
  const lo = num(p.entries.get("lolimit"));
  const hi = num(p.entries.get("hilimit"));
  if (lo !== undefined && hi !== undefined && lo >= hi) out.invalid("'lolimit' must be below 'hilimit'", p.entries.get("lolimit")!);
  const ratio = num(p.entries.get("oi_error_ratio"));
  if (ratio !== undefined && ratio <= 0) out.invalid("'oi_error_ratio' must be positive", p.entries.get("oi_error_ratio")!);
  for (const k of ["residual_sigmas", "oi_scales"]) {
    const v = p.entries.get(k);
    if (v !== undefined && (v.kind !== "array" || v.items.length === 0 || v.items.some((x) => !(num(x)! > 0))))
      out.invalid(`'${k}' must be a nonempty array of positive kilometres`, v);
  }
  const bg = p.entries.get("background");
  if (bg !== undefined) {
    if (!isObj(bg)) out.invalid("'background' must be an object", bg);
    else {
      unknownKeys(bg, BACKGROUND, "a background", out);
      if (str(bg.entries.get("producer")) === undefined) out.invalid("'background.producer' is required", bg);
      const w = num(bg.entries.get("weight"));
      if (w !== undefined && (w <= 0 || w > 1)) out.invalid("'background.weight' must be in the range (0,1]", bg.entries.get("weight")!);
    }
  }
}

/** Advice for one parameter as resolved (with a variant's overrides merged). */
function adviseParameter(p: Record<string, JsonValue>, at: RNode, where: string, out: Out): void {
  const name = typeof p.name === "string" ? p.name : "";
  const profile = profileOf(name);
  const method = p.method === "barnes" ? "barnes" : "terrain";
  const has = (k: string) => p[k] !== undefined;
  if (profile === undefined) return;
  const label = `${name}${where}`;
  if (profile.kind === "unsupported") {
    out.advice("warning", `${label}: ${profile.note}`, at);
    return;
  }
  if (profile.kind === "caution" && profile.note) out.advice("info", `${label}: ${profile.note}`, at);
  if (method === "terrain" && !has("prior_lapse_rate") && profile.kind !== "temperature" && profile.kind !== "dewpoint")
    out.advice("warning", `${label}: the default prior_lapse_rate -6.5 is meant for temperatures; set 0 so that the height dependency comes from the data`, at);
  if (profile.kind === "pressure" && method === "terrain")
    out.advice("warning", `${label}: reduced pressure has no height dependency; use "method": "barnes"`, at);
  if (profile.lolimit !== undefined && !has("lolimit"))
    out.advice("warning", `${label}: set "lolimit": ${profile.lolimit}; the analysis can go below it between the stations`, at);
  if (profile.hilimit !== undefined && !has("hilimit"))
    out.advice("warning", `${label}: set "hilimit": ${profile.hilimit}; the analysis can go above it between the stations`, at);
  if ((has("lolimit") || has("hilimit")) && !has("qc_threshold") && profile.kind !== "temperature" && profile.kind !== "dewpoint")
    out.advice("info", `${label}: the default qc_threshold 6 is meant for kelvins; give it in the units of ${name}`, at);
}

/**
 * Checks a definition file: the plugin's rules (gridding-invalid) and advice (gridding-advice).
 * The area is not checked, since the areas are defined in the server's configuration.
 */
export function checkGriddingDefinition(root: RNode | undefined, name: string): Issue[] {
  const out = new Out();
  if (root === undefined) return out.issues;
  if (!isObj(root)) {
    out.invalid("A definition must be a JSON object", root);
    return out.issues;
  }
  if (!GRIDDED_NAME.test(name)) out.invalid(`The file name '${name}' must consist of letters, digits, '_' and '-'`, root);
  unknownKeys(root, TOP, "a gridded producer", out);
  if (str(root.entries.get("area")) === undefined) out.invalid("'area' is required", root);
  const source = root.entries.get("source");
  if (str(source) !== "observations" && str(source) !== "querydata") out.invalid("'source' must be \"observations\" or \"querydata\"", source ?? root);
  if (str(root.entries.get("producer")) === undefined) out.invalid("'producer' is required", root);
  for (const k of ["timestep", "delay", "history", "time_tolerance", "max_times"]) {
    const v = root.entries.get(k);
    if (v !== undefined && (num(v) === undefined || num(v)! < 0)) out.invalid(`'${k}' must be a nonnegative number`, v);
  }
  if (num(root.entries.get("timestep")) === 0) out.invalid("'timestep' must be positive", root.entries.get("timestep")!);

  const params = root.entries.get("parameters");
  const names: string[] = [];
  if (params?.kind !== "array" || params.items.length === 0) out.invalid("'parameters' must be a nonempty array", params ?? root);
  else
    for (const p of params.items) {
      if (!isObj(p)) {
        out.invalid("A parameter must be an object", p);
        continue;
      }
      const n = str(p.entries.get("name"));
      if (n === undefined) out.invalid("A parameter needs a 'name'", p);
      else if (names.includes(n)) out.invalid(`Duplicate parameter '${n}'`, p);
      else names.push(n);
      checkParameter(p, out);
    }

  const variants = root.entries.get("variants");
  const def = root.entries.get("default");
  const variantNames: string[] = [];
  if (variants !== undefined) {
    if (variants.kind !== "array" || variants.items.length === 0) out.invalid("'variants' must be a nonempty array", variants);
    else
      for (const v of variants.items) {
        if (!isObj(v)) {
          out.invalid("A variant must be an object", v);
          continue;
        }
        unknownKeys(v, VARIANT, "a variant (a variant cannot change the source, times or parameters)", out);
        const n = str(v.entries.get("name"));
        if (n === undefined || !GRIDDED_NAME.test(n)) out.invalid("Every variant needs a name of letters, digits, '_' and '-'", v);
        else if (variantNames.includes(n)) out.invalid(`Duplicate variant '${n}'`, v);
        else variantNames.push(n);
        const over = v.entries.get("parameters");
        if (over !== undefined) {
          if (!isObj(over)) out.invalid("The parameters of a variant must be an object keyed by parameter name", over);
          else
            for (const [pn, ps] of over.entries) {
              if (!names.includes(pn)) out.invalid(`A variant cannot add parameter '${pn}'`, ps);
              if (!isObj(ps)) out.invalid(`The override of '${pn}' must be an object`, ps);
              else {
                if (ps.entries.has("name") || ps.entries.has("source")) out.invalid(`A variant cannot change the name or source of '${pn}'`, ps);
                checkParameter(ps, out);
              }
            }
        }
      }
    if (def === undefined && variantNames.length >= 2) out.invalid("'default' is required with two or more variants", variants);
    if (def !== undefined && !variantNames.includes(str(def) ?? "")) out.invalid(`The default variant '${str(def) ?? ""}' does not exist`, def);
  } else if (def !== undefined) out.invalid("'default' needs variants", def);

  // Advice per parameter, for the definition and each variant
  if (params?.kind === "array") {
    const base = params.items.filter(isObj);
    const variantList = variants?.kind === "array" ? variants.items.filter(isObj) : [];
    if (variantList.length === 0) for (const p of base) adviseParameter(toJson(p) as Record<string, JsonValue>, p, "", out);
    for (const v of variantList) {
      const vname = str(v.entries.get("name")) ?? "?";
      const over = v.entries.get("parameters");
      for (const p of base) {
        const pn = str(p.entries.get("name"));
        const o = isObj(over) && pn !== undefined ? over.entries.get(pn) : undefined;
        const merged = { ...(toJson(p) as Record<string, JsonValue>), ...(isObj(o) ? (toJson(o) as Record<string, JsonValue>) : {}) };
        adviseParameter(merged, o ?? p, ` (variant ${vname})`, out);
      }
    }
  }
  // the same advice of several variants once
  const seen = new Set<string>();
  out.issues = out.issues.filter((i) => {
    const key = `${i.code}\0${i.message.replace(/ \(variant [^)]*\)/, "")}\0${i.offset ?? ""}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
  return out.issues;
}

/** Reads one definition file: its producer, variants, parameters and issues. */
export function readGriddedProducer(co: Checkout, file: string): GriddedProducer {
  const base = file.slice(file.lastIndexOf("/") + 1).replace(/\.json$/, "");
  const result: GriddedProducer = { name: base, file, variants: [], parameters: [], issues: [] };
  const text = co.fs.readText(file);
  if (text === undefined) return result;
  const doc = parseJsonDoc(text, file);
  result.issues.push(...doc.issues);
  if (doc.tree === undefined || doc.value === undefined) return result;
  const root = fromParsed(doc.tree, { file, path: [] });
  result.issues.push(...checkGriddingDefinition(root, base));
  if (!isObj(root)) return result;
  result.area = str(root.entries.get("area"));
  const params = root.entries.get("parameters");
  if (params?.kind === "array")
    for (const p of params.items)
      if (isObj(p)) {
        const name = str(p.entries.get("name"));
        if (name === undefined) continue;
        const lo = num(p.entries.get("lolimit"));
        const hi = num(p.entries.get("hilimit"));
        result.parameters.push({ name, ...(lo !== undefined ? { lolimit: lo } : {}), ...(hi !== undefined ? { hilimit: hi } : {}) });
      }
  const variants = root.entries.get("variants");
  if (variants?.kind === "array") for (const v of variants.items) if (isObj(v) && str(v.entries.get("name"))) result.variants.push(str(v.entries.get("name"))!);
  const def = str(root.entries.get("default")) ?? (result.variants.length === 1 ? result.variants[0] : undefined);
  if (def !== undefined) result.defaultVariant = def;
  return result;
}

/** The definition files of the checkout's gridding directory, by producer name. */
export function listGriddedProducers(co: Checkout): Map<string, GriddedProducer> {
  const dir = `${co.path}/${GRIDDING_DIR}`;
  const out = new Map<string, GriddedProducer>();
  if (!co.fs.isDir(dir)) return out;
  for (const e of co.fs.list(dir)) {
    if (e.isDir || !e.name.endsWith(".json")) continue;
    const p = readGriddedProducer(co, `${dir}/${e.name}`);
    out.set(p.name, p);
  }
  return out;
}

const CONTOUR_LAYERS = new Set(["isoband", "isoline", "isolabel"]);

/**
 * Checks a layer whose producer is a gridded producer of the checkout ("name" or "name@variant"):
 * the variant and parameter exist, the layer type draws gridded data, and the isoband and
 * isoline levels fall within the parameter's limits.
 */
export function checkGriddedLayer(layer: RObject, producer: string | undefined, gridded: Map<string, GriddedProducer>): Issue[] {
  if (producer === undefined) return [];
  const at = producer.indexOf("@");
  const name = at < 0 ? producer : producer.slice(0, at);
  const p = gridded.get(name);
  if (p === undefined) return [];
  const out: Issue[] = [];
  const where = layer.entries.get("producer") ?? layer;
  if (at >= 0) {
    const variant = producer.slice(at + 1);
    if (!p.variants.includes(variant))
      out.push({
        severity: "error",
        code: "gridded-variant-unknown",
        message: `${name} has no variant '${variant}' (${p.variants.length ? `its variants: ${p.variants.join(", ")}` : "it has no variants"})`,
        ...issueAt(where),
      });
  }
  const type = str(layer.entries.get("layer_type"));
  if (type !== undefined && !CONTOUR_LAYERS.has(type))
    out.push({ severity: "warning", code: "gridded-layer-type", message: `gridded observations are drawn with isoband, isoline and isolabel layers, not ${type}`, ...issueAt(layer.entries.get("layer_type")!) });
  const paramNode = layer.entries.get("parameter");
  const param = str(paramNode);
  const gp = param === undefined ? undefined : p.parameters.find((x) => x.name.toLowerCase() === param.toLowerCase());
  if (param !== undefined && gp === undefined)
    out.push({ severity: "error", code: "gridded-parameter-unknown", message: `${name} does not grid '${param}' (it grids ${p.parameters.map((x) => x.name).join(", ")})`, ...issueAt(paramNode!) });
  if (gp !== undefined) {
    const outside = (v: number) => (gp.lolimit !== undefined && v < gp.lolimit) || (gp.hilimit !== undefined && v > gp.hilimit);
    const range = `${gp.lolimit ?? "-∞"}...${gp.hilimit ?? "∞"}`;
    for (const key of ["isobands", "isolines"]) {
      const list = layer.entries.get(key);
      if (list?.kind !== "array") continue;
      for (const item of list.items) {
        if (!isObj(item)) continue;
        for (const k of ["lolimit", "hilimit", "value"]) {
          const v = num(item.entries.get(k));
          if (v !== undefined && outside(v)) {
            out.push({ severity: "warning", code: "gridded-range", message: `${k} ${v} is outside the range ${range} of gridded ${gp.name}: the level never occurs`, ...issueAt(item.entries.get(k)!) });
            break;
          }
        }
      }
    }
  }
  return out;
}

/** The advice for gridding one parameter: how well it works, the settings to use and why. */
export interface GriddingAdvice {
  /** validated: cross-validated; recommended: follows from the method; caution: misleading in places; unsupported: do not grid */
  status: "validated" | "recommended" | "caution" | "unsupported" | "unknown";
  /** the parameter entry to add; absent when the parameter should not be gridded */
  entry?: Record<string, JsonValue>;
  reasons: string[];
}

/**
 * Settings for gridding a newbase parameter, from the cross-validation of the gridding (docs/gridding.md
 * and the gis PointGridding documentation). `source` is the parameter's name at the source, if different.
 */
export function adviseGriddedParameter(name: string, source?: string): GriddingAdvice {
  const base: Record<string, JsonValue> = { name, ...(source && source !== name ? { source } : {}) };
  const profile = profileOf(name);
  const limits = (p: Profile) => ({ ...(p.lolimit !== undefined ? { lolimit: p.lolimit } : {}), ...(p.hilimit !== undefined ? { hilimit: p.hilimit } : {}) });
  if (profile === undefined)
    return { status: "unknown", entry: { ...base, prior_lapse_rate: 0 }, reasons: [
      "No advice for this parameter. The terrain method with prior_lapse_rate 0 lets the data decide whether the values depend on height.",
      "Add lolimit / hilimit if the values have a physical range, and give qc_threshold in the units of the parameter.",
    ] };
  switch (profile.kind) {
    case "temperature":
      return { status: "validated", entry: base, reasons: [
        "The terrain method (height and topographic position regression) with its default prior -6.5 K/km is tuned for air temperatures: 1.57 K RMSE in cross-validation against 2.44 K for plain Barnes.",
        "A forecast background improves the result further over the seas and in sparse networks.",
      ] };
    case "dewpoint":
      return { status: "recommended", entry: { ...base, prior_lapse_rate: -2 }, reasons: [
        "Dew point decreases with height more slowly than temperature, about 2 K/km; the prior is not cross-validated yet.",
        "Td <= T is not enforced between separately gridded parameters.",
      ] };
    case "humidity":
      return { status: "validated", entry: { ...base, prior_lapse_rate: 0, qc_threshold: 15, ...limits(profile) }, reasons: [
        "Terrain method with prior 0: 8.6 % RMSE in cross-validation against 9.4 % for Barnes.",
        "The limits keep the analysis within 0...100 % between the stations; a small qc_threshold would reject correct saturated stations.",
      ] };
    case "wind":
      return { status: name.toLowerCase() === "windspeedms" ? "validated" : "recommended", entry: { ...base, prior_lapse_rate: 0, qc_threshold: name.toLowerCase() === "windspeedms" ? 5 : 8, ...limits(profile), oi_sigma_h: 300, oi_error_ratio: 0.7 }, reasons: [
        "Terrain method with prior 0 and these residual settings: 1.70 m/s RMSE for wind speed in cross-validation.",
        "lolimit 0 prevents negative speeds in calm valleys. Wind direction cannot be gridded as a scalar.",
      ] };
    case "pressure":
      return { status: "validated", entry: { ...base, method: "barnes", residual_sigmas: [80], qc_threshold: 8 }, reasons: [
        "Reduced pressure has no height dependency: the barnes method with one wide residual pass.",
        "A forecast background keeps lows over the seas, where there are no stations.",
      ] };
    case "snow":
      return { status: "recommended", entry: { ...base, prior_lapse_rate: 0, qc_threshold: 20, ...limits(profile), use_sea_fraction: false }, reasons: [
        "Snow depth depends strongly on height; prior 0 lets the data give the slope, and lolimit 0 handles the snow line.",
      ] };
    case "caution":
      return { status: "caution", entry: { ...base, method: "barnes", ...limits(profile) }, reasons: [
        profile.note ?? "",
        "The barnes method without terrain, limited to the physical range.",
      ].filter((r) => r !== "") };
    case "unsupported":
      return { status: "unsupported", reasons: [profile.note ?? "This parameter cannot be gridded."] };
  }
}
