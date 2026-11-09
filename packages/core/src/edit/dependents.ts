// What else in a product depends on one layer (ruling R10): other nodes that use the SVG ids the
// layer defines (masks, clip paths, filters, `use` elements), `ref:` strings whose target the
// layer operation removes or moves, and the styles and variant keys that address its qids.
import type { JsonPath, JsonValue } from "../types.js";
import { parseJsonPath } from "../resolve/preprocess.js";
import { resolveProduct } from "../resolve/product.js";
import { toJson, type RNode, type RObject } from "../resolve/rnode.js";
import { asciiLower } from "../resolve/substitute.js";
import type { Checkout, ProductRef } from "../tree/tree.js";
import { styleKeyOf } from "../validate/style-match.js";
import { IdSet, svgIdSet, svgIris, type IriDef } from "../validate/iris.js";
import { expandWmsLayers } from "../variants/variants.js";

/**
 * The structural operation the dependents are computed for.
 * - delete: the layer at layerPath is removed;
 * - move: it is moved into the layers array toParent at toIndex (counted before the removal, as moveLayer);
 * - insert: a new element is inserted into the array `parent` at `index` (add, duplicate).
 */
export type LayerOp =
  | { kind: "delete" }
  | { kind: "move"; toParent: JsonPath; toIndex: number }
  | { kind: "insert"; parent: JsonPath; index: number };

/** A value that uses an id: `path` is its path in `file` (the file it is written in). */
export interface IdUser { path: JsonPath; attr: string; file?: string; offset?: number }

/**
 * - removed: the ref's target is the layer itself (delete);
 * - inside: the target lies inside the layer (gone after delete, elsewhere after move);
 * - shifted: the target is a later element of an array the operation removes from or inserts into.
 * `at` is the path of the `ref:` string in `file`. `blocks`: after the op the ref would silently copy a
 * different node (a shifted or moved target, or a deleted one whose index a later sibling takes over),
 * so the op is refused; otherwise the ref just fails (ref-missing) and the op is allowed.
 * `via`: the ref depends on the layer only through another `ref:` (its target is or contains that
 * ref string, or its path passes through it), named here.
 */
export interface RefDependent { ref: string; at: JsonPath; file: string; offset?: number; effect: "removed" | "shifted" | "inside"; blocks: boolean; via?: string }

/** An id inside the layer that a copy of it would define again (it comes from an include, a ref: copy or a substitution). */
export interface CopiedId { id: string; file: string; offset?: number; via?: "include" | "ref" | "substitution" }

/** `at` is the path of the style layer or the variant member in `file`. */
export interface QidUser { qid: string; kind: "style" | "variant"; where: string; file?: string; at?: JsonPath; offset?: number }

export interface Dependents {
  /** SVG ids the layer defines (see svgIris: `id`s, some layer types' qids, band ids) that are used outside it; only ids with users. */
  ids: { id: string; users: IdUser[] }[];
  /** `ref:` strings whose target the operation removes or moves. */
  refs: RefDependent[];
  /** Style override layers and variant keys addressing a qid of the layer. */
  qidUsers: QidUser[];
  /**
   * Ids written in the layer's resolved subtree by text outside the product file's own copy of it
   * (an include, a ref: copy, a substitution). A duplicate copies the json: / ref: text, not the
   * ids, so it cannot rename them: the server would refuse the duplicate id.
   */
  copiedIds: CopiedId[];
}

export interface DependentsInput {
  /** The product file's own parsed value. */
  raw: JsonValue;
  /** The resolved product: one root, or each WMS layer (variant) root. */
  resolved: RNode | RNode[];
  /** The layer's path in the product file (an outline node written in the file itself). */
  layerPath: JsonPath;
  /**
   * The product with includes inlined but refs not yet dereferenced (resolveProduct stage 3): its
   * `ref:` strings, with the files they are written in. Without it, only the product file's own are seen.
   */
  refSource?: RNode;
  /** Default: delete. */
  op?: LayerOp;
}

