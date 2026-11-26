// Press blocks (press blocks design 2026-11-26, WMS dalipress): the starting value of each block "Add block" writes,
// and the declared parameters of a superblock definition — checking an instance's settings against them and turning
// form input into typed values.

import type { JsonValue } from "../types.js";

type Obj = { [k: string]: JsonValue };
const isObj = (v: JsonValue | undefined): v is Obj => typeof v === "object" && v !== null && !Array.isArray(v);

/** Towns of a new map block: [name, longitude, latitude]. */
export const MAP_TOWNS: [string, number, number][] = [
  ["Helsinki", 24.94, 60.17], ["Turku", 22.27, 60.45], ["Tampere", 23.76, 61.5], ["Vaasa", 21.62, 63.1],
  ["Jyväskylä", 25.73, 62.24], ["Kuopio", 27.68, 62.89], ["Joensuu", 29.76, 62.6], ["Oulu", 25.47, 65.01],
  ["Rovaniemi", 25.72, 66.5], ["Ivalo", 27.55, 68.66],
];

/**
 * The layer type of the map block (confirmed by the WMS side, 2026-11-26): `weathermap`, which also takes contours
 * and an overlay. Not "map": that is the Dali GIS map layer (also inside `background.map` and `overlay[].map`).
 */
export const MAP_BLOCK_TYPE = "weathermap";

/** The shortcuts of a map's `show` (when it has towns but no `items`). */
export const MAP_SHOW = ["symbol", "temperature", "wind"] as const;

/** The size of a new map block in page points (a portrait map of Finland). */
export const MAP_BLOCK_SIZE = { width: 180, height: 295 };

/** One contour layer of a map block: a parameter with isobands and/or isolines. */
export interface MapContour { parameter: string; isobands?: string; css?: string }

export interface MapOptions {
  area?: string;
  /** contours drawn under the town items, in order */
  contours?: MapContour[];
  /** weather symbols and temperatures at the default towns */
  towns?: boolean;
  /** the symbol set of the town symbols */
  symbols?: string;
}

/**
 * A new weather map block (press blocks design 2026-11-26, amended: it also takes the contours of the removed contourmap): the
 * contours drawn first, then the town items. A plain symbol map or a plain contour map leaves one part out.
 */
export function newMap(qid: string, x: number, y: number, o: MapOptions = {}): Obj {
  const out: Obj = { qid, layer_type: MAP_BLOCK_TYPE, x, y, ...MAP_BLOCK_SIZE };
  if (o.area) out.area = o.area;
  if (o.contours?.length) out.contours = o.contours.map((c) => ({ parameter: c.parameter, ...(c.isobands ? { isobands: c.isobands } : {}), ...(c.css ? { css: c.css } : {}) }));
  if (o.towns) {
    if (o.symbols) out.symbols = o.symbols;
    out.towns = MAP_TOWNS.map(([name, longitude, latitude]) => ({ name, longitude, latitude }));
    // without a symbol set a symbol item has nothing to draw (Dali rejects it): temperatures only
    out.show = o.symbols ? ["symbol", "temperature"] : ["temperature"];
    // the font of the numbers and names at the towns, centred under the symbols
    out.attributes = { "font-family": "Roboto", "font-size": "9px", "text-anchor": "middle" };
  }
  return out;
}

/** A new superblock instance: its definition's defaults until settings are given. */
export function newSuperblock(qid: string, x: number, y: number, definition: string): Obj {
  return { qid, layer_type: "superblock", definition, x, y, settings: {} };
}

/** A declared parameter of a superblock definition. */
export interface SuperblockParameter {
  type: "int" | "number" | "string" | "bool" | "object";
  default?: JsonValue;
  label?: string;
  choices?: JsonValue[];
  min?: number;
  max?: number;
}

