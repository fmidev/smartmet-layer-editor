// The settings variables of press products (press-layers.md 9.6 settings.variables) are limits in the rules of
// multisymbol mappings ("$name" as a bound of a `when` range, 4.8). What each one separates, read from a mapping:
// the parameter it bounds and the symbols whose range ends at it (below) or starts at it (above).

import type { JsonValue } from "../types.js";

type Obj = { [k: string]: JsonValue };
const isObj = (v: JsonValue | undefined): v is Obj => typeof v === "object" && v !== null && !Array.isArray(v);

export interface VariableUse { parameter: string; below: string[]; above: string[] }

/** The uses of each variable in one multisymbol mapping, by variable name. */
export function variableUses(mapping: JsonValue): Record<string, VariableUse[]> {
  if (!isObj(mapping) || !Array.isArray(mapping.rules)) return {};
  const params = Array.isArray(mapping.parameters) ? mapping.parameters : [];
  const found = new Map<string, Map<string, VariableUse>>();
  for (const rule of mapping.rules) {
    if (!isObj(rule) || !Array.isArray(rule.when)) continue;
    const symbol = typeof rule.symbol === "string" ? rule.symbol.split("/").pop()! : "?";
    rule.when.forEach((range, i) => {
      if (!Array.isArray(range)) return;
      const parameter = typeof params[i] === "string" ? params[i] as string : `parameter ${i + 1}`;
      range.forEach((b, side) => {
        if (typeof b !== "string" || !b.startsWith("$")) return;
        const name = b.slice(1);
        const byParam = found.get(name) ?? new Map<string, VariableUse>();
        found.set(name, byParam);
        const use = byParam.get(parameter) ?? { parameter, below: [], above: [] };
        byParam.set(parameter, use);
        const list = side === 0 ? use.above : use.below;
        if (!list.includes(symbol)) list.push(symbol);
      });
    });
  }
  const out: Record<string, VariableUse[]> = {};
  for (const [name, byParam] of found) out[name] = [...byParam.values()];
  return out;
}