const isObj = (n: RNode | undefined): n is RObject => n?.kind === "object";
const isJsonObj = (v: unknown): v is { [k: string]: JsonValue } => typeof v === "object" && v !== null && !Array.isArray(v);
const startsWith = (p: JsonPath, prefix: JsonPath) => p.length >= prefix.length && prefix.every((s, i) => p[i] === s);
const samePath = (a: JsonPath, b: JsonPath) => a.length === b.length && startsWith(a, b);
const str = (n: RNode | undefined) => (n?.kind === "scalar" && typeof n.value === "string" ? n.value : undefined);

/** The ids a string value refers to: every `url(#name[?params])`, and `#name` in href / xlink:href. */
export function idReferences(attr: string, value: string): string[] {
  const out: string[] = [];
  for (const m of value.matchAll(/url\(\s*#([^)?\s]+)[^)]*\)/g)) out.push(m[1]);
  if ((attr === "href" || attr === "xlink:href") && value.startsWith("#") && value.length > 1) out.push(value.slice(1));
  return out;
}

function childAt(n: RNode, seg: string | number): RNode | undefined {
  if (typeof seg === "number") return n.kind === "array" ? n.items[seg] : undefined;
  return n.kind === "object" ? n.entries.get(seg) : undefined;
}

/** The node at `path` of a resolved root when it is the file's own node at that very path (not a ref copy or a substitution). */
function layerIn(root: RNode, path: JsonPath): RNode | undefined {
  let n: RNode | undefined = root;
  for (const s of path) {
    n = n === undefined ? undefined : childAt(n, s);
    if (n === undefined) return undefined;
  }
  const o = n.origin;
  return o.file === root.origin.file && o.via === undefined && samePath(o.path, path) ? n : undefined;
}

/**
 * The nodes below the layer that are not the product file's own text at that place, with the way
 * they got there: an include, a ref: copy or a substitution (inherited by their descendants).
 */
function foreignNodes(layer: RNode, productFile: string): Map<RNode, CopiedId["via"]> {
  const out = new Map<RNode, CopiedId["via"]>();
  const walk = (n: RNode, inherited: CopiedId["via"] | null) => {
    const own = n.origin.via ?? (n.origin.file !== productFile ? "include" : undefined);
    const via = inherited ?? own ?? null;
    if (via !== null) out.set(n, via);
    if (n.kind === "array") n.items.forEach((x) => walk(x, via));
    else if (n.kind === "object") for (const v of n.entries.values()) walk(v, via);
  };
  walk(layer, null);
  return out;
}

function qidsIn(n: RNode, out: string[]): string[] {
  if (n.kind === "array") n.items.forEach((x) => qidsIn(x, out));
  else if (n.kind === "object")
    for (const [k, v] of n.entries) {
      const s = str(v);
      if (k === "qid" && s !== undefined) { if (!out.includes(s)) out.push(s); }
      else qidsIn(v, out);
    }
  return out;
}

// --- path mapping through an operation ------------------------------------------------------------

/** The path `t` names after removing the element `at`; undefined when t lies in it. */
function afterRemove(t: JsonPath, at: JsonPath): JsonPath | undefined {
  if (startsWith(t, at)) return undefined;
  const arr = at.slice(0, -1);
  const i = at[at.length - 1] as number;
  const k = arr.length;
  if (startsWith(t, arr) && t.length > k && typeof t[k] === "number" && (t[k] as number) > i) {
    const u = [...t];
    u[k] = (t[k] as number) - 1;
    return u;
  }
  return t;
}

function afterInsert(t: JsonPath, parent: JsonPath, index: number): JsonPath {
  const k = parent.length;
  if (startsWith(t, parent) && t.length > k && typeof t[k] === "number" && (t[k] as number) >= index) {
    const u = [...t];
    u[k] = (t[k] as number) + 1;
    return u;
  }
  return t;
}

/** Where `t` is after the op (undefined: gone). Mirrors moveLayer's destination arithmetic. */
export function mapPath(t: JsonPath, layerPath: JsonPath, op: LayerOp): JsonPath | undefined {
  if (op.kind === "insert") return afterInsert(t, op.parent, op.index);
  if (op.kind === "delete") return afterRemove(t, layerPath);
  const arr = layerPath.slice(0, -1);
  const i = layerPath[layerPath.length - 1] as number;
  let target = op.toParent;
  let idx = op.toIndex;
  if (samePath(arr, op.toParent)) {
    if (op.toIndex === i || op.toIndex === i + 1) return t;
    if (op.toIndex > i) idx = op.toIndex - 1;
  } else if (op.toParent.length > arr.length && startsWith(op.toParent, arr)) {
    const seg = op.toParent[arr.length];
    if (typeof seg === "number" && seg > i) {
      target = [...op.toParent];
      target[arr.length] = seg - 1;
    }
  }
  if (startsWith(t, layerPath)) return [...target, idx, ...t.slice(layerPath.length)];
  return afterInsert(afterRemove(t, layerPath)!, target, idx);
}

// --- refs ---------------------------------------------------------------------------------------

interface RefString { ref: string; loc: JsonPath; file: string; at: JsonPath; offset?: number }

function refStrings(input: DependentsInput, productFile: string): RefString[] {
  const out: RefString[] = [];
  if (input.refSource !== undefined) {
    const walk = (n: RNode, loc: JsonPath) => {
      if (n.kind === "array") n.items.forEach((x, i) => walk(x, [...loc, i]));
      else if (n.kind === "object") for (const [k, v] of n.entries) walk(v, [...loc, k]);
      else if (typeof n.value === "string" && n.value.startsWith("ref:"))
        out.push({ ref: n.value, loc, file: n.origin.file, at: n.origin.path, ...(n.origin.offset !== undefined ? { offset: n.origin.offset } : {}) });
    };
    walk(input.refSource, []);
  } else {
    const walk = (v: JsonValue, loc: JsonPath) => {
      if (Array.isArray(v)) v.forEach((x, i) => walk(x, [...loc, i]));
      else if (isJsonObj(v)) for (const [k, x] of Object.entries(v)) walk(x, [...loc, k]);
      else if (typeof v === "string" && v.startsWith("ref:")) out.push({ ref: v, loc, file: productFile, at: loc });
    };
    walk(input.raw, []);
  }
  return out;
}

const refTarget = (ref: string): JsonPath =>
  parseJsonPath("." + ref.slice(4)).map((a) => (a.kind === "index" ? a.index : a.key));

const isRef = (n: RNode | undefined): n is RNode & { kind: "scalar"; value: string } =>
  n?.kind === "scalar" && typeof n.value === "string" && n.value.startsWith("ref:");

/**
 * The paths a ref's copy depends on in the pre-dereference tree, each with the ref string that led
 * there (undefined for the ref's own target): its target path; when that path passes through
 * another ref string, the path continued from that ref's target; and, recursively, the targets of
 * the ref strings inside the target (the server copies them dereferenced when it reached them
 * first). Undefined when the target does not exist (ref-missing reports it).
 */
function dependencyPaths(tree: RNode, ref: string): { path: JsonPath; via?: string }[] | undefined {
  const out: { path: JsonPath; via?: string }[] = [];
  const seen = new Set<string>();
  const follow = (path: JsonPath, via: string | undefined, depth: number): boolean => {
    if (depth > 64 || seen.has(JSON.stringify(path))) return true; // a cycle: the server leaves the string
    seen.add(JSON.stringify(path));
    out.push(via === undefined ? { path } : { path, via });
    let n: RNode | undefined = tree;
    for (let i = 0; i < path.length; i++) {
      if (isRef(n)) return follow([...refTarget(n.value), ...path.slice(i)], n.value, depth + 1);
      n = childAt(n!, path[i]);
      if (n === undefined) return false;
    }
    const inner: string[] = [];
    const collect = (x: RNode) => {
      if (isRef(x)) inner.push(x.value);
      else if (x.kind === "array") x.items.forEach(collect);
      else if (x.kind === "object") for (const v of x.entries.values()) collect(v);
    };
    collect(n!);
    for (const r of inner) follow(refTarget(r), r, depth + 1);
    return true;
  };
  return follow(refTarget(ref), undefined, 0) ? out : undefined;
}

function classifyRefs(input: DependentsInput, productFile: string, op: LayerOp): RefDependent[] {
  const { layerPath } = input;
  const out: RefDependent[] = [];
  // After a delete, a later sibling takes over the layer's index: refs into the layer then copy it instead.
  const i = layerPath[layerPath.length - 1] as number;
  const next = [...layerPath.slice(0, -1), i + 1];
  const tree = input.refSource ?? (Array.isArray(input.resolved) ? input.resolved[0] : input.resolved);
  const hasNext = tree !== undefined && next.reduce<RNode | undefined>((n, s) => (n === undefined ? undefined : childAt(n, s)), tree) !== undefined;
  for (const r of refStrings(input, productFile)) {
    // A ref written in the deleted layer goes with it.
    if (op.kind === "delete" && startsWith(r.loc, layerPath)) continue;
    // A ref whose target does not exist is reported by the checks (ref-missing). Without the
    // pre-dereference tree only the ref's own target is analysed.
    const deps = input.refSource !== undefined ? dependencyPaths(input.refSource, r.ref) : [{ path: refTarget(r.ref) }];
    if (deps === undefined) continue;
    for (const { path: t, via } of deps) {
      let effect: RefDependent["effect"] | undefined;
      const inLayer = op.kind !== "insert" && startsWith(t, layerPath);
      if (op.kind === "delete" && inLayer) effect = t.length === layerPath.length ? "removed" : "inside";
      else {
        const m = mapPath(t, layerPath, op);
        if (m === undefined || !samePath(m, t)) effect = inLayer ? "inside" : "shifted";
      }
      if (effect === undefined) continue;
      const blocks = effect === "shifted" || op.kind === "move" || (op.kind === "delete" && hasNext);
      const { loc: _loc, ...rest } = r;
      out.push({ ...rest, effect, blocks, ...(via !== undefined ? { via } : {}) });
      break; // the first path the op changes decides
    }
  }
  return out;
}

/** The refs that make the op refuse: their target would silently become another node. */
export function blockingRefs(d: Dependents): RefDependent[] {
  return d.refs.filter((r) => r.blocks);
}

// --- the analysis -------------------------------------------------------------------------------

const offsetOf = (n: RNode) => (n.origin.offset !== undefined ? { offset: n.origin.offset } : {});

/** Everything that depends on the layer at `layerPath` for `op` (see Dependents). */
export function layerDependents(input: DependentsInput): Dependents {
  const op = input.op ?? { kind: "delete" };
  const roots = Array.isArray(input.resolved) ? input.resolved : [input.resolved];
  const productFile = roots[0]?.origin.file ?? "";
  const seen = new Set<string>();
  const once = (k: unknown[]) => {
    const s = JSON.stringify(k);
    if (seen.has(s)) return false;
    seen.add(s);
    return true;
  };

  const ids = new Map<string, IdUser[]>();
  const qidUsers: QidUser[] = [];
  const copiedIds: CopiedId[] = [];
  const layerQids: string[] = [];
  for (const root of roots) {
    const layer = layerIn(root, input.layerPath);
    if (layer === undefined) continue;
    const defs: IriDef[] = [];
    svgIris(layer, (d) => defs.push(d));
    const own = new IdSet();
    defs.forEach((d) => own.add(d));
    // A node written inside the layer in the product file, also when a ref: copy puts it elsewhere.
    const fromLayer = (n: RNode) => n === layer || (n.origin.file === productFile && startsWith(n.origin.path, input.layerPath));
    // An id also defined outside the layer keeps its users.
    const elsewhere = svgIdSet(root, fromLayer);
    const foreign = foreignNodes(layer, productFile);
    for (const d of defs) {
      if (!d.parts.every((x) => foreign.has(x)) || !once(["copied", d.id])) continue;
      const src = d.parts[d.parts.length - 1];
      const via = foreign.get(src);
      copiedIds.push({ id: d.numbered ? `${d.id}1…` : d.id, file: src.origin.file, ...offsetOf(src), ...(via !== undefined ? { via } : {}) });
    }
    const walk = (n: RNode) => {
      if (fromLayer(n)) return;
      if (n.kind === "array") n.items.forEach(walk);
      else if (n.kind === "object")
        for (const [k, v] of n.entries) {
          const s = str(v);
          if (s === undefined) { walk(v); continue; }
          for (const id of idReferences(k, s)) {
            if (!own.has(id) || elsewhere.has(id) || !once(["id", id, v.origin.file, v.origin.path, k])) continue;
            const user: IdUser = { path: v.origin.path, attr: k, ...(v.origin.file ? { file: v.origin.file } : {}), ...offsetOf(v) };
            const list = ids.get(id);
            if (list) list.push(user); else ids.set(id, [user]);
          }
        }
    };
    walk(root);

    const qids = qidsIn(layer, []);
    for (const q of qids) if (!layerQids.includes(q)) layerQids.push(q);
    // Style override layers (StyleSelection getKey: the qid as a string, compared exactly).
    if (isObj(root)) {
      const styles = root.entries.get("styles");
      if (styles?.kind === "array")
        for (const style of styles.items) {
          if (!isObj(style)) continue;
          const sl = style.entries.get("layers");
          if (sl?.kind !== "array") continue;
          const name = str(style.entries.get("name")) ?? "";
          for (const l of sl.items) {
            if (!isObj(l)) continue;
            const key = styleKeyOf(l);
            if (key === "" || !qids.includes(key) || !once(["style", key, l.origin.file, l.origin.path])) continue;
            qidUsers.push({ qid: key, kind: "style", where: `style "${name}"`, file: l.origin.file, at: l.origin.path, ...offsetOf(l) });
          }
        }
    }
  }

  // Variant keys `<qid>.<path>` (the server compares qids ASCII case-insensitively in the first phase).
  const variants = isJsonObj(input.raw) ? input.raw.variants : undefined;
  if (Array.isArray(variants))
    variants.forEach((v, vi) => {
      if (!isJsonObj(v)) return;
      const name = typeof v.name === "string" ? v.name : `#${vi}`;
      for (const k of Object.keys(v)) {
        const dot = k.indexOf(".");
        if (dot <= 0) continue;
        const q = layerQids.find((x) => asciiLower(x) === asciiLower(k.slice(0, dot)));
        if (q !== undefined) qidUsers.push({ qid: q, kind: "variant", where: `variant "${name}": ${k}`, file: productFile, at: ["variants", vi, k] });
      }
    });

  return {
    ids: [...ids].map(([id, users]) => ({ id, users })),
    refs: classifyRefs(input, productFile, op),
    qidUsers,
    copiedIds,
  };
}

/**
 * layerDependents for a product of a checkout: resolves it (every variant) and its pre-dereference
 * tree. The refs are read from the product without variant substitutions: a `ref:` that only a
 * variant's substitution introduces is not analysed.
 */
export function productDependents(co: Checkout, p: ProductRef, layerPath: JsonPath, op: LayerOp = { kind: "delete" }): Dependents {
  const resolved: RNode[] = [];
  if (p.root === "wms") {
    for (const v of expandWmsLayers(co, p).layers) if (v.root !== undefined) resolved.push(v.root);
  } else {
    const r = resolveProduct(co, p);
    if (r.root !== undefined) resolved.push(r.root);
  }
  const pre = resolveProduct(co, p, { stage: 3 }).root;
  const raw = resolveProduct(co, p, { stage: 1 }).root;
  if (resolved.length === 0 && raw === undefined) return { ids: [], refs: [], qidUsers: [], copiedIds: [] };
  const rawValue = raw === undefined ? null : toJson(raw);
  return layerDependents({ raw: rawValue, resolved: resolved.length ? resolved : [raw!], layerPath, op, ...(pre !== undefined ? { refSource: pre } : {}) });
}