/** Why a value does not fit a parameter, if it does not. */
export function parameterProblem(p: SuperblockParameter, v: JsonValue): string | undefined {
  switch (p.type) {
    case "int": if (typeof v !== "number" || !Number.isInteger(v)) return "must be a whole number"; break;
    case "number": if (typeof v !== "number" || !Number.isFinite(v)) return "must be a number"; break;
    case "string": if (typeof v !== "string") return "must be text"; break;
    case "bool": if (typeof v !== "boolean") return "must be true or false"; break;
    case "object": if (!isObj(v)) return "must be a JSON object"; break;
  }
  if (typeof v === "number" && p.min !== undefined && v < p.min) return `must be at least ${p.min}`;
  if (typeof v === "number" && p.max !== undefined && v > p.max) return `must be at most ${p.max}`;
  if (p.choices && !p.choices.some((c) => JSON.stringify(c) === JSON.stringify(v))) return `must be one of ${p.choices.map((c) => JSON.stringify(c)).join(", ")}`;
  return undefined;
}

/** The problems of an instance's settings: unknown names and values that do not fit their parameter. */
export function superblockProblems(parameters: Record<string, SuperblockParameter>, settings: JsonValue | undefined): { name: string; problem: string }[] {
  if (settings === undefined) return [];
  if (!isObj(settings)) return [{ name: "settings", problem: "must be a JSON object" }];
  const out: { name: string; problem: string }[] = [];
  for (const [k, v] of Object.entries(settings)) {
    const p = Object.hasOwn(parameters, k) ? parameters[k] : undefined;
    if (!p) { out.push({ name: k, problem: "is not a parameter of the definition" }); continue; }
    const why = parameterProblem(p, v);
    if (why) out.push({ name: k, problem: why });
  }
  return out;
}

/** Form input as the parameter's type: the value, or why the text is not one. Empty text is undefined (the default). */
export function parseParameter(p: SuperblockParameter, text: string): { value: JsonValue | undefined } | { problem: string } {
  const t = text.trim();
  if (t === "") return { value: undefined };
  let v: JsonValue;
  if (p.type === "int" || p.type === "number") {
    const n = Number(t);
    if (!Number.isFinite(n)) return { problem: p.type === "int" ? "must be a whole number" : "must be a number" };
    v = n;
  } else if (p.type === "bool") {
    if (t !== "true" && t !== "false") return { problem: "must be true or false" };
    v = t === "true";
  } else if (p.type === "object") {
    try { v = JSON.parse(t) as JsonValue; } catch { return { problem: "is not JSON" }; }
  } else v = text;
  const why = parameterProblem(p, v);
  return why ? { problem: why } : { value: v };
}

/** A value condition of a mask in a form: draw only where `parameter` is below or above `value`. */
export interface MaskCondition { parameter: string; relation: "below" | "above"; value: number }

/**
 * The simple condition an `intersect` (Dali Intersection) holds, or "custom" when it says more than one bound of
 * one parameter (a list, both limits, a level, a producer, …), or undefined when there is none.
 */
export function conditionOf(intersect: JsonValue | undefined): MaskCondition | "custom" | undefined {
  if (intersect === undefined) return undefined;
  if (!isObj(intersect) || typeof intersect.parameter !== "string") return "custom";
  const keys = Object.keys(intersect).filter((k) => k !== "parameter");
  if (keys.length !== 1) return "custom";
  const k = keys[0]!, v = intersect[k];
  if (typeof v !== "number") return "custom";
  if (k === "hilimit") return { parameter: intersect.parameter, relation: "below", value: v };
  if (k === "lolimit") return { parameter: intersect.parameter, relation: "above", value: v };
  return "custom";
}

/** The `intersect` of a condition (the existing Dali Intersection format). */
export const intersectOf = (c: MaskCondition): Obj =>
  ({ parameter: c.parameter, [c.relation === "below" ? "hilimit" : "lolimit"]: c.value });

/**
 * The show shortcuts of a weathermap as an explicit item list, so single items can take masks; the block keeps the
 * symbol set and the defaults of each item type (press blocks design: symbol = WeatherSymbol3, temperature = the
 * Temperature number, wind = the WindSpeedMS/WindDirection arrow).
 */
export function itemsOfShow(show: readonly string[]): Obj[] {
  const out: Obj[] = [];
  for (const s of show) {
    if (s === "symbol") out.push({ type: "symbol", parameter: "WeatherSymbol3" });
    else if (s === "temperature") out.push({ type: "number", parameter: "Temperature" });
    else if (s === "wind") out.push({ type: "wind", parameter: "WindSpeedMS" });
  }
  return out;
}
