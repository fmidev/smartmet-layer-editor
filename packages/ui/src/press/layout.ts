// Editor suggestions, part A: analyses of the rendered page in the browser (the press canvas, with `data-qid`
// marks). Overlapping symbols and numbers (screen boxes in a grid index), text wider than its table column or
// outside its text block or shape, jagged contours and speckles (the path data, thresholds calibrated on the
// converted partials). Nothing is requested from the server.

import {
  jaggedness, LAYOUT_THRESHOLDS, parameterClass, pathRings, printedStylePresets, shapeOf, speckles, SUGGESTION_THRESHOLDS,
  type EditorSuggestion, type JsonEdit, type JsonValue, type PressNode,
} from "@smartmet-layer-editor/core";
import { nodeOfMark } from "./select";

type Obj = { [k: string]: JsonValue };
const isObj = (v: JsonValue | undefined): v is Obj => typeof v === "object" && v !== null && !Array.isArray(v);
const valueAt = (root: JsonValue, path: (string | number)[]): JsonValue | undefined =>
  path.reduce<JsonValue | undefined>((c, k) => (Array.isArray(c) ? c[k as number] : isObj(c) ? c[k as string] : undefined), root);
const num = (v: JsonValue | undefined) => (typeof v === "number" && Number.isFinite(v) ? v : undefined);

export interface LayoutInput {
  svg: SVGSVGElement;
  root: JsonValue;
  index: Map<string, PressNode>;
  /** the browser draws text with other fonts than the server: text results are approximate */
  approximateText: boolean;
  /** the customer's area presets: the grid producer of a weathermap's area */
  areas?: { name: string; gridProducer?: string }[];
  /** the width of a text drawn as the sample text is (its font), in page units; default: a copy measured on the page */
  measure?: (sample: SVGTextElement, text: string) => number | undefined;
}

/** A copy of the sample with the text, measured where the sample is, then removed. */
function measureOnPage(sample: SVGTextElement, text: string): number | undefined {
  const copy = sample.cloneNode(false) as SVGTextElement;
  copy.textContent = text;
  copy.setAttribute("visibility", "hidden");
  sample.parentNode?.insertBefore(copy, sample);
  try { const b = copy.getBBox(); return b.width > 0 ? b.width : undefined; } catch { return undefined; } finally { copy.remove(); }
}

interface Box { x: number; y: number; w: number; h: number }
const DEFINITIONS = "defs, clipPath, mask, symbol, marker, pattern";

/** The page box of an element: its screen box in the units of the page (the viewBox). */
function pageBox(svg: SVGSVGElement, el: Element): Box | undefined {
  const s = svg.getBoundingClientRect();
  const vb = svg.viewBox?.baseVal;
  const k = vb && vb.width > 0 && s.width > 0 ? vb.width / s.width : 1;
  const r = el.getBoundingClientRect();
  if (!(r.width > 0 && r.height > 0)) return undefined;
  return { x: (r.left - s.left) * k, y: (r.top - s.top) * k, w: r.width * k, h: r.height * k };
}

const markOf = (el: Element): Element | null => el.closest("[data-qid]");

/** A readable name of a mark: a station's town name, else the text, else the mark. */
function nameOf(root: JsonValue, node: PressNode | undefined, mark: string, el: Element): string {
  const m = /\/(\d+)$/.exec(mark);
  const v = node ? valueAt(root, node.path) : undefined;
  if (m && isObj(v)) {
    const list = Array.isArray(v.towns) ? v.towns : Array.isArray(v.locations) ? v.locations : undefined;
    const t = list?.[Number(m[1])];
    if (isObj(t)) { const n = typeof t.display === "string" ? t.display : t.name; if (typeof n === "string") return n; }
  }
  if (el.tagName.toLowerCase() === "text" && el.textContent?.trim()) return `"${el.textContent.trim()}"`;
  return mark;
}

