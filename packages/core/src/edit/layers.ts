import { createScanner, SyntaxKind } from "jsonc-parser";
import { parseJsonDoc, locatePath, type JsonDoc } from "../jsondoc/parse.js";
import type { JsonEdit } from "../jsondoc/edit.js";
import type { JsonPath, JsonValue } from "../types.js";

export type OpFailCode = "not-in-file" | "duplicate-qid" | "invalid-target" | "syntax";
export type OpResult = { ok: true; edits: JsonEdit[] } | { ok: false; reason: string; code?: OpFailCode };

const NOT_IN_FILE = "This layer is defined in an included file; open that file to change it";
const HAS_COMMENTS = "This layer contains comments; move it in the file itself";

const fail = (reason: string, code?: OpFailCode): OpResult => (code ? { ok: false, reason, code } : { ok: false, reason });
const isObj = (v: unknown): v is { [k: string]: JsonValue } => typeof v === "object" && v !== null && !Array.isArray(v);

function parse(text: string): JsonDoc | OpResult {
  const doc = parseJsonDoc(text);
  if (doc.issues.some((i) => i.code === "json-syntax") || doc.value === undefined) return fail("syntax error in file");
  return doc;
}
const isFail = (x: JsonDoc | OpResult): x is OpResult => "ok" in x;

function hasComments(doc: JsonDoc, path: JsonPath): boolean {
  const span = locatePath(doc, path);
  if (!span) return false;
  const sc = createScanner(doc.text.slice(span.offset, span.offset + span.length), false);
  for (let k = sc.scan(); k !== SyntaxKind.EOF; k = sc.scan())
    if (k === SyntaxKind.LineCommentTrivia || k === SyntaxKind.BlockCommentTrivia) return true;
  return false;
}

function collectQids(v: JsonValue | undefined, out: Set<string>): Set<string> {
  if (Array.isArray(v)) for (const x of v) collectQids(x, out);
  else if (isObj(v))
    for (const [k, x] of Object.entries(v)) {
      if (k === "qid" && typeof x === "string") out.add(x);
      else collectQids(x, out);
    }
  return out;
}

type Probe = { kind: "found"; value: JsonValue } | { kind: "include" } | { kind: "absent" };

/** Walk path; "include" when it ends at or passes through a string (a json: include), "absent" when missing. */
function probe(root: JsonValue | undefined, path: JsonPath): Probe {
  let cur: unknown = root;
  for (const s of path) {
    if (typeof cur === "string") return { kind: "include" };
    if (typeof s === "number") cur = Array.isArray(cur) ? cur[s] : undefined;
    else cur = isObj(cur) ? cur[s] : undefined;
    if (cur === undefined) return { kind: "absent" };
  }
  return typeof cur === "string" ? { kind: "include" } : { kind: "found", value: cur as JsonValue };
}

/** The layer object at path, or a refusal (not-in-file only when the path goes through a json: include). */
function layerAt(doc: JsonDoc, path: JsonPath): { value: JsonValue; arr: JsonPath; index: number } | OpResult {
  const last = path[path.length - 1];
  if (typeof last !== "number") return fail("Not a layer path", "invalid-target");
  const p = probe(doc.value, path);
  if (p.kind === "include") return fail(NOT_IN_FILE, "not-in-file");
  if (p.kind === "absent") return fail("No layer at this position", "invalid-target");
  return { value: p.value, arr: path.slice(0, -1), index: last };
}
const isLayerFail = (x: object): x is OpResult => "ok" in x;

function arrayAt(doc: JsonDoc, path: JsonPath): JsonValue[] | OpResult {
  const p = probe(doc.value, path);
  if (p.kind === "include") return fail(NOT_IN_FILE, "not-in-file");
  if (p.kind === "absent") return fail("No layers array at this position", "invalid-target");
  if (!Array.isArray(p.value)) return fail("Target is not a layers array", "invalid-target");
  return p.value;
}

