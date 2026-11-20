import type { Issue } from "../types.js";
import { readTextFile } from "../fs.js";
import { parseCssDoc, type CssDoc } from "../cssdoc/cssdoc.js";
import { resolveFilePath, resolveSvgPath } from "../resolve/lookup.js";
import { resolveProduct } from "../resolve/product.js";
import { toJson, type RNode, type RObject } from "../resolve/rnode.js";
import { checkLayerSettings, checkProductSettings } from "../schema/schema.js";
import { checkSmoothing } from "../smoothing/smoothing.js";
import { checkGridSupport } from "./grid-support.js";
import { checkGriddedLayer, listGriddedProducers, type GriddedProducer } from "../gridding/gridding.js";
import { checkScale, readScale } from "../scale/scale.js";
import { rootDir, type Checkout, type ProductRef } from "../tree/tree.js";
import { compareBytes } from "../util/compare.js";
import { dedupeIssues, issueAt, withLines } from "../util/issues.js";
import { asString } from "../util/strings.js";
import { abortIndex, collectViewLayers, styleKeyOf } from "./style-match.js";
import { svgIdSet } from "./iris.js";
import { expandWmsLayers } from "../variants/variants.js";

/**
 * Everything wrong with one product: the resolution issues (resolveProduct stage 5, or
 * expandWmsLayers for every variant of a wms product), and for every layer found in each resolved
 * root (`views[].layers`, `defs.layers` and each style's `layers`, recursively through nested
 * `layers`): `css-missing` / the CSS file's own issues, the scale checks (readScale + checkScale),
 * and `svg-missing` for the SVG resources the server looks up (also in the product's and views'
 * `attributes`). For wms products also the style checks of StyleSelection.cpp: `qid-invalid`,
 * `style-qid-unmatched`, `style-aborted`, and a check of every view layer as a style changes it.
 * Issues carry the origin of the offending value and are de-duplicated by (code, file, path,
 * message).
 */
export function validateProduct(co: Checkout, p: ProductRef): Issue[] {
  const issues: Issue[] = [];
  const roots: RNode[] = [];
  if (p.root === "wms") {
    const w = expandWmsLayers(co, p);
    issues.push(...w.issues);
    for (const v of w.layers) {
      issues.push(...v.issues);
      if (v.root !== undefined) roots.push(v.root);
    }
  } else {
    const r = resolveProduct(co, p);
    issues.push(...r.issues);
    if (r.root !== undefined) roots.push(r.root);
  }

  const ctx: Ctx = { co, p, issues, css: new Map(), svg: new Map(), ids: new Set(), defSymbols: new Set(), defPatterns: new Set() };
  for (const root of roots) {
    ctx.ids = definedIds(root);
    const defs = isObj(root) ? root.entries.get("defs") : undefined;
    const names = (n: RNode | undefined) => new Set(isObj(n) ? n.entries.keys() : []);
    ctx.defSymbols = names(isObj(defs) ? defs.entries.get("symbols") : undefined);
    ctx.defPatterns = names(isObj(defs) ? defs.entries.get("patterns") : undefined);
    // Product::generate and View::generate add the product's and each view's attributes.
    if (isObj(root)) {
      checkIriAttributes(ctx, root.entries.get("attributes"));
      const views = root.entries.get("views");
      if (views?.kind === "array")
        for (const v of views.items) if (isObj(v)) checkIriAttributes(ctx, v.entries.get("attributes"));
    }
    issues.push(...checkProductSettings(root));
    for (const { layer, source, producer } of productLayers(root)) {
      checkLayer(ctx, layer, source);
      ctx.gridded ??= listGriddedProducers(co);
      issues.push(...checkGriddedLayer(layer, producer, ctx.gridded));
    }
    if (p.root === "wms") checkStyles(ctx, root);
    checkIdReferences(ctx, root);
  }
  return withLines(dedupeIssues(issues), co.fs);
}

