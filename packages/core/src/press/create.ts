// New press content: a page-only product (press-layers.md; WMS test product press_page.json) and a fresh layer
// of each press layer type with the settings it needs to render (agreed with the WMS side, 2026-11-25).

import type { JsonEdit } from "../jsondoc/edit.js";
import type { JsonValue } from "../types.js";
import { findNode, pressTree, walk, type PressNode } from "./model.js";
import type { PressEditResult } from "./edits.js";

type Obj = { [k: string]: JsonValue };
const isObj = (v: JsonValue | undefined): v is Obj => typeof v === "object" && v !== null && !Array.isArray(v);

/** Common trim sizes in millimetres (width × height, portrait). */
export const PAGE_SIZES: Record<string, [number, number]> = {
  A3: [297, 420],
  A4: [210, 297],
  A5: [148, 210],
  Tabloid: [280, 400],
};

export interface NewPressProductOptions {
  title: string;
  /** the default language of texts, e.g. "fi" */
  language: string;
  /** the trim size in `unit` */
  width: number;
  height: number;
  unit: "mm" | "pt";
  bleed?: number;
  cropMarks?: boolean;
  /** the default data producer */
  producer?: string;
  tz?: string;
}

/** Points per unit. */
const PT: Record<"mm" | "pt", number> = { mm: 72 / 25.4, pt: 1 };
const round4 = (n: number) => Math.round(n * 10_000) / 10_000;

/** The file name of a new product, or why it cannot be one: letters, digits, `_` and `-`, no extension. */
export function productNameProblem(name: string): string | undefined {
  if (name === "") return "Enter a name";
  if (name.endsWith(".json")) return "Leave out .json";
  if (!/^[A-Za-z0-9][A-Za-z0-9_-]*$/.test(name)) return "Use letters, digits, _ and - (starting with a letter or a digit)";
  if (name.length > 100) return "The name is too long";
  return undefined;
}

/** Why the page options cannot make a product, if they cannot. */
export function pageProblem(o: Pick<NewPressProductOptions, "width" | "height" | "bleed">): string | undefined {
  if (!(Number.isFinite(o.width) && o.width > 0 && Number.isFinite(o.height) && o.height > 0)) return "The page width and height must be positive numbers";
  if (o.bleed !== undefined && !(Number.isFinite(o.bleed) && o.bleed >= 0)) return "The bleed must be zero or more";
  return undefined;
}

/**
 * A page-only press product: `press.page` sets the size (no product width/height, no projection), and a white
 * `rect` the size of the trim (in points, from its top left corner) is the paper.
 */
export function newPressProduct(o: NewPressProductOptions): Obj {
  const page: Obj = { width: o.width, height: o.height, unit: o.unit };
  if (o.bleed !== undefined) page.bleed = o.bleed;
  if (o.cropMarks !== undefined) page.crop_marks = o.cropMarks;
  const k = PT[o.unit];
  const out: Obj = { title: o.title, language: o.language };
  if (o.producer) out.producer = o.producer;
  out.press = { tz: o.tz ?? "Europe/Helsinki", page };
  out.views = [{ qid: "page", layers: [
    { qid: "paper", layer_type: "tag", tag: "rect", attributes: { x: 0, y: 0, width: round4(o.width * k), height: round4(o.height * k), fill: "white" } },
  ] }];
  return out;
}

/** The text of a new product file (one-space indentation, as the press products). */
export const newPressProductText = (o: NewPressProductOptions): string => `${JSON.stringify(newPressProduct(o), null, 1)}\n`;

/** The kinds of layer "Add layer" offers, in menu order. */
export const NEW_LAYER_KINDS = ["textblock", "timetext", "image", "table", "chart", "extreme", "group"] as const;
export type NewLayerKind = (typeof NEW_LAYER_KINDS)[number];
export const NEW_LAYER_LABELS: Record<NewLayerKind, string> = {
  textblock: "Text block", timetext: "Time text", image: "Image (symbol)", table: "Table", chart: "Chart", extreme: "Extreme value", group: "Group",
};

// the starting values of press-layers.md 17.2
const FONT_SIZE = 10;
const FONT: Obj = { "font-family": "Roboto", "font-size": `${FONT_SIZE}px` };
const PLACEHOLDER: Record<string, string> = { fi: "Teksti", sv: "Text", en: "Text" };
const HELSINKI = { name: "Helsinki", longitude: 24.94, latitude: 60.17 };

/**
 * A fresh layer of the kind with its top left corner at (x, y), with what it needs to render; an image needs a
 * symbol name; texts are in the product language. A time text is placed by its baseline: one font size lower.
 */
