// Colour scales and styles over HTTP: GET /api/scale (ScaleDto), POST /api/scale/op (core scale ops,
// applied through the Editor's batch path: one write path, one undo history) and GET /api/styles.
import type { FastifyInstance, FastifyReply } from "fastify";
import {
  applyCssEdits,
  applyJsonEdits,
  applyPalette,
  overlayFs,
  checkScale,
  copyPalette,
  detectPattern,
  expandWmsLayers,
  insertBand,
  listProducts,
  mergeBands,
  parseColour,
  readScale,
  resolveFilePath,
  rootDir,
  parseCssDoc,
  type CssDoc,
  regenerateNames,
  resolveProduct,
  ScaleOpError,
  setBandColour,
  setBandStrokeWidth,
  setGenerator,
  shiftLimits,
  splitBand,
  styleModel,
  toJson,
  formatColour,
  type Checkout,
  type CheckoutIndex,
  type CssEdit,
  type JsonEdit,
  type Colour,
  type FileEdits,
  type Issue,
  type JsonPath,
  type Origin,
  type ProductRef,
  type RNode,
  type Scale,
} from "@smartmet-layer-editor/core";
import type {
  BatchEditRequest,
  ColourDto,
  EditRequest,
  IssueDto,
  ProductEntry,
  RelPath,
  ScaleBandDto,
  ScaleDto,
  ScaleOp,
  ScaleTarget,
  ScaleUsageDto,
  SourceRef,
  StyleOverrideDto,
  StylesDto,
} from "./dto.js";
import { toAbs } from "./paths.js";
import type { CheckoutState } from "./state.js";
import { conflict, refused, sha256, stop, type Editor } from "./write.js";

/** What api.ts shares with these routes. */
export interface ApiHelpers {
  rel: (abs: string) => RelPath | undefined;
  /** a message with checkout paths made relative */
  message: (m: string) => string;
  issue: (i: Issue) => IssueDto;
  entry: (p: ProductRef, index: CheckoutIndex | undefined) => ProductEntry;
  lineFinder: () => (file: string, offset: number) => number | undefined;
  productAt: (rel: RelPath, abs: string) => ProductRef | undefined;
}

const MAX_CONTEXTS = 30;
const OPS: ScaleOp[] = ["split", "merge", "insert", "shift", "regenerate", "palette", "copyPalette", "colour", "strokeWidth", "generator", "densify"];

class Answer extends Error {
  constructor(readonly status: number, readonly body: Record<string, unknown>) {
    super("answer");
  }
}
const fail = (status: number, error: string): never => {
  throw new Answer(status, { error });
};

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const isPath = (v: unknown): v is JsonPath => Array.isArray(v) && v.every((s) => typeof s === "string" || (typeof s === "number" && Number.isInteger(s) && s >= 0));
const isIdx = (v: unknown): v is number => typeof v === "number" && Number.isInteger(v) && v >= 0;

/** A ScaleTarget from a request body or query (layer as a JSON string in a query); undefined when malformed. */
export function parseTarget(v: unknown, layerIsJson = false): ScaleTarget | undefined {
  if (!isObj(v)) return undefined;
  if (typeof v.product === "string" && v.layer !== undefined) {
    let layer: unknown = v.layer;
    if (layerIsJson) {
      if (typeof layer !== "string") return undefined;
      try {
        layer = JSON.parse(layer);
      } catch {
        return undefined;
      }
    }
    let variant: unknown = v.variant;
    if (layerIsJson && typeof variant === "string") variant = /^\d+$/.test(variant) ? Number(variant) : undefined;
    if (!isPath(layer) || (variant !== undefined && !isIdx(variant))) return undefined;
    return { product: v.product, layer, ...(variant !== undefined ? { variant } : {}) };
  }
  if (typeof v.file === "string" && v.layer === undefined && (v.product === undefined || typeof v.product === "string"))
    return { file: v.file, ...(typeof v.product === "string" ? { product: v.product } : {}) };
  return undefined;
}

const isScaleLayer = (n: RNode | undefined): boolean => {
  if (n?.kind !== "object") return false;
  const t = n.entries.get("layer_type");
  return t?.kind === "scalar" && (t.value === "isoband" || t.value === "isoline");
};

function nodeAt(root: RNode | undefined, path: JsonPath): RNode | undefined {
  let n = root;
  for (const s of path) {
    if (n === undefined) return undefined;
    if (typeof s === "number") n = n.kind === "array" ? n.items[s] : undefined;
    else n = n.kind === "object" ? n.entries.get(s) : undefined;
  }
  return n;
}