interface Ctx {
  co: Checkout;
  p: ProductRef;
  issues: Issue[];
  /** resolved CSS by setting value: the file and its parsed document, when found */
  css: Map<string, CssEntry>;
  /** resolveSvgPath results by subDir + NUL + name: the product's customer and root are fixed */
  svg: Map<string, "ok" | "missing" | "rejected">;
  /** ids defined in the product (see definedIds) */
  ids: Set<string>;
  /** the gridded producers of the checkout, read when the first layer is checked */
  gridded?: Map<string, GriddedProducer>;
  /** names of `defs.symbols` / `defs.patterns`: State::getSymbol / getPattern use them first */
  defSymbols: Set<string>;
  defPatterns: Set<string>;
}

/** A resolved `css` setting: its file, parsed document and the issues of reading and parsing it. */
interface CssEntry {
  file?: string;
  rejected?: true;
  doc?: CssDoc;
  issues: Issue[];
}

const isObj = (n: RNode | undefined): n is RObject => n?.kind === "object";
const at = issueAt;
const str = (n: RNode | undefined): string | undefined =>
  n?.kind === "scalar" && typeof n.value === "string" ? n.value : undefined;

/** The `source` and `producer` a layer inherits (Properties: product, view, parent layer). */
interface Inherited {
  source?: string;
  producer?: string;
}

/**
 * Layer objects of `views[].layers`, `defs.layers` and `styles[].layers`, nested layers included, with
 * the `source` and `producer` each inherits.
 */
function productLayers(root: RNode): ({ layer: RObject } & Inherited)[] {
  const out: ({ layer: RObject } & Inherited)[] = [];
  const own = (o: RObject, inherited: Inherited): Inherited => {
    const source = str(o.entries.get("source")) ?? inherited.source;
    const producer = str(o.entries.get("producer")) ?? inherited.producer;
    return { ...(source !== undefined ? { source } : {}), ...(producer !== undefined ? { producer } : {}) };
  };
  const walk = (list: RNode | undefined, inherited: Inherited) => {
    if (list?.kind !== "array") return;
    for (const l of list.items) {
      if (!isObj(l)) continue;
      const mine = own(l, inherited);
      out.push({ layer: l, ...mine });
      walk(l.entries.get("layers"), mine);
    }
  };
  if (!isObj(root)) return out;
  const each = (n: RNode | undefined, f: (x: RObject) => void) => {
    if (n?.kind === "array") for (const x of n.items) if (isObj(x)) f(x);
  };
  const top = own(root, {});
  each(root.entries.get("views"), (v) => walk(v.entries.get("layers"), own(v, top)));
  const defs = root.entries.get("defs");
  if (isObj(defs)) walk(defs.entries.get("layers"), top);
  each(root.entries.get("styles"), (s) => walk(s.entries.get("layers"), top));
  return out;
}

function checkLayer(ctx: Ctx, layer: RObject, source?: string): void {
  const { co, p, issues } = ctx;
  checkCss(ctx, layer.entries.get("css"));

  const scale = readScale(co, p.root, p.customer, layer, (css) => resolveCss(ctx, css));
  if (scale !== undefined) issues.push(...checkScale(scale, scale.cssDoc));

  checkSvg(ctx, layer);
  issues.push(...checkLayerSettings(layer));
  issues.push(...checkSmoothing(layer, source !== undefined ? { source } : {}));
  issues.push(...checkGridSupport(layer, source));
}

/** Plugin::getStyle: an empty customer or css means no style sheet; a missing file throws. */
function checkCss(ctx: Ctx, cssNode: RNode | undefined): void {
  const css = str(cssNode);
  if (cssNode === undefined || css === undefined || css === "" || ctx.p.customer === "") return;
  const found = resolveCss(ctx, css);
  if (found.rejected) {
    ctx.issues.push({ severity: "error", code: "path-rejected", message: rejectedMessage(css), ...at(cssNode) });
  } else if (found.file === undefined) {
    ctx.issues.push({ severity: "error", code: "css-missing", message: `CSS file '${css}' not found`, ...at(cssNode) });
  } else {
    ctx.issues.push(...found.issues);
  }
}

