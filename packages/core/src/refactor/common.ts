// Helpers shared by the duplication analysis, the refactoring planners and the proof.
import type { JsonPath, JsonValue } from "../types.js";
import { compareBytes } from "../util/compare.js";

export type Obj = { [k: string]: JsonValue };
export const isObj = (v: unknown): v is Obj => typeof v === "object" && v !== null && !Array.isArray(v);

/** JSON with object members in byte order: equal strings for equal parsed values. */
export function canonical(v: JsonValue): string {
  if (Array.isArray(v)) return "[" + v.map(canonical).join(",") + "]";
  if (isObj(v)) return "{" + Object.keys(v).sort(compareBytes).map((k) => JSON.stringify(k) + ":" + canonical(v[k])).join(",") + "}";
  return JSON.stringify(v);
}

/** The value at a path of a plain JSON value; undefined when missing. */
export function valueAt(v: JsonValue | undefined, path: JsonPath): JsonValue | undefined {
  let cur = v;
  for (const s of path) {
    if (typeof s === "number") cur = Array.isArray(cur) ? cur[s] : undefined;
    else cur = isObj(cur) && Object.hasOwn(cur, s) ? cur[s] : undefined;
    if (cur === undefined) return undefined;
  }
  return cur;
}

export function bytesEqual(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
  return true;
}

export const showPath = (p: JsonPath) => p.map((s, i) => (typeof s === "number" ? `[${s}]` : i === 0 ? s : `.${s}`)).join("") || "(root)";