/** Every isoband / isoline layer object below n. */
const scalarString = (n: RNode, key: string): string | undefined => {
  const v = n.kind === "object" ? n.entries.get(key) : undefined;
  return v?.kind === "scalar" && typeof v.value === "string" ? v.value : undefined;
};

/** The scale layers of a tree with their paths. */
function scaleLayersAt(n: RNode, path: JsonPath = [], out: { node: RNode; path: JsonPath }[] = []): { node: RNode; path: JsonPath }[] {
  if (n.kind === "array") n.items.forEach((x, i) => scaleLayersAt(x, [...path, i], out));
  else if (n.kind === "object") {
    if (isScaleLayer(n)) out.push({ node: n, path });
    for (const [k, x] of n.entries) scaleLayersAt(x, [...path, k], out);
  }
  return out;
}

function scaleLayers(n: RNode, out: RNode[] = []): RNode[] {
  if (n.kind === "array") n.items.forEach((x) => scaleLayers(x, out));
  else if (n.kind === "object") {
    if (isScaleLayer(n)) out.push(n);
    for (const x of n.entries.values()) scaleLayers(x, out);
  }
  return out;
}

type Tree = { index: number; root: RNode };

/**
 * One request's reads: resolved products (all variants, or only one) and CSS files are resolved and
 * parsed once per request (never across requests: files may change between them).
 */
class Reader {
  private trees = new Map<string, Tree[]>();
  private css = new Map<string, { file?: string; doc?: CssDoc }>();
  constructor(private readonly co: Checkout) {}

  /** [variant index, root] per wms layer (only: just that variant), or one. */
  productTrees(p: ProductRef, only?: number): Tree[] {
    const all = this.trees.get(p.file);
    if (all !== undefined) return only === undefined ? all : all.filter((t) => t.index === only);
    const key = `${p.file}\0${only ?? ""}`;
    let t = this.trees.get(key);
    if (t === undefined) {
      if (p.root === "wms") {
        const opts = only === undefined ? {} : { only };
        t = expandWmsLayers(this.co, p, opts).layers.flatMap((l) => (l.root !== undefined ? [{ index: l.index, root: l.root }] : []));
      } else {
        const r = resolveProduct(this.co, p).root;
        t = r === undefined ? [] : [{ index: 0, root: r }];
      }
      this.trees.set(only === undefined ? p.file : key, t);
    }
    return t;
  }

  /** readScale with the request's CSS cache. */
  scale(p: ProductRef, layer: RNode): Scale | undefined {
    return readScale(this.co, p.root, p.customer, layer, (css) => {
      const key = `${p.root}\0${p.customer}\0${css}`;
      let r = this.css.get(key);
      if (r === undefined) {
        const { file } = resolveFilePath(this.co.fs, rootDir(this.co, p.root), p.customer, "/layers/", css);
        const text = file === undefined ? undefined : this.co.fs.readText(file);
        r = { ...(file !== undefined ? { file } : {}), ...(file !== undefined && text !== undefined ? { doc: parseCssDoc(text, file) } : {}) };
        this.css.set(key, r);
      }
      return r;
    });
  }
}

/** The layer of a file target in a product: the layer object written in the file, or whose bands are. */
function layerOfFile(trees: { root: RNode }[], fileAbs: string): RNode | undefined {
  for (const t of trees)
    for (const l of scaleLayers(t.root)) {
      if (l.kind !== "object") continue;
      const list = l.entries.get("isobands") ?? l.entries.get("isolines");
      if (l.origin.file === fileAbs || list?.origin.file === fileAbs) return l;
    }
  return undefined;
}

/** Why a scale read in a variant cannot be edited through its origins (they are the variant's own values). */
function substituted(layer: RNode, scale: Scale): string | undefined {
  const any = (n: RNode | undefined): boolean =>
    n !== undefined && (n.origin.via === "substitution" || (n.kind === "array" ? n.items.some(any) : n.kind === "object" ? [...n.entries.values()].some(any) : false));
  if (layer.origin.via === "substitution") return "This layer is set by the variant; edit it in the variant";
  if (layer.kind !== "object") return undefined;
  for (const k of ["isobands", "isolines", "css", "autoqid", "autoclass"])
    if (any(layer.entries.get(k))) return `The layer's ${k} is set by the variant; edit it in the variant`;
  if (scale.bands.some((b) => b.origin.via === "substitution")) return "Bands are set by the variant; edit them in the variant";
  return undefined;
}