export function newLayer(kind: NewLayerKind, qid: string, x: number, y: number, symbol?: string, language = "fi"): Obj {
  switch (kind) {
    case "textblock":
      return { qid, layer_type: "textblock", x, y, width: 100, text: { [language]: PLACEHOLDER[language] ?? "Text" }, attributes: { ...FONT } };
    case "timetext":
      return { qid, layer_type: "timetext", x, y: Math.round((y + FONT_SIZE) * 10) / 10, attributes: { ...FONT } };
    case "image":
      return { qid, layer_type: "image", symbol: symbol ?? "", x, y, width: 100 };
    case "table":
      // a small forecast table: three towns × today and the next two days at 12, with the town names and weekdays
      return {
        qid, layer_type: "table", x, y,
        locations: [{ ...HELSINKI }, { name: "Tampere", longitude: 23.76, latitude: 61.5 }, { name: "Oulu", longitude: 25.47, latitude: 65.01 }],
        times: { days: [0, 1, 2], hour: 12 },
        geometry: { row_height: 14, column_width: 36, header_column_width: 60, header_row_height: 14 },
        column_header: { format: "%a", dx: 18, dy: 10 },
        row_header: { dy: 10 },
        cells: [{ type: "number", parameter: "Temperature", dx: 18, dy: 10, format: { precision: 0, plus: "always" } }],
        attributes: { ...FONT },
      };
    case "chart":
      return {
        qid, layer_type: "chart", x, y, width: 200, height: 100,
        location: { ...HELSINKI },
        series: [{ parameter: "Temperature", type: "line" }],
        title: { text: "Temperature" },
        attributes: { "font-family": "sans-serif", "font-size": 9 },
      };
    case "extreme":
      // the warmest place of the product data at noon, as a value with a sign and a unit
      return { qid, layer_type: "extreme", x, y: Math.round((y + FONT_SIZE) * 10) / 10, parameter: "Temperature", function: "max",
        format: { precision: 1, plus: "always", suffix: "°C" }, attributes: { ...FONT } };
    case "group":
      return { qid, layer_type: "group", x, y, layers: [] };
  }
}

/** A qid not used in the product: base, else base_2, base_3, … */
export function unusedQid(product: JsonValue, base: string): string {
  const used = new Set<string>();
  for (const n of walk(pressTree(product))) if (n.qid) used.add(n.qid);
  if (!used.has(base)) return base;
  for (let i = 2; ; i++) if (!used.has(`${base}_${i}`)) return `${base}_${i}`;
}

/** Where a new layer goes: inside a group or view (`into`), after a layer (`after`), else on top of the first view. */
export interface AddWhere { into?: string; after?: string }

/**
 * Adds a fresh layer: appended to the `layers` of the group or view `into`, or inserted right after the layer
 * `after` among its siblings, else appended to the first view. Appended layers are drawn on top.
 */
export function addLayerEdits(product: JsonValue, kind: NewLayerKind, where: AddWhere, at: [number, number] = [20, 20], symbol?: string): PressEditResult & { qid?: string } {
  if (kind === "image" && !symbol) return { ok: false, reason: "An image needs a symbol: the customer has no symbols" };
  const qid = unusedQid(product, kind);
  const language = isObj(product) && typeof product.language === "string" ? product.language : "fi";
  return insertLayerEdits(product, newLayer(kind, qid, at[0], at[1], symbol, language), where);
}

/** The press blocks "Add block" offers (press blocks design 2026-11-26). */
export type NewBlockKind = "map" | "superblock";

/** Adds a block made by `make` from a fresh qid (`base`, else the kind), placed as addLayerEdits places a layer. */
export function addBlockEdits(product: JsonValue, kind: NewBlockKind, where: AddWhere, make: (qid: string) => Obj, base?: string): PressEditResult & { qid?: string } {
  return insertLayerEdits(product, make(unusedQid(product, base ?? kind)), where);
}

/**
 * Inserts a new layer value (with its qid): appended to the `layers` of the group or view `into`, or right after
 * the layer `after` among its siblings, else appended to the first view. Appended layers are drawn on top.
 */