const rejectedMessage = (name: string) =>
  `File name '${name}' is rejected by the server (it contains "./" or "..")`;

function resolveCss(ctx: Ctx, css: string): CssEntry {
  let r = ctx.css.get(css);
  if (r === undefined) {
    const { co, p } = ctx;
    const { file, rejected } = resolveFilePath(co.fs, rootDir(co, p.root), p.customer, "/layers/", css);
    const issues: Issue[] = [];
    const text = file === undefined ? undefined : readTextFile(co.fs, file, issues);
    const doc = text !== undefined ? parseCssDoc(text, file) : undefined;
    r = { file, ...(rejected ? { rejected } : {}), ...(doc !== undefined ? { doc } : {}), issues: doc?.issues ?? issues };
    ctx.css.set(css, r);
  }
  return r;
}

/**
 * Attributes looked up as `url(#name)` by State::addAttributes, with the resolveSvgPath subDir.
 * Plain values are not looked up by the server.
 */
const IRI_ATTRIBUTES: Record<string, string> = {
  filter: "/filters/",
  marker: "/markers/",
  "marker-start": "/markers/",
  "marker-mid": "/markers/",
  "marker-end": "/markers/",
  fill: "/patterns/",
  linearGradient: "/gradients/",
  radialGradient: "/gradients/",
};

/** Iri::normalize: '/' → '_' unless the IRI is a data: URL. */
const normalizeIri = (iri: string) => (iri.startsWith("data:") ? iri : iri.replaceAll("/", "_"));

/**
 * Report `svg-missing` when resolveSvgPath finds nothing. `skip` is true when the server would
 * not look the file up (the name is already an id in the document, or a defs cache has it).
 */
function lookSvg(ctx: Ctx, n: RNode, subDir: string, name: string, skip: boolean): void {
  if (name === "" || skip) return;
  const key = `${subDir}\0${name}`;
  let state = ctx.svg.get(key);
  if (state === undefined) {
    const { co, p } = ctx;
    const r = resolveSvgPath(co.fs, rootDir(co, p.root), p.customer, subDir, name);
    state = r.rejected ? "rejected" : r.file !== undefined ? "ok" : "missing";
    ctx.svg.set(key, state);
  }
  if (state === "rejected")
    ctx.issues.push({ severity: "error", code: "path-rejected", message: rejectedMessage(name), ...at(n) });
  else if (state === "missing")
    ctx.issues.push({
      severity: "error",
      code: "svg-missing",
      message: `SVG file '${name}' not found in ${subDir.slice(1, -1)}`,
      ...at(n),
    });
}

/** getSymbol: State's defs.symbols first; addId compares the normalised IRI. */
const lookSymbol = (ctx: Ctx, n: RNode, name: string) =>
  lookSvg(ctx, n, "/symbols/", name, ctx.defSymbols.has(name) || ctx.ids.has(normalizeIri(name)));

/**
 * State::addAttributes: the IRI_ATTRIBUTES whose value is `url(#name[?params])`. These go to the
 * plugin directly (no defs cache); addId(name) skips names already used as ids.
 */
function checkIriAttributes(ctx: Ctx, a: RNode | undefined): void {
  if (!isObj(a)) return;
  for (const [k, v] of a.entries) {
    const sub = Object.hasOwn(IRI_ATTRIBUTES, k) ? IRI_ATTRIBUTES[k] : undefined;
    const s = str(v);
    if (sub === undefined || s === undefined || !s.startsWith("url(#") || !s.endsWith(")")) continue;
    const name = s.slice(5, -1).split("?")[0];
    lookSvg(ctx, v, sub, name, ctx.ids.has(name));
  }
}