/** Insert a layer into the layers array at parent, at index (0..length). */
export function addLayer(text: string, parent: JsonPath, index: number, layer: JsonValue): OpResult {
  const doc = parse(text);
  if (isFail(doc)) return doc;
  const arr = arrayAt(doc, parent);
  if (!Array.isArray(arr)) return arr;
  if (!Number.isInteger(index) || index < 0 || index > arr.length) return fail(`Index out of range: ${index}`, "invalid-target");
  return { ok: true, edits: [{ op: "insert", path: parent, index, value: layer }] };
}

/** Every `qid` and `id` string member below v, lower-cased: both are written as SVG ids, so they share one namespace. */
function collectNames(v: JsonValue | undefined, out: Set<string>): Set<string> {
  if (Array.isArray(v)) for (const x of v) collectNames(x, out);
  else if (isObj(v))
    for (const [k, x] of Object.entries(v)) {
      if ((k === "qid" || k === "id") && typeof x === "string") out.add(x.toLowerCase());
      else collectNames(x, out);
    }
  return out;
}

/**
 * The type of an isoband / isoline layer (here or nested) without a qid whose band ids are generated:
 * by `autoqid`, or by an `isolines` generator object (default pattern `isoline_{}`). The server writes
 * them as ids (`<band qid>` when the layer has no qid), and a copy cannot rename them: refused.
 */
function generatedBandIds(v: JsonValue): string | undefined {
  if (Array.isArray(v)) {
    for (const x of v) {
      const r = generatedBandIds(x);
      if (r !== undefined) return r;
    }
    return undefined;
  }
  if (!isObj(v)) return undefined;
  const type = v.layer_type;
  const noQid = typeof v.qid !== "string" || v.qid === "";
  if (noQid && (type === "isoband" || type === "isoline")) {
    if (typeof v.autoqid === "string" && v.autoqid !== "") return type;
    if (type === "isoline" && isObj(v.isolines)) return type;
  }
  for (const x of Object.values(v)) {
    const r = generatedBandIds(x);
    if (r !== undefined) return r;
  }
  return undefined;
}

/**
 * Insert a deep copy right after the original. Every qid and `id` in the copy gets `_copy`, `_copy2`…
 * until unique among the file's qids and ids and `taken` (e.g. every qid and id of the resolved
 * product, includes and variants included), compared case-insensitively. References inside the copy
 * to a renamed id (`url(#id)`, an href `#id`) follow the rename; references outside are untouched.
 */