export function insertLayerEdits(product: JsonValue, value: Obj, where: AddWhere): PressEditResult & { qid?: string } {
  const tree = pressTree(product);
  const qid = typeof value.qid === "string" ? value.qid : undefined;
  const arrayOf = (n: PressNode): JsonEdit | string => {
    if (n.layersFrom) return `The layers of ${n.qid} come from ${n.layersFrom}; add the layer there`;
    const v = n.path.reduce<JsonValue | undefined>((c, k) => (c !== null && typeof c === "object" ? (c as Record<string | number, JsonValue>)[k] : undefined), product);
    if (!isObj(v)) return `${n.qid ?? "The view"} is included from another file`;
    if (v.layers === undefined) return { op: "set", path: [...n.path, "layers"], value: [value] };
    if (!Array.isArray(v.layers)) return `${n.qid} has no layer list`;
    return { op: "insert", path: [...n.path, "layers"], index: v.layers.length, value };
  };
  let edit: JsonEdit | string;
  if (where.after !== undefined) {
    const n = findNode(tree, where.after);
    if (!n) return { ok: false, reason: `${where.after} is not written in the product file` };
    if (n.kind === "view") edit = arrayOf(n);
    else {
      const idx = n.path[n.path.length - 1] as number;
      edit = { op: "insert", path: n.path.slice(0, -1), index: idx + 1, value };
    }
  } else if (where.into !== undefined) {
    const n = findNode(tree, where.into);
    if (!n) return { ok: false, reason: `${where.into} is not written in the product file` };
    if (!n.group && n.kind !== "view") return { ok: false, reason: `${where.into} is not a group or a view` };
    edit = arrayOf(n);
  } else {
    const view = tree.find((n) => n.kind === "view" && !n.include);
    if (!view) {
      if (!isObj(product)) return { ok: false, reason: "The product is not a JSON object" };
      if (product.views !== undefined) return { ok: false, reason: "The product has no view written in the file to add to" };
      return { ok: true, ...(qid !== undefined ? { qid } : {}), edits: [{ op: "set", path: ["views"], value: [{ qid: unusedQid(product, "page"), layers: [value] }] }] };
    }
    edit = arrayOf(view);
  }
  if (typeof edit === "string") return { ok: false, reason: edit };
  return { ok: true, ...(qid !== undefined ? { qid } : {}), edits: [edit] };
}

/**
 * The edits that turn the text of a template into a new product: its own title, and `template.from` naming the
 * template, which keeps the customiser fields but leaves the copy out of the template list.
 */
export function fromTemplateEdits(title: string, templateFile: string): JsonEdit[] {
  return [
    { op: "set", path: ["title"], value: title },
    { op: "set", path: ["template", "from"], value: templateFile },
  ];
}

/**
 * The edits that make a copy of a press product a demo of its own: its own title; when the source is a template or a
 * copy of one, `template.from` names the source, which keeps the customiser fields but leaves the demo out of the
 * template list.
 */
export function demoCopyEdits(product: JsonValue, title: string, sourceFile: string): JsonEdit[] {
  const edits: JsonEdit[] = [{ op: "set", path: ["title"], value: title }];
  if (isObj(product) && isObj(product.template)) edits.push({ op: "set", path: ["template", "from"], value: sourceFile });
  return edits;
}

/**
 * A copy of the layer `qid` right after it: its qid and the qids of its inner layers new (`<qid>_2`, …), moved right by its
 * width and a gap of 10 (else by 20) so that it does not cover the original.
 */
export function duplicateEdits(product: JsonValue, qid: string): PressEditResult & { qid?: string } {
  const n = findNode(pressTree(product), qid);
  if (!n) return { ok: false, reason: `${qid} is not written in the product file` };
  const v = n.path.reduce<JsonValue | undefined>((c, k) => (c !== null && typeof c === "object" ? (c as Record<string | number, JsonValue>)[k] : undefined), product);
  if (!isObj(v)) return { ok: false, reason: `${qid} is included from another file` };
  const copy = structuredClone(v) as Obj;
  const used = new Set<string>();
  for (const m of walk(pressTree(product))) if (m.qid) used.add(m.qid);
  const fresh = (base: string) => { let q = base; for (let i = 2; used.has(q); i++) q = `${base.replace(/_\d+$/, "")}_${i}`; used.add(q); return q; };
  const rename = (o: JsonValue) => {
    if (Array.isArray(o)) { o.forEach(rename); return; }
    if (!isObj(o)) return;
    if (typeof o.qid === "string") o.qid = fresh(o.qid);
    if (Array.isArray(o.layers)) rename(o.layers);
  };
  rename(copy);
  const width = typeof copy.width === "number" ? copy.width : undefined;
  if (typeof copy.x === "number") copy.x = Math.round((copy.x + (width !== undefined ? width + 10 : 20)) * 10) / 10;
  else if (n.kind === "textblock" && Array.isArray(copy.shape)) copy.shape = (copy.shape as JsonValue[]).map((p) => (Array.isArray(p) && typeof p[0] === "number" ? [p[0] + 20, p[1]!] : p));
  return insertLayerEdits(product, copy, { after: qid });
}