/**
 * SVG resources of one layer (its own settings, not its nested `layers`):
 * - `symbol` anywhere in the layer outside `attributes` (the layer's own symbol and the `symbol`
 *   of AttributeSelection / LegendSymbols / Station entries) → getSymbol, "/symbols/";
 * - for a legend layer, `symbols.start` / `symbols.end` (getSymbol) and `symbols.css` (getStyle);
 * - the layer's `pattern` (FrameLayer, IceMapLayer) → State::getPattern, "/patterns/";
 * - in every `attributes` object, the url(#…) IRI attributes (checkIriAttributes).
 * The server includes a file only when the name is not already an id in the document
 * (State::addId), so names equal to a qid or an `id` attribute of the product are skipped.
 */
function checkSvg(ctx: Ctx, layer: RObject): void {
  if (str(layer.entries.get("layer_type")) === "legend") {
    const symbols = layer.entries.get("symbols");
    if (isObj(symbols)) {
      for (const k of ["start", "end"]) {
        const v = symbols.entries.get(k);
        const s = str(v);
        if (v !== undefined && s !== undefined) lookSymbol(ctx, v, s);
      }
      checkCss(ctx, symbols.entries.get("css"));
    }
  }
  const walk = (n: RNode, top: boolean) => {
    if (n.kind === "array") {
      for (const x of n.items) walk(x, false);
    } else if (n.kind === "object") {
      for (const [k, v] of n.entries) {
        if (top && k === "layers") continue;
        const s = str(v);
        if (k === "attributes") checkIriAttributes(ctx, v);
        else if (k === "symbol" && s !== undefined) lookSymbol(ctx, v, s);
        else if (top && k === "pattern" && s !== undefined)
          lookSvg(ctx, v, "/patterns/", s, ctx.defPatterns.has(s) || ctx.ids.has(s));
        else walk(v, false);
      }
    }
  };
  walk(layer, true);
}

/** Attributes whose `url(#id)` the server passes on as is: no file is looked up (unlike IRI_ATTRIBUTES). */
const ID_ONLY_ATTRIBUTES = new Set(["mask", "clip-path"]);

/**
 * `id-missing`: a `mask` / `clip-path` `url(#id)` or an href / xlink:href `#id` in any `attributes`
 * object whose id the server writes nowhere in the product: not an `id`, a qid the layer type writes
 * as its id, an isoband / isoline band id (`<layer qid>.<band qid>`, see svgIris), or a symbol. The
 * browser then draws the element unmasked / unclipped or the `use` element empty. A warning: the
 * server also generates ids (nothing can refer to those by name, though).
 */