export function duplicateLayer(text: string, layer: JsonPath, taken: Iterable<string> = []): OpResult {
  const doc = parse(text);
  if (isFail(doc)) return doc;
  const l = layerAt(doc, layer);
  if (isLayerFail(l)) return l;
  if (hasComments(doc, layer)) return fail(HAS_COMMENTS);
  const generated = generatedBandIds(l.value);
  if (generated !== undefined)
    return fail(`The ${generated} layer's band ids come from ${generated === "isoline" ? "autoqid or its isolines generator" : "autoqid"}, which a copy would repeat; add a qid to the layer first`, "invalid-target");
  const used = collectNames(doc.value, new Set());
  for (const t of taken) used.add(t.toLowerCase());
  const renamed = new Map<string, string>();
  const rename = (v: JsonValue): JsonValue => {
    if (Array.isArray(v)) return v.map(rename);
    if (!isObj(v)) return v;
    const o: { [k: string]: JsonValue } = {};
    for (const [k, x] of Object.entries(v)) {
      if ((k === "qid" || k === "id") && typeof x === "string") {
        let n = `${x}_copy`;
        for (let i = 2; used.has(n.toLowerCase()); i++) n = `${x}_copy${i}`;
        used.add(n.toLowerCase());
        if (!renamed.has(x)) renamed.set(x, n);
        o[k] = n;
      } else o[k] = rename(x);
    }
    return o;
  };
  const relink = (v: JsonValue, key?: string): JsonValue => {
    if (Array.isArray(v)) return v.map((x) => relink(x));
    if (isObj(v)) {
      const o: { [k: string]: JsonValue } = {};
      for (const [k, x] of Object.entries(v)) o[k] = k === "qid" || k === "id" ? x : relink(x, k);
      return o;
    }
    if (typeof v !== "string") return v;
    if ((key === "href" || key === "xlink:href") && v.startsWith("#") && renamed.has(v.slice(1))) return `#${renamed.get(v.slice(1))}`;
    return v.replace(/url\(\s*#([^)?\s]+)/g, (m, id: string) => (renamed.has(id) ? m.slice(0, m.length - id.length) + renamed.get(id) : m));
  };
  const copy = relink(rename(structuredClone(l.value)));
  return { ok: true, edits: [{ op: "insert", path: l.arr, index: l.index + 1, value: copy }] };
}

export function deleteLayer(text: string, layer: JsonPath): OpResult {
  const doc = parse(text);
  if (isFail(doc)) return doc;
  const l = layerAt(doc, layer);
  if (isLayerFail(l)) return l;
  return { ok: true, edits: [{ op: "remove", path: layer }] };
}

/**
 * Move a layer to toParent (a layers array path) at toIndex. toIndex is the drop position counted in
 * the destination array BEFORE the removal: in [a,b,c,d], moving index 0 to toIndex 3 gives [b,c,a,d],
 * and moving index 3 to toIndex 0 gives [d,a,b,c]. Moving into itself or a descendant is refused.
 */
export function moveLayer(text: string, from: JsonPath, toParent: JsonPath, toIndex: number): OpResult {
  const doc = parse(text);
  if (isFail(doc)) return doc;
  const l = layerAt(doc, from);
  if (isLayerFail(l)) return l;
  const dest = arrayAt(doc, toParent);
  if (!Array.isArray(dest)) return dest;
  if (toParent.length >= from.length && from.every((s, i) => toParent[i] === s))
    return fail("A layer cannot be moved into itself", "invalid-target");
  if (!Number.isInteger(toIndex) || toIndex < 0 || toIndex > dest.length) return fail(`Index out of range: ${toIndex}`, "invalid-target");
  if (hasComments(doc, from)) return fail(HAS_COMMENTS);

  let target = toParent;
  let idx = toIndex;
  const sameArr = l.arr.length === toParent.length && l.arr.every((s, i) => toParent[i] === s);
  if (sameArr) {
    if (toIndex === l.index || toIndex === l.index + 1) return { ok: true, edits: [] };
    if (toIndex > l.index) idx = toIndex - 1;
  } else if (toParent.length > l.arr.length && l.arr.every((s, i) => toParent[i] === s)) {
    // Destination lies under a later sibling: that sibling's index shifts down after the removal.
    const seg = toParent[l.arr.length];
    if (typeof seg === "number" && seg > l.index) {
      target = [...toParent];
      target[l.arr.length] = seg - 1;
    }
  }
  return { ok: true, edits: [{ op: "remove", path: from }, { op: "insert", path: target, index: idx, value: structuredClone(l.value) }] };
}

export function addQid(text: string, layer: JsonPath, qid: string): OpResult {
  const doc = parse(text);
  if (isFail(doc)) return doc;
  const l = layerAt(doc, layer);
  if (isLayerFail(l)) return l;
  if (!isObj(l.value)) return fail("Layer is not an object", "invalid-target");
  if (l.value.qid !== undefined) return fail("This layer already has a qid", "invalid-target");
  if (collectQids(doc.value, new Set()).has(qid)) return fail(`The qid "${qid}" is already used in this product`, "duplicate-qid");
  return { ok: true, edits: [{ op: "set", path: [...layer, "qid"], value: qid }] };
}

/** `<layer_type>_<parameter lowercased alphanumerics>`, else `<layer_type>`; made unique with `_2`, `_3`… */
export function suggestQid(layer: JsonValue, existing: Set<string>): string {
  const o = isObj(layer) ? layer : {};
  const type = typeof o.layer_type === "string" && o.layer_type ? o.layer_type : "layer";
  const param = typeof o.parameter === "string" ? o.parameter.toLowerCase().replace(/[^a-z0-9]/g, "") : "";
  const base = param ? `${type}_${param}` : type;
  if (!existing.has(base)) return base;
  for (let i = 2; ; i++) if (!existing.has(`${base}_${i}`)) return `${base}_${i}`;
}
