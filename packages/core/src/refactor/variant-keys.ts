// How a setting that differs between products becomes a variant member (spec §8.3, rulings R6,
// R7): shared by the duplication analysis (can a group merge, does it need new qids?) and
// planMergeIntoVariants.
import { asciiLower } from "../resolve/substitute.js";
import type { JsonPath, JsonValue } from "../types.js";
import { compareBytes } from "../util/compare.js";
import { isObj, showPath, valueAt } from "./common.js";

export interface KeyContext {
  /** the first product's value (the merged file's base) */
  base: JsonValue;
  /** every product's value at a path */
  values: (path: JsonPath) => (JsonValue | undefined)[];
  /** the leaf at path differs between the products */
  differs: (path: JsonPath) => boolean;
  /** qids in the base as written, ASCII lower-cased, with their counts */
  rawQids: Map<string, number>;
  /** every qid the server may see (the file and its includes), ASCII lower-cased; default rawQids */
  allQids?: Set<string>;
  /**
   * The qid (lower-cased) by which the server's collect_qids finds the object at `a`, in the file
   * as written and after the includes; default: the object registered for it in the file as written (qidWinners).
   */
  qidAt?: (a: JsonPath) => string | undefined;
}

export type KeyChoice =
  /** title or abstract: copied into every variant whole */
  | { kind: "lead" }
  | { kind: "key"; key: string; valuePath: JsonPath }
  /** a new qid on the object at `at`; the key is `<new qid>.<member>` */
  | { kind: "add-qid"; at: JsonPath; member: JsonPath }
  | { kind: "blocked"; reason: string };

/** Every `qid` (and with keys, `id`) string below v, ASCII lower-cased, with how often it occurs. */
export function qidCounts(v: JsonValue | undefined, out = new Map<string, number>(), keys = ["qid"]): Map<string, number> {
  if (Array.isArray(v)) for (const x of v) qidCounts(x, out, keys);
  else if (isObj(v))
    for (const [k, x] of Object.entries(v)) {
      if (keys.includes(k) && typeof x === "string") out.set(asciiLower(x), (out.get(asciiLower(x)) ?? 0) + 1);
      else qidCounts(x, out, keys);
    }
  return out;
}

/**
 * The path (as JSON) of the object collect_qids registers for each qid (ASCII lower-cased): a
 * pre-order walk, object members in sorted order, a later registration replacing an earlier one.
 */
export function qidWinners(v: JsonValue): Map<string, string> {
  const out = new Map<string, string>();
  const walk = (x: JsonValue, path: JsonPath) => {
    if (Array.isArray(x)) x.forEach((y, i) => walk(y, [...path, i]));
    else if (isObj(x)) {
      if (typeof x.qid === "string") out.set(asciiLower(x.qid), JSON.stringify(path));
      for (const k of Object.keys(x).sort(compareBytes)) walk(x[k], [...path, k]);
    }
  };
  walk(v, []);
  return out;
}

/** A string starting with json: or ref: anywhere in v. */
function holdsReference(v: JsonValue): boolean {
  if (typeof v === "string") return v.startsWith("json:") || v.startsWith("ref:");
  if (Array.isArray(v)) return v.some(holdsReference);
  if (isObj(v)) return Object.values(v).some(holdsReference);
  return false;
}

const isReference = (v: JsonValue | undefined) => typeof v === "string" && (v.startsWith("json:") || v.startsWith("ref:"));
const scalarArray = (v: JsonValue | undefined) => Array.isArray(v) && v.every((x) => x === null || typeof x !== "object");

/** store_value walks lower-cased object members split at dots: each segment must survive that. */
const addressable = (segs: JsonPath) => segs.length > 0 && segs.every((s) => typeof s === "string" && s !== "" && !s.includes(".") && asciiLower(s) === s);

/** The overridden member below the object at a: up to the first array-valued member. */
function memberBelow(a: JsonPath, path: JsonPath): JsonPath {
  const rest = path.slice(a.length);
  const i = rest.findIndex((s) => typeof s === "number");
  return i < 0 ? rest : rest.slice(0, i);
}

/**
 * The variant member for a differing leaf. In order:
 * 1. the nearest ancestor object with a qid (equal in every product, and the object collect_qids
 *    finds by it, see KeyContext.qidAt): `<qid>.<member>`;
 * 2. the top level, `<member>`, when the path holds no array, the first array is below a nested
 *    object member (`projection.bbox`), or the top-level member is an array of scalars (R7);
 * 3. a new qid on the nearest enclosing array element object (a layer or view), which changes
 *    the output.
 * When the path below the object passes through an array, the whole first array-valued member is
 * overridden (R6). A value that is not itself a json:/ref: string is applied after the includes,
 * so it must not hold one. Blocked otherwise (e.g. inside a top-level array of objects).
 */
export function chooseVariantKey(ctx: KeyContext, path: JsonPath): KeyChoice {
  if (path[0] === "title" || path[0] === "abstract") return { kind: "lead" };
  if (path[path.length - 1] === "qid") return { kind: "blocked", reason: `the products differ in the qid at ${showPath(path)}` };
  if (path[0] === "name") return { kind: "blocked", reason: "the products differ in their top-level `name`, which a variant cannot override" };
  const storable = (vp: JsonPath) => ctx.values(vp).every((v) => v !== undefined && (isReference(v) || !holdsReference(v)));
  const all = ctx.allQids ?? new Set(ctx.rawQids.keys());
  let winners: Map<string, string> | undefined;
  const qidOf = (a: JsonPath): string | undefined => {
    const o = valueAt(ctx.base, a);
    const q = isObj(o) ? o.qid : undefined;
    if (typeof q !== "string" || q === "" || q.includes(".") || ctx.differs([...a, "qid"])) return undefined;
    if (ctx.qidAt !== undefined) return ctx.qidAt(a);
    const l = asciiLower(q);
    winners ??= qidWinners(ctx.base);
    return winners.get(l) === JSON.stringify(a) ? l : undefined;
  };
  for (let n = path.length - 1; n >= 1; n--) {
    const a = path.slice(0, n);
    const q = qidOf(a);
    if (q === undefined) continue;
    const m = memberBelow(a, path);
    if (addressable(m) && storable([...a, ...m])) return { kind: "key", key: [q, ...m].join("."), valuePath: [...a, ...m] };
  }
  const m = memberBelow([], path);
  const top = m.length === path.length || m.length >= 2 || ctx.values(m).every(scalarArray);
  if (top && addressable(m) && !all.has(m[0] as string) && storable(m)) {
    return { kind: "key", key: m.join("."), valuePath: m };
  }
  let n = path.length - 1;
  while (n >= 1 && !(typeof path[n - 1] === "number" && isObj(valueAt(ctx.base, path.slice(0, n))))) n--;
  if (n < 1) return { kind: "blocked", reason: `they differ at ${showPath(path)}, inside a top-level array of objects with no layer object to address it from` };
  const a = path.slice(0, n);
  const own = valueAt(ctx.base, a);
  if (isObj(own) && Object.hasOwn(own, "qid")) {
    return { kind: "blocked", reason: `the qid of ${showPath(a)} does not address it uniquely (the server would find another object by it), and it cannot be replaced` };
  }
  const am = memberBelow(a, path);
  if (!addressable(am)) return { kind: "blocked", reason: `the setting ${showPath(path)} cannot be addressed by a variant key (upper case or a dot in a name)` };
  if (!storable([...a, ...am])) return { kind: "blocked", reason: `the differing array ${showPath([...a, ...am])} holds json:/ref: references, which a variant value cannot carry` };
  return { kind: "add-qid", at: a, member: am };
}