function overlaps(inp: LayoutInput, out: EditorSuggestion[]): void {
  const { svg, root, index } = inp;
  const vb = svg.viewBox?.baseVal;
  const pageArea = vb && vb.width > 0 ? vb.width * vb.height : Infinity;
  type Item = { el: Element; mark: string; markEl: Element; box: Box; node?: PressNode; text: boolean };
  const items: Item[] = [];
  for (const el of svg.querySelectorAll("use, image, text")) {
    if (el.closest(DEFINITIONS)) continue;
    const markEl = markOf(el);
    const mark = markEl?.getAttribute("data-qid");
    if (!markEl || !mark) continue;
    const node = nodeOfMark(index, mark);
    if (node && ["textblock", "table", "chart", "image"].includes(node.kind)) continue;
    const box = pageBox(svg, el);
    if (!box || box.w * box.h < 0.5 || box.w * box.h > pageArea * 0.02) continue;
    items.push({ el, mark, markEl, box, ...(node ? { node } : {}), text: el.tagName.toLowerCase() === "text" });
  }
  const CELL = 32;
  const grid = new Map<string, number[]>();
  items.forEach((it, i) => {
    for (let gx = Math.floor(it.box.x / CELL); gx <= Math.floor((it.box.x + it.box.w) / CELL); gx++)
      for (let gy = Math.floor(it.box.y / CELL); gy <= Math.floor((it.box.y + it.box.h) / CELL); gy++) {
        const k = `${gx},${gy}`;
        grid.set(k, [...(grid.get(k) ?? []), i]);
      }
  });
  const seen = new Set<string>();
  const groups = new Map<string, { node?: PressNode; pairs: string[]; text: boolean; w: number; h: number }>();
  for (const list of grid.values())
    for (let a = 0; a < list.length; a++)
      for (let b = a + 1; b < list.length; b++) {
        const i = list[a]!, j = list[b]!;
        const key = i < j ? `${i},${j}` : `${j},${i}`;
        if (seen.has(key)) continue;
        seen.add(key);
        const p = items[i]!, q = items[j]!;
        if (p.mark === q.mark || p.markEl.contains(q.markEl) || q.markEl.contains(p.markEl)) continue;
        // different points of one layer: the layers of a station (an arrow, its number, a symbol) are drawn over each other on purpose
        if (p.mark.replace(/\/\d+$/, "") !== q.mark.replace(/\/\d+$/, "")) continue;
        const ix = Math.min(p.box.x + p.box.w, q.box.x + q.box.w) - Math.max(p.box.x, q.box.x);
        const iy = Math.min(p.box.y + p.box.h, q.box.y + q.box.h) - Math.max(p.box.y, q.box.y);
        if (ix <= 0 || iy <= 0) continue;
        if (ix * iy < LAYOUT_THRESHOLDS.overlapShare * Math.min(p.box.w * p.box.h, q.box.w * q.box.h)) continue;
        const group = p.node?.qid ?? p.mark.replace(/\/\d+$/, "");
        const g = groups.get(group) ?? { ...(p.node ? { node: p.node } : {}), pairs: [], text: false, w: 0, h: 0 };
        g.w = Math.max(g.w, p.box.w, q.box.w);
        g.h = Math.max(g.h, p.box.h, q.box.h);
        const pair = `${nameOf(root, p.node, p.mark, p.el)} and ${nameOf(root, q.node, q.mark, q.el)}`;
        if (!g.pairs.includes(pair)) g.pairs.push(pair);
        g.text ||= p.text || q.text;
        groups.set(group, g);
      }
  for (const [group, g] of groups) {
    const n = g.pairs.length;
    const pairs = `${g.pairs.slice(0, 3).join("; ")}${n > 3 ? "; …" : ""}`;
    // a pointgrid thins by distance (12.7, by "any"): a point within the box of an already drawn one is left out
    const thin = g.node?.kind === "pointgrid" ? { by: "any", dx: Math.ceil(g.w), dy: Math.ceil(g.h) } : undefined;
    out.push({ id: `overlap:${group}`, kind: "overlap", group, ...(g.node?.qid ? { qid: g.node.qid } : {}), ...(g.node ? { path: g.node.path } : {}),
      title: `${n} overlap${n > 1 ? "s" : ""} of symbols or numbers`, basis: "computed", ...(g.text && inp.approximateText ? { approximate: true } : {}),
      detail: thin
        ? `${pairs}. Thinning by distance leaves out a point within ${thin.dx} × ${thin.dy} of one drawn before it, in the order of the locations: put the more important towns first. Or use a smaller symbol scale, or move one with dx/dy.`
        : `${pairs}. Leave out a town, use a smaller symbol scale, or move one with dx/dy.`,
      ...(thin && g.node ? { edits: [{ op: "set", path: [...g.node.path, "thin"], value: thin }], editLabel: `${group}: thin by distance` } : {}) });
  }
}