/**
 * The node copied by `ref:` that the scale's bands are inside (the band list, the layer or, for a layer
 * target, any node on the path to it): edits land on the original it was copied from.
 */
function refCopied(layer: RNode, ancestors: RNode[] = []): RNode | undefined {
  const list = layer.kind === "object" ? (layer.entries.get("isobands") ?? layer.entries.get("isolines")) : undefined;
  return [list, layer, ...[...ancestors].reverse()].find((n): n is RNode => n !== undefined && n.origin.via === "ref");
}

/** The nodes from root down to (not including) the node at path. */
function ancestorsAt(root: RNode, path: JsonPath): RNode[] {
  const out: RNode[] = [];
  let n: RNode | undefined = root;
  for (const s of path) {
    if (n === undefined) break;
    out.push(n);
    n = typeof s === "number" ? (n.kind === "array" ? n.items[s] : undefined) : n.kind === "object" ? n.entries.get(s) : undefined;
  }
  return out;
}

/** A located scale: where it was read, in which product, and the layer node. */
interface Located {
  scale: Scale;
  layer: RNode;
  /** the bands are inside this node copied by ref: (edits change its original) */
  copied?: RNode;
  product: ProductRef;
  contexts?: { product: ProductRef; cssFile?: string }[];
  /** the number of products using the file, when more than the contexts listed */
  contextsTruncated?: number;
  readOnly?: string;
}

