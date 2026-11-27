// The template block of a press product (editor metadata the renderer ignores): its title and description, and
// the fields the template customiser shows. A field names a setting by the qid of its layer (absent: the product
// root) and a dotted key inside it ("press.page.width", "cells.0.parameter").

import type { JsonEdit } from "../jsondoc/edit.js";
import { settingDoc, structSchema, typeForms, type SettingDoc } from "../schema/schema.js";
import type { JsonPath, JsonValue } from "../types.js";
import { pressTree, valueAt, walk, type PressNode } from "./model.js";

type Obj = { [k: string]: JsonValue };
const isObj = (v: JsonValue | undefined): v is Obj => typeof v === "object" && v !== null && !Array.isArray(v);

export interface TemplateField {
  label: string;
  qid?: string;
  key: string;
  /** the setting's path in the product, undefined when it cannot be found */
  path?: JsonPath;
  value?: JsonValue;
  doc?: SettingDoc;
  problem?: string;
  /** the index in template.fields */
  index: number;
  /**
   * The paths of the same setting in other layers (`also: [{qid, key}]`), written with the same value: one field for
   * the towns or the area of several maps that must agree.
   */
  linked?: JsonPath[];
}

export function templateInfo(product: JsonValue): { title?: string; description?: string; fieldCount: number } | undefined {
  if (!isObj(product) || !isObj(product.template)) return undefined;
  const t = product.template;
  return {
    ...(typeof t.title === "string" ? { title: t.title } : {}),
    ...(typeof t.description === "string" ? { description: t.description } : {}),
    fieldCount: Array.isArray(t.fields) ? t.fields.length : 0,
  };
}

const keyPath = (key: string): JsonPath => key.split(".").map((k) => (/^\d+$/.test(k) ? Number(k) : k));
const layerTypeOf = (v: JsonValue | undefined): string | undefined =>
  isObj(v) ? (typeof v.layer_type === "string" ? v.layer_type : v.tag !== undefined || v.tags !== undefined ? "tag" : undefined) : undefined;

/** The documentation of the setting at rel inside a layer of layerType (undefined: the product root). */
export function docAt(layerType: string | undefined, rel: JsonPath): SettingDoc | undefined {
  if (rel.length === 0 || typeof rel[0] !== "string") return undefined;
  let doc = settingDoc(layerType, rel[0]);
  let arrayStruct: string | undefined;
  for (const k of rel.slice(1)) {
    if (doc === undefined && arrayStruct === undefined) return undefined;
    if (typeof k === "number") { arrayStruct = typeForms(doc?.type).array; doc = undefined; if (!arrayStruct) return undefined; continue; }
    const struct = arrayStruct ?? typeForms(doc?.type).object;
    arrayStruct = undefined;
    doc = struct === undefined ? undefined : structSchema(struct)?.settings[k];
  }
  return doc;
}

/** The node whose settings a field names: the layer or view with the qid, else the product root. */
function base(tree: PressNode[], qid: string | undefined): PressNode | "root" | undefined {
  if (qid === undefined) return "root";
  for (const n of walk(tree)) if (n.qid === qid) return n;
  return undefined;
}

export function templateFields(product: JsonValue): TemplateField[] {
  if (!isObj(product) || !isObj(product.template) || !Array.isArray(product.template.fields)) return [];
  const tree = pressTree(product);
  return product.template.fields.map((f, index): TemplateField => {
    const o = isObj(f) ? f : {};
    const label = typeof o.label === "string" ? o.label : `Field ${index + 1}`;
    const key = typeof o.key === "string" ? o.key : "";
    const qid = typeof o.qid === "string" ? o.qid : undefined;
    const field: TemplateField = { label, key, index, ...(qid !== undefined ? { qid } : {}) };
    if (key === "") return { ...field, problem: "The field has no key" };
    const b = base(tree, qid);
    if (b === undefined) return { ...field, problem: `No layer has the qid ${qid}` };
    const rel = keyPath(key);
    const path = b === "root" ? rel : [...b.path, ...rel];
    const layerType = b === "root" ? undefined : layerTypeOf(valueAt(product, b.path));
    const doc = docAt(layerType, rel);
    const value = valueAt(product, path);
    const linked: JsonPath[] = [];
    for (const a of Array.isArray(o.also) ? o.also : []) {
      const ao = isObj(a) ? a : {};
      const aqid = typeof ao.qid === "string" ? ao.qid : undefined;
      const akey = typeof ao.key === "string" && ao.key !== "" ? ao.key : key;
      const ab = base(tree, aqid);
      if (ab === undefined) return { ...field, problem: `No layer has the qid ${aqid} (also)` };
      linked.push(ab === "root" ? keyPath(akey) : [...ab.path, ...keyPath(akey)]);
    }
    return { ...field, path, ...(value !== undefined ? { value } : {}), ...(doc ? { doc } : {}), ...(linked.length ? { linked } : {}) };
  });
}

const samePath = (a: JsonPath, b: JsonPath) => a.length === b.length && a.every((s, i) => s === b[i]);

export function isExposed(product: JsonValue, path: JsonPath): boolean {
  return templateFields(product).some((f) => f.path !== undefined && samePath(f.path, path));
}

/**
 * Edits that expose the setting at path as a template field with the label, or (label undefined) remove the
 * field that exposes it. A setting inside a layer with a qid is named by the qid, else by its product path.
 */
export function exposeEdits(product: JsonValue, path: JsonPath, label: string | undefined): { ok: true; edits: JsonEdit[] } | { ok: false; reason: string } {
  const fields = templateFields(product);
  const existing = fields.find((f) => f.path !== undefined && samePath(f.path, path));
  if (label === undefined) {
    if (!existing) return { ok: false, reason: "The setting is not a template field" };
    return { ok: true, edits: [{ op: "remove", path: ["template", "fields", existing.index] }] };
  }
  if (existing) return { ok: false, reason: `The setting is already the template field "${existing.label}"` };
  // The server's JSON preprocessing expands strings starting with json: (include) or ref: anywhere in the product.
  if (/^(json|ref):/.test(label)) return { ok: false, reason: "A label must not start with json: or ref:" };
  // The innermost layer or view with a qid that contains the path.
  let owner: PressNode | undefined;
  for (const n of walk(pressTree(product))) if (n.qid !== undefined && n.path.length < path.length && samePath(n.path, path.slice(0, n.path.length)) && (!owner || n.path.length > owner.path.length)) owner = n;
  const rel = owner ? path.slice(owner.path.length) : path;
  const field: Obj = { label, ...(owner ? { qid: owner.qid! } : {}), key: rel.join(".") };
  const t = isObj(product) ? product.template : undefined;
  if (!isObj(t)) return { ok: true, edits: [{ op: "set", path: ["template"], value: { fields: [field] } }] };
  if (!Array.isArray(t.fields)) return { ok: true, edits: [{ op: "set", path: ["template", "fields"], value: [field] }] };
  return { ok: true, edits: [{ op: "insert", path: ["template", "fields"], index: t.fields.length, value: field }] };
}

/** The edits of a field applied to its linked settings too: each edit inside the field's path repeated under every linked path. */
export function linkedEdits(field: Pick<TemplateField, "path" | "linked">, edits: JsonEdit[]): JsonEdit[] {
  const path = field.path;
  if (!path || !field.linked?.length) return edits;
  const inside = (p: JsonPath) => p.length >= path.length && samePath(p.slice(0, path.length), path);
  return edits.flatMap((e) => (inside(e.path) ? [e, ...field.linked!.map((l) => ({ ...e, path: [...l, ...e.path.slice(path.length)] }) as JsonEdit)] : [e]));
}
