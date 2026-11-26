// The table form and the font control of the Press editor: turning form text into the values of a press `table`
// (docs/press-layers.md 4: times, geometry, cells) and of a layer's font `attributes` (font-family, font-size,
// font-weight, font-style), and back.

import type { JsonValue } from "../types.js";

type Obj = { [k: string]: JsonValue };
const isObj = (v: JsonValue | undefined): v is Obj => typeof v === "object" && v !== null && !Array.isArray(v);

/** A list of whole numbers typed as "0, 1, 2" (commas or spaces), within [min, max]. */
export function parseIntList(text: string, min: number, max: number): { value: number[] } | { problem: string } {
  const parts = text.split(/[\s,;]+/).filter((p) => p !== "");
  if (parts.length === 0) return { problem: "Enter at least one number" };
  const out: number[] = [];
  for (const p of parts) {
    const n = Number(p);
    if (!Number.isInteger(n)) return { problem: `${p} is not a whole number` };
    if (n < min || n > max) return { problem: `${p} is not between ${min} and ${max}` };
    out.push(n);
  }
  return { value: out };
}

export const intListText = (v: JsonValue | undefined): string => (Array.isArray(v) ? v.map((x) => String(x)).join(", ") : "");

/**
 * The hours of a table's columns after its days changed to `days`: an hours list is cut or extended (repeating its
 * last hour) to the new length, as `times.hours` must be as long as `times.days`.
 */
export function hoursFor(days: number[], hours: JsonValue | undefined): number[] | undefined {
  if (!Array.isArray(hours)) return undefined;
  const h = hours.filter((x): x is number => typeof x === "number");
  const last = h.length ? h[h.length - 1]! : 12;
  return days.map((_, i) => (i < h.length ? h[i]! : last));
}

/** The cell types the table form adds. */
export const TABLE_CELL_TYPES = ["number", "symbol", "name", "time", "constant"] as const;
export type TableCellType = (typeof TABLE_CELL_TYPES)[number];

/** A symbol-set mapping (symbols/<set>/mapping.json): value to symbol name, the parameter and default scale. */
export interface SymbolMapping { set: string; values: Record<string, string>; parameter?: string; scale?: number }

/** The `symbols` of a symbol cell that draws the symbols of a set: one exact value per mapping entry, in value order. */
export function symbolsOfMapping(m: SymbolMapping): Obj[] {
  return Object.entries(m.values)
    .filter(([k, s]) => Number.isFinite(Number(k)) && typeof s === "string" && s !== "")
    .sort(([a], [b]) => Number(a) - Number(b))
    .map(([k, s]) => ({ value: Number(k), symbol: `${m.set}/${s}` }));
}

/**
 * A new cell of a table with the given geometry: a number or symbol at the middle of the cell, a name or time at
 * its left, a constant text. `what` is the parameter (number), the text (constant), or unused.
 */
export function newCell(type: TableCellType, geometry: JsonValue | undefined, what = "", mapping?: SymbolMapping): Obj {
  const g = isObj(geometry) ? geometry : {};
  const w = typeof g.column_width === "number" && g.column_width > 0 ? g.column_width : 36;
  const h = typeof g.row_height === "number" && g.row_height > 0 ? g.row_height : 14;
  const r = (n: number) => Math.round(n * 10) / 10;
  const mid = r(w / 2), base = r(h * 0.72);
  switch (type) {
    case "number": return { type, parameter: what || "Temperature", dx: mid, dy: base, format: { precision: 0 } };
    case "symbol": return {
      type, parameter: mapping?.parameter ?? (what || "WeatherSymbol3"), dx: mid, dy: r(h / 2),
      symbols: mapping ? symbolsOfMapping(mapping) : [], ...(mapping?.scale !== undefined ? { scale: mapping.scale } : {}),
    };
    case "name": return { type, dx: 2, dy: base };
    case "time": return { type, format: "%H:%M", dx: 2, dy: base };
    case "constant": return { type, text: what || "Teksti", dx: 2, dy: base };
  }
}

/** The font keys of a layer's `attributes` the font control edits. */
export const FONT_KEYS = ["font-family", "font-size", "font-weight", "font-style"] as const;

/**
 * A font size typed in the form: a number (pixels, as the page points of a press product), or `<n>px` / `<n>pt`
 * (the units textblock measuring accepts). Written as `<n>px`, or `<n>pt` when typed so.
 */
export function parseFontSize(text: string): { value: string } | { problem: string } {
  const m = /^\s*(\d+(?:\.\d+)?|\.\d+)\s*(px|pt)?\s*$/i.exec(text);
  if (!m) return { problem: "Enter a size such as 10, 10px or 8pt" };
  const n = Number(m[1]);
  if (!(n > 0)) return { problem: "Must be more than 0" };
  return { value: `${n}${(m[2] ?? "px").toLowerCase()}` };
}

/** The size in the form: "10" for "10px" or 10, "8pt" kept; anything else as written. */
export function fontSizeText(v: JsonValue | undefined): string {
  if (typeof v === "number") return String(v);
  if (typeof v !== "string") return "";
  const m = /^\s*([\d.]+)\s*px\s*$/i.exec(v);
  return m ? m[1]! : v.trim();
}

export const isBold = (v: JsonValue | undefined): boolean =>
  v === "bold" || v === "bolder" || (typeof v === "number" && v >= 600) || (typeof v === "string" && /^\d+$/.test(v) && Number(v) >= 600);