const pointIn = (x: number, y: number, poly: [number, number][]) => {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const [xi, yi] = poly[i]!, [xj, yj] = poly[j]!;
    if ((yi > y) !== (yj > y) && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
};
const fontSizeOf = (o: Obj): number => {
  const a = isObj(o.attributes) ? o.attributes["font-size"] : undefined;
  const v = typeof a === "number" ? a : typeof a === "string" ? parseFloat(a) : NaN;
  return Number.isFinite(v) && v > 0 ? (typeof a === "string" && /pt\s*$/.test(a) ? v * 4 / 3 : v) : 10;
};
const sizeEdits = (o: Obj, path: (string | number)[], px: number): JsonEdit[] =>
  isObj(o.attributes) ? [{ op: "set", path: [...path, "attributes", "font-size"], value: `${px}px` }] : [{ op: "set", path: [...path, "attributes"], value: { "font-size": `${px}px` } }];

function overflow(inp: LayoutInput, out: EditorSuggestion[]): void {
  const { svg, root, index } = inp;
  const approx = inp.approximateText ? { approximate: true } : {};
  for (const node of index.values()) {
    if (node.kind !== "textblock" && node.kind !== "table") continue;
    const o = valueAt(root, node.path);
    const g = node.qid ? [...svg.querySelectorAll("[data-qid]")].find((e) => e.getAttribute("data-qid") === node.qid) ?? null : null;
    if (!isObj(o) || !g || g.hasAttribute("transform")) continue;
    const texts = [...g.querySelectorAll("text")].filter((t) => !t.closest(DEFINITIONS));
    const bbox = (t: SVGTextElement) => { try { const b = t.getBBox(); return b.width > 0 ? b : undefined; } catch { return undefined; } };
    const group = node.qid!;
    if (node.kind === "textblock") {
      const shape = shapeOf(o);
      const x0 = num(o.x), w = num(o.width);
      let worst = 0, longWord = false;
      for (const t of texts) {
        const b = bbox(t);
        if (!b) continue;
        let over = 0;
        if (shape) {
          const mid = b.y + b.height / 2;
          if (!pointIn(b.x + 0.5, mid, shape) || !pointIn(b.x + b.width - 0.5, mid, shape)) over = 1;
        } else if (x0 !== undefined && w !== undefined) over = b.x + b.width - (x0 + w);
        if (over > 0.5 || (shape && over > 0)) {
          worst = Math.max(worst, shape ? 1 : over / (b.width || 1));
          if (!/\s/.test(t.textContent?.trim() ?? "")) longWord = true;
        }
      }
      if (worst > 0) {
        const size = fontSizeOf(o);
        const next = Math.max(4, Math.floor(size * (shape ? 0.9 : 1 - worst) * 2) / 2);
        out.push({ id: `overflow:${group}:size`, kind: "overflow", group, qid: group, path: node.path, basis: "computed", ...approx,
          title: shape ? "Lines run outside the shape" : "Lines are wider than the text box",
          detail: `A smaller font (${next}px instead of ${size}px) keeps them inside${shape ? " the shape" : ""}.`,
          edits: sizeEdits(o, node.path, next), editLabel: `${group}: font size ${next}px` });
        const lang = typeof o.language === "string" ? o.language : isObj(root) && typeof root.language === "string" ? root.language : "";
        if (longWord && /^(fi|sv)/.test(lang) && o.hyphenate === undefined)
          out.push({ id: `overflow:${group}:hyphenate`, kind: "overflow", group, qid: group, path: node.path, basis: "convention", ...approx,
            title: "Hyphenate long words", detail: "A word longer than the line: qdpress hyphenation splits Finnish and Swedish words as the printed pages did.",
            edits: [{ op: "set", path: [...node.path, "hyphenate"], value: "qdpress" }], editLabel: `${group}: hyphenate` });
      }
      continue;
    }
    // a table: what goes wrong in print is texts that collide. Texts of one row (overlapping vertically) that overlap
    // each other: the columns are too narrow, or a name runs into the first column. The layout itself is not assumed:
    // converted tables place their cells with dx past the names, or centre numbers on the column lines.
    const geo = isObj(o.geometry) ? o.geometry : {};
    const cw = num(geo.column_width), hcw = num(geo.header_column_width) ?? 0, x0 = num(o.x) ?? 0;
    if (cw === undefined || !(cw > 0)) continue;
    const cells = Array.isArray(o.cells) ? o.cells : [];
    // the cells' smallest dx: a converted table places its cells past the names that way (no name column)
    const dxs = cells.map((c) => (isObj(c) ? num(c.dx) ?? 0 : 0));
    const minDx = dxs.length > 0 && Math.min(...dxs) > 0 ? Math.min(...dxs) : 0;
    const start = x0 + hcw + minDx; // where the cells begin: the names are before it
    type T = { t: SVGTextElement; b: { x: number; y: number; width: number; height: number }; name: boolean };
    const items: T[] = [];
    for (const t of texts) { const b = bbox(t); if (b) items.push({ t, b, name: b.x + b.width / 2 < start }); }
    const sameRow = (p: T, q: T) => Math.min(p.b.y + p.b.height, q.b.y + q.b.height) - Math.max(p.b.y, q.b.y) > Math.min(p.b.height, q.b.height) / 2;
    /** how far p's right edge runs into q (q to the right of p), 0 when it does not */
    const into = (pl: number, pw: number, ql: number) => Math.max(0, pl + pw - ql);
    let colOver = 0, nameOver = 0;
    for (const p of items) for (const q of items) {
      if (p === q || !sameRow(p, q) || q.b.x + q.b.width / 2 <= p.b.x + p.b.width / 2) continue;
      const over = into(p.b.x, p.b.width, q.b.x);
      if (over <= 0.5) continue;
      if (p.name && !q.name) nameOver = Math.max(nameOver, over); else if (!p.name && !q.name) colOver = Math.max(colOver, over);
    }
    if (colOver > 0) {
      const v = Math.ceil(cw + colOver + 1);
      out.push({ id: `overflow:${group}:column`, kind: "overflow", group, qid: group, path: node.path, basis: "computed", ...approx,
        title: "Texts of neighbouring columns overlap",
        detail: `Texts run up to ${Math.ceil(colOver)} points into the next column; the columns are ${cw}: columns of ${v} keep them apart (or move the cells with dx).`,
        edits: [{ op: "set", path: [...node.path, "geometry", "column_width"], value: v }], editLabel: `${group}: column width ${v}` });
    }
    if (nameOver > 0) {
      const v = Math.ceil(hcw + nameOver + 1);
      out.push({ id: `overflow:${group}:names`, kind: "overflow", group, qid: group, path: node.path, basis: "computed", ...approx,
        title: "Names are wider than the name column", detail: `The longest runs about ${Math.ceil(nameOver)} points into the first column${hcw > 0 ? `; the name column is ${hcw}` : ""}.`,
        edits: hcw > 0 || minDx === 0
          ? [{ op: "set", path: [...node.path, "geometry", "header_column_width"], value: v }]
          : cells.map((c, k) => ({ op: "set", path: [...node.path, "cells", k, "dx"], value: Math.ceil(((isObj(c) ? num(c.dx) : 0) ?? 0) + nameOver + 1) })),
        editLabel: hcw > 0 || minDx === 0 ? `${group}: name column ${v}` : `${group}: cells ${Math.ceil(nameOver + 1)} points right` });
    }
    // a temperature table whose numbers fit today: a winter value (a sign and two digits), in the same font at each
    // number's own anchor, that would run into its neighbour
    const numberCells = cells.filter((c) => isObj(c) && (c.type === undefined || c.type === "number"));
    if (colOver === 0 && numberCells.length > 0 && numberCells.every((c) => isObj(c) && parameterClass(c.parameter) === "temperature")) {
      const numeric = items.filter((x) => !x.name && NUMBER.test(x.t.textContent?.trim() ?? ""));
      const sample = numeric[0];
      if (sample) {
        const minus = numeric.some((x) => (x.t.textContent ?? "").includes("\u2212")) ? "\u2212" : "-";
        const plus = numeric.some((x) => (x.t.textContent ?? "").trim().startsWith("+"));
        const m = inp.measure ?? measureOnPage;
        const worst = `${minus}25`;
        const w = Math.max(m(sample.t, worst) ?? 0, plus ? m(sample.t, "+25") ?? 0 : 0);
        let extra = 0;
        if (w > 0) {
          const wide = numeric.map((x) => ({ ...x, l: leftOf(x.t, { x: x.b.x, y: x.b.y, w: x.b.width, h: x.b.height }, w) }));
          for (const p of wide) for (const q of wide) {
            if (p === q || !sameRow(p, q) || q.b.x <= p.b.x) continue;
            const over = into(p.l, w, q.l);
            if (over > 0.5) extra = Math.max(extra, over);
          }
        }
        if (extra > 0) {
          const v = Math.ceil(cw + extra + 1);
          out.push({ id: `overflow:${group}:winter`, kind: "overflow", group, qid: group, path: node.path, basis: "computed", ...approx,
            title: "Winter values would overlap their neighbours",
            detail: `A value like ${worst} needs about ${Math.ceil(w)} points and would run ${Math.ceil(extra)} points into the next column; the columns are ${cw}: columns of ${v} hold it.`,
            edits: [{ op: "set", path: [...node.path, "geometry", "column_width"], value: v }], editLabel: `${group}: column width ${v}` });
        }
      }
    }
  }
}

/** A weather map or point grid that draws temperatures as numbers. */
function drawsTemperature(v: JsonValue | undefined, kind: string): boolean {
  if (!isObj(v)) return false;
  const numberOf = (x: JsonValue) => isObj(x) && (x.type === undefined || x.type === "number") && parameterClass(x.parameter) === "temperature";
  if (kind === "pointgrid") return Array.isArray(v.cells) && v.cells.some(numberOf);
  if (Array.isArray(v.items)) return v.items.some(numberOf);
  return !Array.isArray(v.show) || v.show.includes("temperature");
}

/** The width of the text drawn as el (page units), from its measure in its own units. */
function pageWidth(inp: LayoutInput, el: SVGTextElement, text: string, box: Box): number | undefined {
  const w = (inp.measure ?? measureOnPage)(el, text);
  if (w === undefined) return undefined;
  let own = box.w;
  try { const b = el.getBBox(); if (b.width > 0) own = b.width; } catch { /* the page box then */ }
  return w * (box.w / own);
}
const leftOf = (el: Element, box: Box, w: number) => {
  const anchor = el.getAttribute("text-anchor") ?? getComputedStyle(el).textAnchor;
  return anchor === "middle" ? box.x + box.w / 2 - w / 2 : anchor === "end" ? box.x + box.w - w : box.x;
};
const NUMBER = /^[+\-\u2212]?\d{1,2}([.,]\d)?$/;

/** Map temperatures at neighbouring towns: a winter value (a sign and two digits) that would overlap its neighbour. */
function winterOverlaps(inp: LayoutInput, out: EditorSuggestion[]): void {
  const { svg, root, index } = inp;
  type It = { el: SVGTextElement; mark: string; node: PressNode; box: Box; wide: Box };
  const byLayer = new Map<string, It[]>();
  for (const el of svg.querySelectorAll("text")) {
    if (el.closest(DEFINITIONS) || !NUMBER.test(el.textContent?.trim() ?? "")) continue;
    const markEl = el.closest("[data-qid]");
    const mark = markEl?.getAttribute("data-qid") ?? "";
    if (!/\/\d+$/.test(mark)) continue;
    const node = nodeOfMark(index, mark);
    if (!node || (node.kind !== "pointgrid" && node.kind !== "weathermap") || !drawsTemperature(valueAt(root, node.path), node.kind)) continue;
    const box = pageBox(svg, el);
    if (!box) continue;
    const minus = (el.textContent ?? "").includes("\u2212") ? "\u2212" : "-";
    const w = Math.max(pageWidth(inp, el, `${minus}25`, box) ?? 0, (el.textContent ?? "").trim().startsWith("+") ? pageWidth(inp, el, "+25", box) ?? 0 : 0);
    if (!(w > 0)) continue;
    const it: It = { el, mark, node, box, wide: { x: leftOf(el, box, w), y: box.y, w, h: box.h } };
    const key = node.qid ?? mark.replace(/\/\d+$/, "");
    byLayer.set(key, [...(byLayer.get(key) ?? []), it]);
  }
  const hit = (p: Box, q: Box) => Math.min(p.x + p.w, q.x + q.w) - Math.max(p.x, q.x) > 0.5 && Math.min(p.y + p.h, q.y + q.h) - Math.max(p.y, q.y) > 0.5;
  for (const [group, items] of byLayer) {
    const pairs: string[] = [];
    let widest = 0;
    for (let i = 0; i < items.length; i++)
      for (let j = i + 1; j < items.length; j++) {
        const p = items[i]!, q = items[j]!;
        if (p.mark === q.mark || hit(p.box, q.box) || !hit(p.wide, q.wide)) continue;
        widest = Math.max(widest, p.wide.w, q.wide.w);
        const pair = `${nameOf(root, p.node, p.mark, p.el)} and ${nameOf(root, q.node, q.mark, q.el)}`;
        if (!pairs.includes(pair)) pairs.push(pair);
      }
    if (pairs.length === 0) continue;
    const node = items[0]!.node;
    out.push({ id: `winter-overlap:${group}`, kind: "overlap", group, ...(node.qid ? { qid: node.qid } : {}), path: node.path, basis: "computed",
      ...(inp.approximateText ? { approximate: true } : {}), title: "Winter values would overlap",
      detail: `At ${pairs.slice(0, 3).join("; ")}${pairs.length > 3 ? "; …" : ""} a value like -25 (about ${Math.ceil(widest)} points) would overlap its neighbour. Use a smaller font or symbol scale, or move one town with dx/dy.` });
  }
}

/** Full weekday names by language: the time text's longest is measured. */
const WEEKDAYS: Record<string, string[]> = {
  fi: ["maanantai", "tiistai", "keskiviikko", "torstai", "perjantai", "lauantai", "sunnuntai"],
  sv: ["måndag", "tisdag", "onsdag", "torsdag", "fredag", "lördag", "söndag"],
  en: ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday"],
};

/** A time text of full weekday names (%A): the longest of its language that would run into its neighbour. */
function weekdays(inp: LayoutInput, out: EditorSuggestion[]): void {
  const { svg, root, index } = inp;
  const others = [...svg.querySelectorAll("use, image, text")].filter((el) => !el.closest(DEFINITIONS));
  for (const node of index.values()) {
    const qid = node.qid;
    if (node.kind !== "timetext" || !qid) continue;
    const v = valueAt(root, node.path);
    if (!isObj(v) || typeof v.format !== "string" || !v.format.includes("%A")) continue;
    const lang = (typeof v.language === "string" ? v.language : isObj(root) && typeof root.language === "string" ? root.language : "fi").slice(0, 2);
    const names = WEEKDAYS[lang];
    if (!names) continue;
    const marks = [...svg.querySelectorAll("[data-qid]")].filter((e) => e.getAttribute("data-qid") === qid || new RegExp(`(^|\\.)${qid.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\.\\d+$`).test(e.getAttribute("data-qid")!));
    for (const markEl of marks) {
      const texts = markEl.tagName.toLowerCase() === "text" ? [markEl as SVGTextElement] : [...markEl.querySelectorAll("text")];
      for (const el of texts) {
        const text = el.textContent ?? "";
        const day = names.find((d) => text.toLowerCase().includes(d.toLowerCase()));
        const box = pageBox(svg, el);
        if (!day || !box) continue;
        const at = text.toLowerCase().indexOf(day.toLowerCase());
        const cased = (d: string) => (text[at] === text[at]!.toUpperCase() ? d[0]!.toUpperCase() + d.slice(1) : d.toLowerCase());
        let worst = "", w = 0;
        for (const d of names) {
          const t = text.slice(0, at) + cased(d) + text.slice(at + day.length);
          const tw = pageWidth(inp, el, t, box) ?? 0;
          if (tw > w) { w = tw; worst = t; }
        }
        if (!(w > box.w + 0.5)) continue;
        const wide: Box = { x: leftOf(el, box, w), y: box.y, w, h: box.h };
        for (const o of others) {
          if (markEl.contains(o) || o.contains(markEl)) continue;
          const ob = pageBox(svg, o);
          if (!ob) continue;
          const over = (p: Box) => Math.min(p.x + p.w, ob.x + ob.w) - Math.max(p.x, ob.x) > 0.5 && Math.min(p.y + p.h, ob.y + ob.h) - Math.max(p.y, ob.y) > 0.5;
          if (over(box) || !over(wide)) continue;
          const om = o.closest("[data-qid]")?.getAttribute("data-qid") ?? "";
          const nb = nodeOfMark(index, om)?.qid ?? om;
          out.push({ id: `weekday:${qid}`, kind: "overflow", group: qid, qid, path: node.path, basis: "computed",
            ...(inp.approximateText ? { approximate: true } : {}), title: `The longest weekday would run into ${nb}`,
            detail: `"${worst}" needs about ${Math.ceil(w)} points from where the text starts. Move ${nb}, or the text, or use a shorter format (%a).` });
          break;
        }
        if (out.some((x) => x.id === `weekday:${node.qid}`)) break;
      }
      if (out.some((x) => x.id === `weekday:${node.qid}`)) break;
    }
  }
}

/** The contour layer of a mark: an isoband/isoline layer, or a weathermap contour part (`<map>.<contour>.isobands`). */
function contourOf(root: JsonValue, index: Map<string, PressNode>, mark: string): { node: PressNode; layer: Obj; path: (string | number)[]; weathermap: boolean } | undefined {
  const node = nodeOfMark(index, mark);
  if (!node) return undefined;
  const v = valueAt(root, node.path);
  if (!isObj(v)) return undefined;
  if (node.kind === "isoband" || node.kind === "isoline") return { node, layer: v, path: node.path, weathermap: false };
  const m = /^[^.]+\.([^.]+)\.(isobands|isolines)$/.exec(mark);
  if (node.kind === "weathermap" && m && Array.isArray(v.contours)) {
    const i = v.contours.findIndex((c, k) => isObj(c) && (c.qid ?? `contour${k + 1}`) === m[1]);
    const c = v.contours[i];
    if (isObj(c)) return { node, layer: c, path: [...node.path, "contours", i], weathermap: true };
  }
  return undefined;
}

function contours(inp: LayoutInput, out: EditorSuggestion[]): void {
  const { svg, root, index } = inp;
  const marks = [...svg.querySelectorAll("[data-qid]")].filter((el) => /(\.isobands|\.isolines)$/.test(el.getAttribute("data-qid")!) || ["isoband", "isoline"].includes(nodeOfMark(index, el.getAttribute("data-qid")!)?.kind ?? ""));
  const done = new Set<string>();
  for (const m of marks) {
    const mark = m.getAttribute("data-qid")!;
    if (done.has(mark)) continue;
    done.add(mark);
    const c = contourOf(root, index, mark);
    if (!c) continue;
    // paths drawn here, also as <use> of paths in defs (weathermap contours draw their isobands that way)
    const paths: Element[] = [...m.querySelectorAll("path")];
    for (const u of m.querySelectorAll("use")) {
      const href = u.getAttribute("href") ?? u.getAttribute("xlink:href");
      const p = href?.startsWith("#") ? svg.ownerDocument.getElementById(href.slice(1)) : null;
      if (p && p.tagName.toLowerCase() === "path") paths.push(p);
    }
    if (paths.length === 0) continue;
    const ctm = (m as SVGGraphicsElement).getCTM?.();
    const scale = ctm ? Math.sqrt(Math.abs(ctm.a * ctm.d - ctm.b * ctm.c)) || 1 : 1;
    const rings = paths.flatMap((p) => pathRings(p.getAttribute("d") ?? ""));
    const j = jaggedness(rings, scale);
    const sp = speckles(rings, scale, SUGGESTION_THRESHOLDS.speckleArea);
    const group = mark.replace(/\.(isobands|isolines)$/, "");
    const param = typeof c.layer.parameter === "string" ? c.layer.parameter : undefined;
    const pc = parameterClass(param);
    const smoothed = c.weathermap ? c.layer.smoothing !== undefined && c.layer.smoothing !== "none" : c.layer.smoother !== undefined || c.layer.filter !== undefined;
    const base = { group, ...(c.node.qid ? { qid: c.node.qid } : {}), path: c.path };
    if (j.rings > 0 && j.ratio >= LAYOUT_THRESHOLDS.jaggedRatio) {
      const filter = { bezier: { accuracy: 2, maxdepth: 8 } };
      const edits: JsonEdit[] = c.weathermap
        ? [{ op: "set", path: [...c.path, "smoothing"], value: isObj(c.layer.smoothing) ? { ...c.layer.smoothing, filter } : c.layer.smoothing === "shape2ps" ? "shape2ps" : { filter } }]
        : c.layer.filter === undefined ? [{ op: "set", path: [...c.path, "filter"], value: filter }] : [];
      out.push({ ...base, id: `jagged:${mark}`, kind: "jagged", basis: "computed", title: "Jagged contours",
        detail: `The contours are drawn with straight segments (${j.density.toFixed(0)} vertices per 100 px, ${((j.ratio - 1) * 100).toFixed(0)} % longer than when averaged; above ${((LAYOUT_THRESHOLDS.jaggedRatio - 1) * 100).toFixed(0)} % calibrated as unsmoothed). The Bezier filter of the printed style draws them as curves.`,
        ...(edits.length ? { edits, editLabel: `${group}: Bezier contours` } : {}) });
    }
    // speckles: only where the printed style smooths the grid (the pal-grid and precipitation maps keep theirs)
    const block = c.weathermap ? valueAt(root, c.node.path) : undefined;
    const areaName = isObj(block) && typeof block.area === "string" ? block.area : undefined;
    const producer = typeof c.layer.producer === "string" ? c.layer.producer
      : isObj(block) && typeof block.producer === "string" ? block.producer : inp.areas?.find((a) => a.name === areaName)?.gridProducer;
    const printed = pc ? printedStylePresets(param, producer) : undefined;
    const gridSmoothed = !pc || (printed?.presets.some((p) => p.setting === "smoother" && p.value !== null) ?? false) || printed?.missing !== undefined && pc !== "precipitation_sum";
    if (sp.count >= LAYOUT_THRESHOLDS.speckleCount && gridSmoothed && !(c.weathermap ? smoothed : c.layer.smoother !== undefined))
      out.push({ ...base, id: `speckles:${mark}`, kind: "speckles", basis: pc ? "computed" : "heuristic",
        title: `${sp.count} specks smaller than ${SUGGESTION_THRESHOLDS.speckleArea} px²`,
        detail: c.weathermap ? "A grid smoother removes them: smoothing \"shape2ps\" (with the area's grid cell) or a median smoother." : "A grid smoother removes them: the printed-style box of the Smoothing panel, or a median smoother.",
        ...(c.weathermap ? {} : { edits: [{ op: "set", path: [...c.path, "smoother"], value: { method: "median", radius: 1, passes: 1 } }], editLabel: `${group}: median smoother` }) });
  }
}

/** The A suggestions of the page as drawn now. */
export function analyseLayout(inp: LayoutInput): EditorSuggestion[] {
  const out: EditorSuggestion[] = [];
  for (const f of [overlaps, overflow, winterOverlaps, weekdays, contours]) {
    try { f(inp, out); } catch { /* an analysis that cannot run on this page is skipped */ }
  }
  return out;
}

/** The first font family of each text of the page, as the browser resolves its style. */
export function pageFamilies(svg: SVGSVGElement): string[] {
  const out = new Set<string>();
  for (const t of svg.querySelectorAll("text")) {
    const f = getComputedStyle(t).fontFamily.split(",")[0]?.trim().replace(/^["']|["']$/g, "");
    if (f && !/^(serif|sans-serif|monospace|cursive|fantasy|system-ui)$/i.test(f)) out.add(f);
  }
  return [...out].slice(0, 16);
}
