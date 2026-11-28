// Renaming a layer of a press product (its qid) with everything in the product that names it: the template fields
// (and their `also` entries), the set keys of the enclosing repeats' copies (`<qid>.<path>`, and inside a nested
// repeat's copies `<inner repeat>.copies.<i>.set.<qid>.<path>`), and the template field paths into those sets.

import type { JsonEdit } from "../jsondoc/edit.js";
import type { JsonValue } from "../types.js";
import type { PressEditResult } from "./edits.js";
import { findNode, pressTree, valueAt } from "./model.js";

type Obj = { [k: string]: JsonValue };
const isObj = (v: JsonValue | undefined): v is Obj => typeof v === "object" && v !== null && !Array.isArray(v);
const NAME = /^[A-Za-z_][A-Za-z0-9_-]*$/;

/** Every qid written in the product's layers. */
function usedQids(product: JsonValue): Set<string> {
  const out = new Set<string>();
  const walk = (v: JsonValue | undefined) => {
    if (Array.isArray(v)) v.forEach(walk);
    else if (isObj(v)) {
      if (typeof v.qid === "string") out.add(v.qid);
      walk(v.layers);
    }
  };
  if (isObj(product)) walk(product.views);
  return out;
}

/** Edits renaming the layer `from` to `to` and what names it, or why it cannot be renamed. */
export function renameEdits(product: JsonValue, from: string, to: string): PressEditResult {
  const node = findNode(pressTree(product), from);
  if (!node) return { ok: false, reason: `${from} is not written in the product file` };
  if (to === from) return { ok: true, edits: [] };
  if (!NAME.test(to)) return { ok: false, reason: "A name is letters, digits, _ and -, starting with a letter or _" };
  if (usedQids(product).has(to)) return { ok: false, reason: `The name ${to} is already in use in this product` };
  const esc = from.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const re = new RegExp(`(^|\\.set\\.)${esc}\\.`, "g");
  const renamed = (k: string) => k.replace(re, `$1${to}.`);
  const edits: JsonEdit[] = [{ op: "set", path: [...node.path, "qid"], value: to }];

  // the copies of the enclosing repeats
  const repeats = new Set<string>();
  for (let p = node.parent; p; p = p.parent) {
    if (p.kind !== "repeat") continue;
    if (p.qid !== undefined) repeats.add(p.qid);
    const copies = valueAt(product, [...p.path, "copies"]);
    if (!Array.isArray(copies)) continue;
    copies.forEach((c, i) => {
      if (!isObj(c) || !isObj(c.set)) return;
      const keys = Object.keys(c.set);
      if (!keys.some((k) => renamed(k) !== k)) return;
      const set: Obj = {};
      for (const k of keys) set[renamed(k)] = c.set[k]!;
      edits.push({ op: "set", path: [...p.path, "copies", i, "set"], value: set });
    });
  }

  // the template fields
  const fields = isObj(product) && isObj(product.template) && Array.isArray(product.template.fields) ? product.template.fields : [];
  fields.forEach((f, i) => {
    if (!isObj(f)) return;
    if (f.qid === from) edits.push({ op: "set", path: ["template", "fields", i, "qid"], value: to });
    if (typeof f.qid === "string" && repeats.has(f.qid) && Array.isArray(f.path) && f.path.some((s) => typeof s === "string" && renamed(s) !== s))
      edits.push({ op: "set", path: ["template", "fields", i, "path"], value: f.path.map((s) => (typeof s === "string" ? renamed(s) : s)) });
    if (Array.isArray(f.also)) f.also.forEach((a, j) => {
      if (!isObj(a)) return;
      if (a.qid === from) edits.push({ op: "set", path: ["template", "fields", i, "also", j, "qid"], value: to });
      if (typeof a.qid === "string" && repeats.has(a.qid) && Array.isArray(a.path) && a.path.some((s) => typeof s === "string" && renamed(s) !== s))
        edits.push({ op: "set", path: ["template", "fields", i, "also", j, "path"], value: a.path.map((s) => (typeof s === "string" ? renamed(s) : s)) });
    });
  });
  return { ok: true, edits };
}