function checkIdReferences(ctx: Ctx, root: RNode): void {
  const known = svgIdSet(root);
  for (const s of ctx.defSymbols) known.add(normalizeIri(s));
  const symbols = (n: RNode) => {
    if (n.kind === "array") n.items.forEach(symbols);
    else if (n.kind === "object")
      for (const [k, v] of n.entries) {
        const s = str(v);
        if (k === "symbol" && s !== undefined) known.add(normalizeIri(s));
        else symbols(v);
      }
  };
  symbols(root);
  const walk = (n: RNode) => {
    if (n.kind === "array") n.items.forEach(walk);
    else if (n.kind === "object")
      for (const [k, v] of n.entries) {
        if (k === "attributes" && isObj(v)) {
          for (const [a, x] of v.entries) {
            const s = str(x);
            if (s === undefined) continue;
            let id: string | undefined;
            if (ID_ONLY_ATTRIBUTES.has(a)) id = /^url\(\s*#([^)?\s]+)[^)]*\)$/.exec(s.trim())?.[1];
            else if ((a === "href" || a === "xlink:href") && s.startsWith("#") && s.length > 1) id = s.slice(1);
            if (id !== undefined && !known.has(id))
              ctx.issues.push({
                severity: "warning",
                code: "id-missing",
                message: `'${a}' refers to id '${id}', which nothing in the product defines`,
                ...at(x),
              });
          }
        } else walk(v);
      }
  };
  walk(root);
}

/** String values of every `qid` and `id` member in the product: ids the SVG document defines. */
function definedIds(root: RNode): Set<string> {
  const ids = new Set<string>();
  const walk = (n: RNode) => {
    if (n.kind === "array") n.items.forEach(walk);
    else if (n.kind === "object")
      for (const [k, v] of n.entries) {
        const s = str(v);
        if ((k === "qid" || k === "id") && s !== undefined) ids.add(s);
        else walk(v);
      }
  };
  walk(root);
  return ids;
}

/**
 * getKey (StyleSelection.cpp): qid.asString(), "" when absent or null. An object or array qid
 * makes asString throw, so the server fails to apply the style: `qid-invalid`, treated as "".
 */
function styleKey(ctx: Ctx, layer: RObject): string {
  return styleKeyOf(layer, (q) =>
    ctx.issues.push({
      severity: "error",
      code: "qid-invalid",
      message: "The qid must be a string, number or boolean: the server throws when it applies a style to this product",
      ...at(q),
    }),
  );
}

/**
 * OGC::useStyle for every style of a resolved wms product. View layers are keyed by qid
 * (collect_views, recursively, first registration wins); style layers by qid (collect_styles;
 * a layer without qid is a tag insertion or ignored). handleStyles walks the view qids in sorted
 * order and returns at the first matched view layer without a non-null layer_type.
 */
function checkStyles(ctx: Ctx, root: RNode): void {
  if (!isObj(root)) return;
  const styles = root.entries.get("styles");
  // useStyle collects the view layers only for a style that has `layers`.
  if (styles?.kind !== "array" || !styles.items.some((x) => isObj(x) && x.entries.get("layers")?.kind === "array")) return;
  const viewL = new Map<string, RObject>();
  for (const [k, v] of collectViewLayers(root, (l) => styleKey(ctx, l))) viewL.set(k, v.layer);
  const viewKeys = [...viewL.keys()].sort(compareBytes);

  for (const style of styles.items) {
    if (!isObj(style)) continue;
    const layers = style.entries.get("layers");
    if (layers?.kind !== "array") continue;
    const name = asString(style.entries.get("name")) ?? "";

    const styleL = new Map<string, RObject>();
    for (const l of layers.items) {
      if (!isObj(l)) continue;
      const key = styleKey(ctx, l);
      if (key === "") continue;
      if (!styleL.has(key)) styleL.set(key, l);
      if (!viewL.has(key))
        ctx.issues.push({
          severity: "warning",
          code: "style-qid-unmatched",
          message: `Style '${name}': qid '${key}' matches no layer of the product's views; its settings are not used`,
          ...at(l.entries.get("qid")!),
        });
    }

    const matched = viewKeys.filter((k) => styleL.has(k));
    const abortAt = abortIndex(matched, (k) => viewL.get(k)!);
    const end = abortAt < 0 ? matched.length : abortAt;
    for (let i = 0; i < end; i++) {
      const view = viewL.get(matched[i])!;
      checkLayer(ctx, styled(view, view.entries.get("layer_type")!, styleL.get(matched[i])!));
    }
    if (abortAt >= 0)
      ctx.issues.push({
        severity: "warning",
        code: "style-aborted",
        message:
          `Style '${name}': view layer '${matched[abortAt]}' has no layer_type, so the server stops applying the style ` +
          `here and skips the overrides of qids ${matched.slice(abortAt).join(", ")}`,
        ...at(viewL.get(matched[abortAt])!),
      });
  }
}

/** handleStyles for one layer: the view layer as the style layer changes it (a new node). */
function styled(view: RObject, type: RNode, style: RObject): RObject {
  const newType = style.entries.get("layer_type");
  const differs = (a: RNode, b: RNode) => JSON.stringify(toJson(a)) !== JSON.stringify(toJson(b));
  const replace =
    newType !== undefined &&
    !(newType.kind === "scalar" && newType.value === null) &&
    differs(type, newType) &&
    !(type.kind === "scalar" && type.value === "null");
  const entries = new Map<string, RNode>(replace ? [] : view.entries);
  for (const [k, v] of style.entries) entries.set(k, v);
  return { kind: "object", entries, origin: view.origin };
}
