import { parseJsonDoc, type JsonDoc } from "../jsondoc/parse.js";
import type { JsonPath, JsonValue } from "../types.js";
import { compareBytes } from "../util/compare.js";
import type { OpFailCode, OpResult } from "./layers.js";

const isObj = (v: unknown): v is { [k: string]: JsonValue } => typeof v === "object" && v !== null && !Array.isArray(v);
const fail = (reason: string, code: OpFailCode): OpResult => ({ ok: false, reason, code });
const LEAD = ["name", "title", "abstract"];

export interface VariantTable {
  columns: string[];
  rows: { index: number; values: Record<string, JsonValue> }[];
}

function parse(text: string): JsonDoc | undefined {
  const doc = parseJsonDoc(text);
  return doc.issues.some((i) => i.code === "json-syntax") || doc.value === undefined ? undefined : doc;
}

/** The variants of the product text as rows; columns are name, title, abstract, then the other keys alphabetically. */
export function variantTable(productText: string): VariantTable {
  const doc = parse(productText);
  const root = doc?.value;
  const variants = isObj(root) ? root.variants : undefined;
  if (!Array.isArray(variants)) return { columns: [], rows: [] };
  const keys = new Set<string>();
  const rows: VariantTable["rows"] = [];
  variants.forEach((v, index) => {
    if (!isObj(v)) return;
    for (const k of Object.keys(v)) keys.add(k);
    rows.push({ index, values: { ...v } });
  });
  const rest = [...keys].filter((k) => !LEAD.includes(k)).sort(compareBytes);
  return { columns: [...LEAD.filter((k) => keys.has(k)), ...rest], rows };
}

/** Set (or, with undefined, remove) a member of variants[variantIndex]. */
export function setVariantValue(productText: string, variantIndex: number, key: string, value: JsonValue | undefined): OpResult {
  const doc = parse(productText);
  if (!doc) return fail("syntax error in file", "syntax");
  const root = doc.value;
  const variants = isObj(root) ? root.variants : undefined;
  const variant = Array.isArray(variants) ? variants[variantIndex] : undefined;
  if (!isObj(variant)) return fail("No such variant", "invalid-target");
  const path: JsonPath = ["variants", variantIndex, key];
  if (value === undefined) return { ok: true, edits: Object.hasOwn(variant, key) ? [{ op: "remove", path }] : [] };
  return { ok: true, edits: [{ op: "set", path, value }] };
}

/**
 * The variant member that overrides a setting below the layer with `qid`: `<qid>.<path>`. The
 * server's store_value (Spine::JSON expand) splits the key at dots and walks object members
 * only, so every path segment is a member name; array elements cannot be addressed and a
 * segment containing a dot cannot be written (both throw).
 */
export function variantOverrideKey(qid: string, path: JsonPath): string {
  if (qid === "" || qid.includes(".")) throw new Error(`Not a valid qid: '${qid}'`);
  if (path.length === 0) throw new Error("Parameter name cannot match qid exactly");
  for (const s of path) {
    if (typeof s === "number") throw new Error("A variant override cannot address an array element");
    if (s === "" || s.includes(".")) throw new Error(`A variant override cannot address the member '${s}'`);
  }
  return [qid, ...path].join(".");
}
