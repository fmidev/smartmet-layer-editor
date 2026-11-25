// Press blocks (press blocks design 2026-11-26, WMS dalipress): the starting value of each block "Add block" writes,
// and the declared parameters of a superblock definition — checking an instance's settings against them and turning
// form input into typed values.

import type { JsonValue } from "../types.js";

type Obj = { [k: string]: JsonValue };
const isObj = (v: JsonValue | undefined): v is Obj => typeof v === "object" && v !== null && !Array.isArray(v);

/** Towns of a new weather map: [name, longitude, latitude]. */
export const WEATHERMAP_TOWNS: [string, number, number][] = [
  ["Helsinki", 24.94, 60.17], ["Turku", 22.27, 60.45], ["Tampere", 23.76, 61.5], ["Vaasa", 21.62, 63.1],
  ["Jyväskylä", 25.73, 62.24], ["Kuopio", 27.68, 62.89], ["Joensuu", 29.76, 62.6], ["Oulu", 25.47, 65.01],
  ["Rovaniemi", 25.72, 66.5], ["Ivalo", 27.55, 68.66],
];

/** The shortcuts of a weathermap's `show` (when it has no `items`). */
export const WEATHERMAP_SHOW = ["symbol", "temperature", "wind"] as const;

/** The size of a new map block in page points (a portrait map of Finland). */
export const MAP_BLOCK_SIZE = { width: 180, height: 295 };

export interface WeathermapOptions { area?: string; symbols?: string }

/** A new weather map: weather symbols and temperatures at the towns, in an area preset, with a symbol set. */
export function newWeathermap(qid: string, x: number, y: number, o: WeathermapOptions = {}): Obj {
  return {
    qid, layer_type: "weathermap", x, y, ...MAP_BLOCK_SIZE,
    ...(o.area ? { area: o.area } : {}),
    ...(o.symbols ? { symbols: o.symbols } : {}),
    towns: WEATHERMAP_TOWNS.map(([name, longitude, latitude]) => ({ name, longitude, latitude })),
    show: ["symbol", "temperature"],
  };
}

export interface ContourmapOptions { area: string; isobands?: string; parameter?: string }

/** A new contour map of a parameter (default the temperature) in an area preset. */
export function newContourmap(qid: string, x: number, y: number, o: ContourmapOptions): Obj {
  return {
    qid, layer_type: "contourmap", x, y, ...MAP_BLOCK_SIZE, area: o.area,
    parameter: o.parameter ?? "Temperature",
    ...(o.isobands ? { isobands: o.isobands } : {}),
  };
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
