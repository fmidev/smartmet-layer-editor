// Variant scope (spec §4.7): an edit of a base-layer value made while a variant is selected is written
// either to the base (all variants) or, for this variant only, as the variant member
// `<qid>.<path below the layer>` (variantOverrideKey) of variants[index].
import { addQid, parseJsonDoc, setVariantValue, suggestQid, variantOverrideKey, type JsonEdit, type JsonPath, type JsonValue } from "@smartmet-layer-editor/core";

export type ScopePlan =
  | { ok: true; edits: JsonEdit[] }
  | { ok: false; reason: string }
  /** the edited layer has no qid: add `suggest` (or another) first */
  | { ok: false; needsQid: { layer: JsonPath; suggest: string } };

const isObj = (v: unknown): v is { [k: string]: JsonValue } => typeof v === "object" && v !== null && !Array.isArray(v);
const same = (a: JsonPath, b: JsonPath) => a.length === b.length && a.every((x, i) => x === b[i]);

function valueAt(root: JsonValue | undefined, path: JsonPath): JsonValue | undefined {
  let v: unknown = root;
  for (const s of path) {
    if (v === null || typeof v !== "object") return undefined;
    v = (v as Record<string | number, unknown>)[s];
  }
  return v as JsonValue | undefined;
}

/** The innermost layer (`…layers[n]`) of the product file that `path` is inside; undefined outside layers, variants and styles. */
export function baseLayerOf(path: JsonPath): JsonPath | undefined {
  if (path[0] === "variants" || path[0] === "styles") return undefined;
  for (let i = path.length - 1; i >= 1; i--) if (typeof path[i] === "number" && path[i - 1] === "layers") return path.slice(0, i + 1);
  return undefined;
}

/** Edits that change a value inside a base layer (they ask for the variant scope). */
export const touchesBaseLayers = (edits: JsonEdit[]): boolean => edits.some((e) => { const l = baseLayerOf(e.path); return l !== undefined && e.path.length > l.length; });

/**
 * The edits that make `edits` (made against `text`) apply to variants[variant] only: each change below a
 * layer becomes setVariantValue(<qid>.<path>); other edits are kept. `added` adds that qid to that layer
 * first (in the same batch). Refused for removals, insertions, array elements and whole layers.
 */
export function variantOnlyEdits(text: string, edits: JsonEdit[], variant: number, qids: Set<string>, added?: { layer: JsonPath; qid: string }): ScopePlan {
  const root = parseJsonDoc(text).value;
  const out: JsonEdit[] = [];
  if (added) {
    const r = addQid(text, added.layer, added.qid);
    if (!r.ok) return { ok: false, reason: r.reason };
    out.push(...r.edits);
  }
  let missing: JsonPath | undefined;
  for (const e of edits) {
    const layer = baseLayerOf(e.path);
    if (!layer) { out.push(e); continue; }
    const rel = e.path.slice(layer.length);
    if (rel.length === 0) return { ok: false, reason: "A whole layer cannot be replaced for one variant only" };
    if (e.op !== "set") return { ok: false, reason: "Removing or inserting cannot be limited to one variant (a variant can only set values)" };
    const lv = valueAt(root, layer);
    const qid = added && same(added.layer, layer) ? added.qid : isObj(lv) && typeof lv.qid === "string" && lv.qid !== "" ? lv.qid : undefined;
    if (qid === undefined) {
      if (missing && !same(missing, layer)) return { ok: false, reason: "The edit changes several layers without a qid; add qids to them first" };
      missing = layer;
      continue;
    }
    let key: string;
    try { key = variantOverrideKey(qid, rel); } catch (err) { return { ok: false, reason: err instanceof Error ? err.message : String(err) }; }
    const r = setVariantValue(text, variant, key, e.value);
    if (!r.ok) return { ok: false, reason: r.reason };
    out.push(...r.edits);
  }
  if (missing) return { ok: false, needsQid: { layer: missing, suggest: suggestQid(valueAt(root, missing) ?? {}, qids) } };
  return { ok: true, edits: out };
}

/**
 * The override keys (`<qid>.<path>`) of `edits` that variants[variant] sets itself (the key or a prefix
 * of it), so an "All variants" edit of the base stays invisible in that variant; `count`: how many
 * variants override any of them.
 */
export function overriddenKeys(text: string, edits: JsonEdit[], variant: number): { keys: string[]; count: number } {
  const root = parseJsonDoc(text).value;
  const variants = isObj(root) && Array.isArray(root.variants) ? root.variants : [];
  const wanted: string[] = [];
  for (const e of edits) {
    const layer = baseLayerOf(e.path);
    if (!layer) continue;
    const rel = e.path.slice(layer.length);
    const lv = valueAt(root, layer);
    const qid = isObj(lv) && typeof lv.qid === "string" && lv.qid !== "" ? lv.qid : undefined;
    if (qid === undefined || rel.length === 0) continue;
    // up to the first array index: an override can only address object members
    const members: string[] = [];
    for (const s of rel) { if (typeof s === "number") break; members.push(s); }
    if (members.length > 0) wanted.push([qid, ...members].join("."));
  }
  const overrides = (v: JsonValue | undefined, key: string) => isObj(v) && Object.keys(v).some((k) => k === key || key.startsWith(`${k}.`));
  const keys = [...new Set(wanted.filter((k) => overrides(variants[variant], k)))];
  const count = keys.length === 0 ? 0 : variants.filter((v) => keys.some((k) => overrides(v, k))).length;
  return { keys, count };
}