export function registerScaleApi(app: FastifyInstance, co: Checkout, state: CheckoutState, editor: Editor, h: ApiHelpers): void {
  const productOf = (rel: RelPath): ProductRef => {
    const abs = toAbs(co, rel);
    const p = abs === undefined ? undefined : h.productAt(rel, abs);
    return p ?? fail(404, "Product not found");
  };

  const locate = (t: ScaleTarget, r: Reader): Located => {
    if ("layer" in t) {
      const p = productOf(t.product);
      const trees = r.productTrees(p, t.variant);
      const tree = trees[0] ?? fail(404, "No such layer");
      const layer = nodeAt(tree.root, t.layer);
      const scale = layer === undefined ? undefined : r.scale(p, layer);
      if (layer === undefined || scale === undefined) return fail(404, "Not an isoband or isoline layer");
      const why = substituted(layer, scale);
      const copied = refCopied(layer, ancestorsAt(tree.root, t.layer));
      return { scale, layer, product: p, ...(copied !== undefined ? { copied } : {}), ...(why !== undefined ? { readOnly: why } : {}) };
    }
    const fileAbs = toAbs(co, t.file);
    if (fileAbs === undefined || !co.fs.isFile(fileAbs)) return fail(404, "File not found");
    let users: ProductRef[];
    if (t.product !== undefined) users = [productOf(t.product)];
    else {
      const index = state.index();
      if (index === undefined) return fail(409, "The products using this file are known when indexing finishes");
      users = index.usage.usedBy(fileAbs);
    }
    const contexts: { product: ProductRef; cssFile?: string }[] = [];
    let found: Omit<Located, "contexts"> | undefined;
    for (const p of users.slice(0, MAX_CONTEXTS)) {
      const layer = layerOfFile(r.productTrees(p), fileAbs);
      const scale = layer === undefined ? undefined : r.scale(p, layer);
      if (layer === undefined || scale === undefined) continue;
      contexts.push({ product: p, ...(scale.cssFile !== undefined ? { cssFile: scale.cssFile } : {}) });
      if (found === undefined) {
        const why = substituted(layer, scale);
        const copied = refCopied(layer);
        found = { scale, layer, product: p, ...(copied !== undefined ? { copied } : {}), ...(why !== undefined ? { readOnly: why } : {}) };
      }
      if (t.product !== undefined) break;
    }
    if (found === undefined) return fail(404, "No product uses this file as an isoband or isoline layer");
    return { ...found, contexts, ...(users.length > MAX_CONTEXTS ? { contextsTruncated: users.length } : {}) };
  };

  /** Every file the scale is read from (absolute). */
  const filesOf = (l: Located): string[] => {
    const s = new Set<string>([l.product.file, l.scale.layerOrigin.file]);
    for (const b of l.scale.bands) s.add(b.origin.file);
    if (l.scale.generatorOrigin !== undefined) s.add(l.scale.generatorOrigin.file);
    if (l.scale.cssFile !== undefined) s.add(l.scale.cssFile);
    return [...s];
  };

  const colour = (c: Colour | undefined): ColourDto | undefined => {
    if (c === undefined) return undefined;
    if (c.kind !== "rgba") return { kind: c.kind, text: c.source };
    return { kind: "rgba", text: c.source, hex: formatColour({ ...c, a: 1 }, "hex"), alpha: c.a };
  };

  const dtoOf = (l: Located): ScaleDto => {
    const lineOf = h.lineFinder();
    const source = (o: Origin): SourceRef => {
      const file = h.rel(o.file) ?? h.rel(l.product.file)!;
      const line = o.offset !== undefined && h.rel(o.file) !== undefined ? lineOf(o.file, o.offset) : undefined;
      return { file, ...(line !== undefined ? { line } : {}), ...(o.via !== undefined ? { via: o.via } : {}) };
    };
    const s = l.scale;
    const bands = s.bands.map((b): ScaleBandDto => {
      const raw = isObj(b.raw) ? b.raw : {};
      const fill = colour(b.fill);
      const stroke = colour(b.stroke);
      return {
        ...(b.lo !== undefined ? { lo: b.lo } : {}),
        ...(b.hi !== undefined ? { hi: b.hi } : {}),
        ...(b.value !== undefined ? { value: b.value } : {}),
        // an isoband written with `value`: one value is both limits (and wins over lolimit / hilimit)
        ...(s.kind === "isoband" && "value" in raw ? { point: true, ...(b.lo !== undefined ? { value: b.lo } : {}) } : {}),
        ...(b.strokeWidth !== undefined ? { strokeWidth: b.strokeWidth } : {}),
        strokeWidthSource: b.strokeWidthSource ?? "none",
        ...(b.qid !== undefined ? { qid: b.qid } : {}),
        ...(b.className !== undefined ? { className: b.className } : {}),
        ...(b.autoQid ? { autoQid: true } : {}),
        ...(b.autoClass ? { autoClass: true } : {}),
        ...(fill !== undefined ? { fill } : {}),
        ...(stroke !== undefined ? { stroke } : {}),
        colourSource: b.colourSource,
        strokeSource: b.strokeSource,
        source: source(b.origin),
        path: b.origin.path,
        hasAttributes: isObj(raw.attributes) && !b.attributesIncluded,
        ...(b.attributesIncluded ? { attributesIncluded: true } : {}),
      };
    });
    const issues: Issue[] = [...checkScale(s, s.cssDoc)];
    if (s.cssDoc !== undefined) issues.push(...s.cssDoc.issues);
    const hashes: Record<RelPath, string> = {};
    const usedBy: Record<RelPath, ProductEntry[]> = {};
    const index = state.index();
    for (const f of filesOf(l)) {
      const r = h.rel(f);
      const bytes = co.fs.readBytes?.(f);
      if (r === undefined || bytes === undefined) continue;
      hashes[r] = sha256(bytes);
      if (index !== undefined) usedBy[r] = index.usage.usedBy(f).map((p) => h.entry(p, index));
    }
    const pattern = detectPattern(s);
    const cssFile = s.cssFile === undefined ? undefined : h.rel(s.cssFile);
    const parameter = scalarString(l.layer, "parameter");
    const pressRoot = l.product.root === "dali" ? resolveProduct(co, l.product).root : undefined;
    const pressNode = pressRoot?.kind === "object" ? pressRoot.entries.get("press") : undefined;
    const pressPalette = pressNode !== undefined ? scalarString(pressNode, "palette") : undefined;
    return {
      kind: s.kind,
      bands,
      ...(parameter !== undefined ? { parameter } : {}),
      ...(pressPalette !== undefined ? { pressPalette } : {}),
      ...(s.generator !== undefined ? { generator: s.generator } : {}),
      ...(s.generatorOrigin !== undefined ? { generatorSource: source(s.generatorOrigin), generatorPath: s.generatorOrigin.path } : {}),
      ...(s.autoqid !== undefined ? { autoqid: s.autoqid } : {}),
      ...(s.autoclass !== undefined ? { autoclass: s.autoclass } : {}),
      ...(s.css !== undefined ? { css: s.css } : {}),
      ...(cssFile !== undefined ? { cssFile } : {}),
      layerSource: source(s.layerOrigin),
      ...(pattern !== undefined ? { pattern } : {}),
      issues: issues.map(h.issue),
      hashes,
      ...(index !== undefined ? { usedBy } : {}),
      product: h.rel(l.product.file)!,
      ...(l.contexts !== undefined
        ? { contexts: l.contexts.map((c) => {
            const css = c.cssFile === undefined ? undefined : h.rel(c.cssFile);
            return { product: h.rel(c.product.file)!, name: c.product.name, ...(css !== undefined ? { cssFile: css } : {}) };
          }) }
        : {}),
      ...(l.contextsTruncated !== undefined ? { contextsTruncated: l.contextsTruncated } : {}),
      ...(l.readOnly !== undefined ? { readOnly: l.readOnly } : {}),
      ...(l.copied !== undefined ? { copiedFrom: source(l.copied.origin) } : {}),
    };
  };

  /**
   * Classes that must not be renamed or moved:
   * - classes of the CSS file used by the bands of other scales: every isoband / isoline layer of the
   *   products using the CSS file (all variants) that resolves its css to the same file, except the
   *   layers whose bands are the target's own bands;
   * - the classes of the target's own bands when a product uses those bands with another CSS file
   *   (renaming them in the shared bands file would leave that CSS without its rules).
   */
  const sharedClasses = (l: Located, r: Reader): Set<string> => {
    const out = new Set<string>();
    const cssFile = l.scale.cssFile;
    const index = state.index() ?? fail(409, "Classes shared with other products are known when indexing finishes; try again shortly");
    const key = (o: Origin) => `${o.file}\0${JSON.stringify(o.path)}`;
    const own = new Set(l.scale.bands.map((b) => key(b.origin)));
    if (l.scale.generatorOrigin !== undefined) own.add(key(l.scale.generatorOrigin));
    const classes = (s: Scale) => s.bands.flatMap((b) => (b.className ?? "").split(/\s+/).filter((c) => c !== ""));
    const users = new Map<string, ProductRef>();
    const files = new Set([...(cssFile !== undefined ? [cssFile] : []), ...l.scale.bands.map((b) => b.origin.file)]);
    for (const f of files) for (const p of index.usage.usedBy(f)) users.set(p.file, p);
    for (const p of users.values()) {
      for (const t of r.productTrees(p))
        for (const layer of scaleLayers(t.root)) {
          const s = r.scale(p, layer);
          if (s === undefined) continue;
          const mine = s.bands.length > 0 ? s.bands.every((b) => own.has(key(b.origin))) : s.generatorOrigin === undefined || own.has(key(s.generatorOrigin));
          if (mine) {
            if (s.cssFile !== undefined && s.cssFile !== cssFile) for (const c of classes(s)) out.add(c);
          } else if (cssFile !== undefined && s.cssFile === cssFile) for (const c of classes(s)) out.add(c);
        }
    }
    return out;
  };

  const run = (fn: () => unknown, reply: FastifyReply) => {
    try {
      return fn();
    } catch (err) {
      if (err instanceof Answer) return reply.code(err.status).send(err.body);
      throw err;
    }
  };

  app.get("/api/scale", async (request, reply) =>
    run(() => {
      const t = parseTarget(request.query, true) ?? fail(400, "Bad scale parameters");
      return dtoOf(locate(t, new Reader(co)));
    }, reply),
  );

  /**
   * The scales the customer's products use for the layer's parameter (same layer type), most used first: an
   * include file is one scale; an inline scale is identified by its limits and colours.
   */
  app.get("/api/scale/usage", async (request, reply) =>
    run((): ScaleUsageDto => {
      const t = parseTarget(request.query, true) ?? fail(400, "Bad scale parameters");
      if (!("layer" in t)) return fail(400, "A layer target is needed");
      const reader = new Reader(co);
      const l = locate(t, reader);
      const parameter = scalarString(l.layer, "parameter");
      if (parameter === undefined) return { scales: [] };
      const type = scalarString(l.layer, "layer_type");
      const keyOf = (sc: Scale, p: ProductRef): { key: string; label: string; file?: RelPath } => {
        const f = sc.bands[0]?.origin.file;
        if (f !== undefined && f !== p.file) { const rel = h.rel(f); if (rel !== undefined) return { key: `file:${rel}`, label: rel, file: rel }; }
        return { key: `inline:${JSON.stringify(sc.bands.map((b) => [b.lo, b.hi, b.value, b.fill?.kind === "rgba" ? formatColour(b.fill, "hex") : b.stroke?.kind === "rgba" ? formatColour(b.stroke, "hex") : ""]))}`, label: `written in ${p.name}` };
      };
      const mine = keyOf(l.scale, l.product).key;
      const found = new Map<string, { label: string; file?: RelPath; products: string[]; source: ScaleTarget }>();
      for (const p of listProducts(co, l.product.root, l.product.customer)) {
        let trees: Tree[];
        try { trees = reader.productTrees(p).slice(0, 1); } catch { continue; }
        for (const tree of trees)
          for (const { node, path } of scaleLayersAt(tree.root)) {
            if (scalarString(node, "parameter") !== parameter || scalarString(node, "layer_type") !== type) continue;
            const sc = reader.scale(p, node);
            if (sc === undefined || sc.kind === "isoline-generator" || sc.bands.length === 0) continue;
            const k = keyOf(sc, p);
            const e = found.get(k.key) ?? { label: k.label, ...(k.file ? { file: k.file } : {}), products: [], source: { product: h.rel(p.file)!, layer: path } };
            if (!e.products.includes(p.name)) e.products.push(p.name);
            found.set(k.key, e);
          }
      }
      const scales = [...found].map(([key, e]) => ({ label: e.label, ...(e.file ? { file: e.file } : {}), count: e.products.length, products: e.products.slice(0, 10), source: e.source, ...(key === mine ? { current: true as const } : {}) }))
        .sort((a, b) => b.count - a.count || a.label.localeCompare(b.label)).slice(0, 12);
      return { parameter, scales };
    }, reply),
  );

  app.post("/api/scale/op", async (request, reply) => {
    const body = request.body;
    const bad = () => reply.code(400).send({ error: "Bad scale op request" });
    if (!isObj(body)) return bad();
    const target = parseTarget(body.target);
    const op = body.op as ScaleOp;
    const args = body.args;
    const baseHashes = body.baseHashes;
    const label = body.label;
    if (target === undefined || !OPS.includes(op) || !isObj(args) || !isObj(baseHashes) || (label !== undefined && (typeof label !== "string" || label.length > 200)))
      return bad();
    if (!Object.entries(baseHashes).every(([k, v]) => typeof k === "string" && typeof v === "string" && /^[0-9a-f]{64}$/.test(v))) return bad();
    const hashes = baseHashes as Record<RelPath, string>;
    const targetRel = "layer" in target ? target.product : target.file;

    const outcome = await editor.editPlanned((): BatchEditRequest => {
      const reader = new Reader(co);
      let l: Located;
      try {
        l = locate(target, reader);
      } catch (err) {
        if (err instanceof Answer) return stop(err.status, err.body);
        throw err;
      }
      // Everything the UI saw must be unchanged: indices name the bands it showed.
      for (const [rel, hash] of Object.entries(hashes)) {
        const abs = toAbs(co, rel);
        const bytes = abs === undefined ? undefined : co.fs.readBytes?.(abs);
        if (bytes === undefined || sha256(bytes) !== hash) conflict(rel, bytes);
      }
      if (l.readOnly !== undefined) refused(targetRel, l.readOnly);
      let edits: FileEdits;
      try {
        if (op === "densify") edits = densify(target, l, args);
        else edits = compute(l, op, args, reader, (src) => {
          try {
            return locate(src, reader).scale;
          } catch (err) {
            if (err instanceof Answer) return refused(targetRel, `The source scale cannot be read: ${String(err.body.error)}`);
            throw err;
          }
        });
      } catch (err) {
        if (err instanceof ScaleOpError) return refused(targetRel, h.message(err.message));
        if (err instanceof Answer) return stop(err.status, err.body);
        throw err;
      }
      const out: EditRequest[] = edits.map((e) => {
        const rel = h.rel(e.file) ?? refused(targetRel, "The edit would go outside the checkout");
        const baseHash = hashes[rel];
        if (baseHash === undefined) {
          const bytes = co.fs.readBytes?.(e.file);
          return conflict(rel, bytes);
        }
        return { file: rel, baseHash, ...(e.json !== undefined ? { json: e.json } : {}), ...(e.css !== undefined ? { css: e.css } : {}) };
      });
      return { edits: out, label: typeof label === "string" ? label : `Scale: ${op}` };
    });
    return reply.code(outcome.status).send(outcome.body);
  });

  /**
   * Densify: every closed isoband in from..to-1 split into `parts` (2-4) equal bands by the split operation,
   * one after another on an overlay of the checkout (each split sees the previous ones), then the pieces of
   * each band coloured from its colour towards the next band's by the palette operation. The edits are the
   * concatenation per file, so they apply in order as one batch. Colours are left as they are when the
   * palette refuses (a class shared by the pieces).
   */
  function densify(target: ScaleTarget, l: Located, a: Record<string, unknown>): FileEdits {
    const parts = a.parts;
    if (typeof parts !== "number" || !Number.isInteger(parts) || parts < 2 || parts > 4) return fail(400, "Bad argument parts");
    const s0 = l.scale;
    if (s0.kind !== "isoband") throw new ScaleOpError("Only isoband scales can be densified");
    const from = a.from === undefined ? 0 : isIdx(a.from) ? a.from : fail(400, "Bad argument from");
    const to = a.to === undefined ? s0.bands.length : isIdx(a.to) ? a.to : fail(400, "Bad argument to");
    if (from > to || to > s0.bands.length) throw new ScaleOpError(`Band range out of range: ${from}…${to}`);
    const which = s0.bands.map((b, i) => i >= from && i < to && b.lo !== undefined && b.hi !== undefined && b.hi > b.lo && !(isObj(b.raw) && "value" in b.raw));
    if (!which.some(Boolean)) throw new ScaleOpError("No band with both limits to densify in the range");
    const changes = new Map<string, string | null>();
    const lists = new Map<string, { json: JsonEdit[]; css: CssEdit[] }>();
    const textOf = (abs: string) => changes.get(abs) ?? co.fs.readText(abs) ?? "";
    const apply = (fe: FileEdits) => {
      for (const e of fe) {
        let t = textOf(e.file);
        const list = lists.get(e.file) ?? { json: [], css: [] };
        if (e.json?.length) { const r = applyJsonEdits(t, e.json); if (!r.ok) throw new ScaleOpError(r.reason); t = r.text; list.json.push(...e.json); }
        if (e.css?.length) { const r = applyCssEdits(t, e.css); if (!r.ok) throw new ScaleOpError(r.reason); t = r.text; list.css.push(...e.css); }
        changes.set(e.file, t);
        lists.set(e.file, list);
      }
    };
    const now = () => locate(target, new Reader({ ...co, fs: overlayFs(co.fs, changes) })).scale;
    const tidy = (x: number) => Number(x.toPrecision(12));
    // highest band first: the indices of the lower bands stay valid
    for (let i = s0.bands.length - 1; i >= 0; i--) {
      if (!which[i]) continue;
      const b = s0.bands[i]!;
      const step = (b.hi! - b.lo!) / parts;
      for (let k = 1; k < parts; k++) apply(splitBand(now(), i + k - 1, tidy(b.lo! + k * step)));
    }
    let start = 0;
    const starts = s0.bands.map((_, i) => { const at = start; start += which[i] ? parts : 1; return at; });
    for (let i = 0; i < s0.bands.length - 1; i++) {
      const c = s0.bands[i]!.fill, next = s0.bands[i + 1]!.fill;
      if (!which[i] || c?.kind !== "rgba" || next?.kind !== "rgba") continue;
      try {
        apply(applyPalette(now(), [formatColour(c, "hex"), formatColour(next, "hex")], { from: starts[i]!, to: starts[i]! + parts + 1 }));
      } catch (err) {
        // a class the pieces share cannot carry two colours: they keep the band's colour
        if (!(err instanceof ScaleOpError)) throw err;
      }
    }
    return [...lists].map(([file, x]) => ({ file, ...(x.json.length ? { json: x.json } : {}), ...(x.css.length ? { css: x.css } : {}) }));
  }

  /** The ScaleOpError-throwing core call for an op; malformed args answer 400. */
  function compute(l: Located, op: ScaleOp, a: Record<string, unknown>, r: Reader, source: (t: ScaleTarget) => Scale): FileEdits {
    const s = l.scale;
    const num = (k: string, optional = false): number | undefined => {
      const v = a[k];
      if (v === undefined && optional) return undefined;
      return typeof v === "number" && Number.isFinite(v) ? v : fail(400, `Bad argument ${k}`);
    };
    const idx = (k: string, optional = false): number | undefined => {
      const v = a[k];
      if (v === undefined && optional) return undefined;
      return isIdx(v) ? v : fail(400, `Bad argument ${k}`);
    };
    const str = (k: string): string => (typeof a[k] === "string" ? (a[k] as string) : fail(400, `Bad argument ${k}`));
    switch (op) {
      case "split":
        return splitBand(s, idx("index")!, num("at")!);
      case "merge":
        return mergeBands(s, idx("index")!);
      case "insert": {
        const band: { lo?: number; hi?: number; value?: number; colour?: string } = {};
        for (const k of ["lo", "hi", "value"] as const) {
          const v = num(k, true);
          if (v !== undefined) band[k] = v;
        }
        if (a.colour !== undefined) band.colour = str("colour");
        return insertBand(s, idx("index")!, band);
      }
      case "shift": {
        const from = idx("from", true);
        const to = idx("to", true);
        return shiftLimits(s, num("delta")!, from ?? 0, to ?? s.bands.length, sharedClasses(l, r));
      }
      case "regenerate": {
        const p = a.pattern;
        if (!isObj(p) || (p.qid !== undefined && typeof p.qid !== "string") || (p.className !== undefined && typeof p.className !== "string"))
          return fail(400, "Bad argument pattern");
        const pattern = { ...(typeof p.qid === "string" ? { qid: p.qid } : {}), ...(typeof p.className === "string" ? { className: p.className } : {}) };
        return regenerateNames(s, pattern, sharedClasses(l, r));
      }
      case "palette": {
        const stops = a.stops;
        if (!Array.isArray(stops) || stops.length < 2 || stops.length > 5 || !stops.every((x) => typeof x === "string")) return fail(400, "Bad argument stops");
        const from = idx("from", true);
        const to = idx("to", true);
        return applyPalette(s, stops as string[], { ...(from !== undefined ? { from } : {}), ...(to !== undefined ? { to } : {}) });
      }
      case "copyPalette": {
        const t = parseTarget(a.source) ?? fail(400, "Bad argument source");
        return copyPalette(s, source(t));
      }
      case "colour": {
        const which = a.which;
        if (which !== "fill" && which !== "stroke") return fail(400, "Bad argument which");
        const c = str("colour");
        if (parseColour(c).kind === "opaque") throw new ScaleOpError(`Not a colour: ${c}`);
        return setBandColour(s, idx("index")!, c, which);
      }
      case "strokeWidth":
        return setBandStrokeWidth(s, idx("index")!, str("value"));
      case "generator":
        return setGenerator(s, str("key"), num("value")!);
      case "densify":
        return fail(400, "densify is not a single operation");
    }
  }

  app.get("/api/styles", async (request, reply) =>
    run((): StylesDto => {
      const rel = (request.query as { product?: unknown }).product;
      if (typeof rel !== "string") return fail(400, "Bad product parameter");
      const p = productOf(rel);
      const resolved = resolveProduct(co, p);
      const lineOf = h.lineFinder();
      const source = (n: RNode | undefined): SourceRef | undefined => {
        if (n === undefined) return undefined;
        const file = h.rel(n.origin.file);
        if (file === undefined) return undefined;
        const line = n.origin.offset !== undefined ? lineOf(n.origin.file, n.origin.offset) : undefined;
        return { file, ...(line !== undefined ? { line } : {}), ...(n.origin.via !== undefined ? { via: n.origin.via } : {}) };
      };
      const str = (n: RNode | undefined) => (n?.kind === "scalar" && typeof n.value === "string" ? n.value : undefined);
      const root = resolved.root;
      const styles = styleModel(resolved).styles.map((st, si) => {
        const styleNode = nodeAt(root, ["styles", si]);
        const src = source(styleNode);
        return {
          name: st.name,
          ...(st.title !== undefined ? { title: st.title } : {}),
          ...(src !== undefined ? { source: src } : {}),
          overrides: st.overrides.map((o): StyleOverrideDto => {
            const n = nodeAt(root, o.path);
            const os = source(n);
            const base = o.matches === undefined ? undefined : nodeAt(root, o.matches);
            const bs = source(base);
            const bType = base?.kind === "object" ? str(base.entries.get("layer_type")) : undefined;
            const bQid = base?.kind === "object" ? str(base.entries.get("qid")) : undefined;
            return {
              ...(o.qid !== undefined ? { qid: o.qid } : {}),
              ...(o.tag !== undefined ? { tag: o.tag } : {}),
              path: o.path,
              ...(os !== undefined ? { source: os } : {}),
              value: n === undefined ? null : toJson(n),
              ...(o.issue !== undefined ? { issue: o.issue } : {}),
              ...(o.matches !== undefined
                ? { base: { path: o.matches, ...(bType !== undefined ? { layerType: bType } : {}), ...(bQid !== undefined ? { qid: bQid } : {}), ...(bs !== undefined ? { source: bs } : {}) } }
                : {}),
            };
          }),
        };
      });
      return { styles };
    }, reply),
  );
}
