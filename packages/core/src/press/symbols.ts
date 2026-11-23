// Symbol references of press products ("symbol": "<set>/<name>", relative to the customer symbol directory) and
// swapping a product from one symbol set to another.

import type { JsonEdit } from "../jsondoc/edit.js";
import type { JsonPath, JsonValue } from "../types.js";

/** Every "symbol" string of a product with its path. */
export function symbolRefs(v: JsonValue, path: JsonPath = []): { path: JsonPath; symbol: string }[] {
  const out: { path: JsonPath; symbol: string }[] = [];
  const walk = (x: JsonValue, p: JsonPath) => {
    if (Array.isArray(x)) { x.forEach((y, i) => walk(y, [...p, i])); return; }
    if (x === null || typeof x !== "object") return;
    for (const [k, y] of Object.entries(x)) {
      if (k === "symbol" && typeof y === "string" && y !== "") out.push({ path: [...p, k], symbol: y });
      else walk(y, [...p, k]);
    }
  };
  walk(v, path);
  return out;
}

/** The set of a symbol name: everything before the last "/". */
export const symbolSet = (symbol: string): string => (symbol.includes("/") ? symbol.slice(0, symbol.lastIndexOf("/")) : "");

/**
 * Edits that point the product's symbols of set `from` to the same names in set `to`; names `to` does not have
 * (per `available`, the symbol names of the customer) are left as they are and listed.
 */
export function swapSetEdits(product: JsonValue, from: string, to: string, available: ReadonlySet<string>): { edits: JsonEdit[]; swapped: number; missing: string[] } {
  const edits: JsonEdit[] = [];
  const missing = new Set<string>();
  for (const r of symbolRefs(product)) {
    if (symbolSet(r.symbol) !== from) continue;
    const target = `${to}/${r.symbol.slice(from.length + 1)}`;
    if (available.has(target)) edits.push({ op: "set", path: r.path, value: target });
    else missing.add(r.symbol.slice(from.length + 1));
  }
  return { edits, swapped: edits.length, missing: [...missing].sort() };
}
