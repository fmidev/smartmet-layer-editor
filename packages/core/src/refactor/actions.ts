// Refactoring planners (spec §8.3): each returns the file edits, creations and deletions of one
// refactoring, never writing anything. proveEquivalent (refactor/proof.ts) checks a plan.
import type { Fs } from "../fs.js";
import type { JsonEdit } from "../jsondoc/edit.js";
import { applyJsonEdits } from "../jsondoc/edit.js";
import { locatePath, parseJsonDoc } from "../jsondoc/parse.js";
import { createScanner, SyntaxKind } from "jsonc-parser";
import { suggestQid } from "../edit/layers.js";
import type { FileEdits } from "../edit/scale-ops.js";
import { resolveFilePath, resolveJsonInclude } from "../resolve/lookup.js";
import { toJson } from "../resolve/rnode.js";
import { asciiLower } from "../resolve/substitute.js";
import { layersDir, listProducts, looksValidFilename, rootDir, type Checkout, type ProductRef, type RootKind } from "../tree/tree.js";
import type { JsonPath, JsonValue } from "../types.js";
import { compareBytes } from "../util/compare.js";
import { normPath } from "../util/path.js";
import { expandWmsLayers } from "../variants/variants.js";
import type { BlockOccurrence } from "./duplicates.js";
import { overlayFs, productRefOf, type RefactorKind, type RefactorPlan } from "./proof.js";

export type { RefactorKind, RefactorPlan } from "./proof.js";
export type PlanResult = { ok: true; plan: RefactorPlan } | { ok: false; reason: string };

type Obj = { [k: string]: JsonValue };
const isObj = (v: unknown): v is Obj => typeof v === "object" && v !== null && !Array.isArray(v);
const refuse = (reason: string): PlanResult => ({ ok: false, reason });
const planned = (kind: RefactorKind, title: string, p: Omit<RefactorPlan, "kind" | "title">): PlanResult => ({ ok: true, plan: { kind, title, ...p } });
const relTo = (co: Checkout, f: string) => (f.startsWith(co.path + "/") ? f.slice(co.path.length + 1) : f);
const showPath = (p: JsonPath) => p.map((s, i) => (typeof s === "number" ? `[${s}]` : i === 0 ? s : `.${s}`)).join("") || "(root)";

function canonical(v: JsonValue | undefined): string {
  if (v === undefined) return "";
  if (Array.isArray(v)) return "[" + v.map(canonical).join(",") + "]";
  if (isObj(v)) return "{" + Object.keys(v).sort(compareBytes).map((k) => JSON.stringify(k) + ":" + canonical(v[k])).join(",") + "}";
  return JSON.stringify(v);
}

function valueAt(v: JsonValue | undefined, path: JsonPath): JsonValue | undefined {
  let cur = v;
  for (const s of path) {
    if (typeof s === "number") cur = Array.isArray(cur) ? cur[s] : undefined;
    else cur = isObj(cur) && Object.hasOwn(cur, s) ? cur[s] : undefined;
    if (cur === undefined) return undefined;
  }
  return cur;
}

interface Doc {
  text: string;
  value: JsonValue;
}

function readDoc(fs: Fs, file: string): Doc | undefined {
  const text = fs.readText(file);
  if (text === undefined) return undefined;
  const doc = parseJsonDoc(text, file);
  if (doc.value === undefined || doc.issues.some((i) => i.code === "json-syntax")) return undefined;
  return { text, value: doc.value };
}

const rootOf = (co: Checkout, file: string): RootKind | undefined => co.roots.find((r) => file.startsWith(rootDir(co, r) + "/"));

// ---------------------------------------------------------------------------------------------
// Names by which a product reaches a file

/** Relative names below each dir, with and without a leading slash, shortest first. */
function candidateNames(target: string, dirs: string[]): string[] {
  const out = new Set<string>();
  for (const d of dirs) {
    if (!target.startsWith(d + "/")) continue;
    const rel = target.slice(d.length + 1);
    out.add(rel);
    out.add("/" + rel);
  }
  return [...out].filter((n) => !n.includes("./") && !n.includes("..")).sort((a, b) => a.length - b.length || compareBytes(a, b));
}

/** Does `json:<name>` resolve to `target` from the product (resolve_json_include)? */
const jsonResolves = (fs: Fs, co: Checkout, p: ProductRef, name: string, target: string) =>
  resolveJsonInclude(fs, rootDir(co, p.root), layersDir(co, p.root, p.customer) + "/", name).file === normPath(target);

/** Does the `css` name resolve to `target` from the product (Plugin::getStyle)? */
const cssResolves = (fs: Fs, co: Checkout, p: ProductRef, name: string, target: string) =>
  p.customer !== "" && resolveFilePath(fs, rootDir(co, p.root), p.customer, "/layers/", name).file === normPath(target);

/**
 * The shortest name that resolves to `target` from every product (on `fs`), verified. As in the
 * duplication analysis, only a file in the product's own customer's layers/ or under its root's
 * resources/ is offered, never another customer's file (reachable by a root-relative name).
 */
function refName(fs: Fs, co: Checkout, products: ProductRef[], target: string, kind: "json" | "css"): string | undefined {
  const names = new Set<string>();
  for (const p of products) {
    const base = rootDir(co, p.root);
    const layers = layersDir(co, p.root, p.customer);
    if (!normPath(target).startsWith(layers + "/") && !normPath(target).startsWith(`${base}/resources/`)) return undefined;
    const dirs = kind === "json" ? [layers, base, `${base}/resources/layers`, `${base}/resources`] : [layers, base, `${base}/resources/layers/layers`, `${base}/resources/layers`, `${base}/resources`];
    for (const n of candidateNames(normPath(target), dirs)) names.add(n);
  }
  const ok = kind === "json" ? jsonResolves : cssResolves;
  return [...names]
    .sort((a, b) => a.length - b.length || compareBytes(a, b))
    .find((n) => products.every((p) => ok(fs, co, p, n, target)));
}

// ---------------------------------------------------------------------------------------------
// Use an existing include, extract an include

/** Replace the block at `occurrence` by `"json:<name>"` of an include file with the same value. */
export function planUseInclude(co: Checkout, occurrence: BlockOccurrence, includeFile: string): PlanResult {
  const p = productRefOf(co, occurrence.file);
  const doc = p && readDoc(co.fs, occurrence.file);
  if (p === undefined || doc === undefined) return refuse(`${relTo(co, occurrence.file)} is not a readable product file`);
  const block = valueAt(doc.value, occurrence.path);
  if (occurrence.path.length === 0 || !(isObj(block) || Array.isArray(block))) return refuse(`No block at ${showPath(occurrence.path)}`);
  const inc = readDoc(co.fs, includeFile);
  if (inc === undefined) return refuse(`${relTo(co, includeFile)} is not a readable JSON file`);
  if (canonical(inc.value) !== canonical(block)) return refuse(`${relTo(co, includeFile)} differs from the block at ${showPath(occurrence.path)}`);
  const name = refName(co.fs, co, [p], includeFile, "json");
  if (name === undefined) return refuse(`${relTo(co, occurrence.file)} cannot reach ${relTo(co, includeFile)} with a json: name`);
  const edit: JsonEdit = { op: "set", path: occurrence.path, value: `json:${name}` };
  const check = applyJsonEdits(doc.text, [edit]);
  if (!check.ok) return refuse(`${relTo(co, occurrence.file)}: ${check.reason}`);
  return planned("use-include", `Use ${relTo(co, includeFile)} in ${relTo(co, occurrence.file)}`, {
    edits: [{ file: occurrence.file, json: [edit] }],
    creates: [],
    deletes: [],
    affected: [occurrence.file],
  });
}

/** The block's text as written, dedented, when it holds comments; otherwise 2-space JSON. */
function blockText(doc: Doc, path: JsonPath, value: JsonValue): string {
  const plain = JSON.stringify(value, null, 2) + "\n";
  const span = locatePath(parseJsonDoc(doc.text), path);
  if (!span) return plain;
  const raw = doc.text.slice(span.offset, span.offset + span.length);
  const sc = createScanner(raw, false);
  let comments = false;
  for (let k = sc.scan(); k !== SyntaxKind.EOF; k = sc.scan()) if (k === SyntaxKind.LineCommentTrivia || k === SyntaxKind.BlockCommentTrivia) comments = true;
  if (!comments) return plain;
  const lineStart = doc.text.lastIndexOf("\n", span.offset - 1) + 1;
  const lead = /^[ \t]*/.exec(doc.text.slice(lineStart))![0];
  const lines = raw.replace(/\r\n/g, "\n").split("\n");
  const text = [lines[0], ...lines.slice(1).map((l) => (l.startsWith(lead) ? l.slice(lead.length) : l))].join("\n") + "\n";
  const back = parseJsonDoc(text);
  return back.value !== undefined && !back.issues.some((i) => i.code === "json-syntax") && canonical(back.value) === canonical(value) ? text : plain;
}

/**
 * Move a block repeated in product files to a new include file and reference it from every
 * occurrence by the shortest `json:` name that resolves to it from that product.
 */
export function planExtractInclude(co: Checkout, occurrences: BlockOccurrence[], newFile: string): PlanResult {
  const file = normPath(newFile);
  if (occurrences.length === 0) return refuse("No occurrences");
  if (!looksValidFilename(file.slice(file.lastIndexOf("/") + 1))) return refuse(`${relTo(co, file)} is not a valid JSON file name`);
  if (co.fs.isFile(file) || co.fs.isDir(file)) return refuse(`${relTo(co, file)} already exists`);
  const root = rootOf(co, file);
  const inLayers = root !== undefined && /^customers\/[^/]+\/layers\//.test(file.slice(rootDir(co, root).length + 1));
  const inResources = root !== undefined && file.startsWith(`${rootDir(co, root)}/resources/`);
  if (!inLayers && !inResources) return refuse(`${relTo(co, file)} is neither under a customer's layers/ nor under resources/`);

  const seen = new Set<string>();
  const occ = occurrences.filter((o) => {
    const k = `${o.file}\0${JSON.stringify(o.path)}`;
    return !seen.has(k) && (seen.add(k), true);
  });
  const docs = new Map<string, Doc>();
  const refs = new Map<string, ProductRef>();
  let value: JsonValue | undefined;
  for (const o of occ) {
    const p = productRefOf(co, o.file);
    const doc = docs.get(o.file) ?? (p && readDoc(co.fs, o.file));
    if (p === undefined || doc === undefined) return refuse(`${relTo(co, o.file)} is not a readable product file`);
    if (p.root !== root) return refuse(`${relTo(co, o.file)} is in another root than ${relTo(co, file)}`);
    docs.set(o.file, doc);
    refs.set(o.file, p);
    const v = valueAt(doc.value, o.path);
    if (o.path.length === 0 || !(isObj(v) || Array.isArray(v))) return refuse(`No block at ${showPath(o.path)} in ${relTo(co, o.file)}`);
    if (value === undefined) value = v;
    else if (canonical(v) !== canonical(value)) return refuse(`The block at ${showPath(o.path)} in ${relTo(co, o.file)} differs from the first one`);
  }
  for (const a of occ)
    for (const b of occ)
      if (a !== b && a.file === b.file && a.path.length < b.path.length && a.path.every((s, i) => b.path[i] === s))
        return refuse(`Occurrences overlap in ${relTo(co, a.file)}`);

  const text = blockText(docs.get(occ[0].file)!, occ[0].path, value!);
  const after = overlayFs(co.fs, new Map([[file, text]]));
  const edits = new Map<string, JsonEdit[]>();
  for (const o of occ) {
    const name = refName(after, co, [refs.get(o.file)!], file, "json");
    if (name === undefined) return refuse(`${relTo(co, o.file)} cannot reach ${relTo(co, file)} with a json: name`);
    const list = edits.get(o.file) ?? [];
    list.push({ op: "set", path: o.path, value: `json:${name}` });
    edits.set(o.file, list);
  }
  for (const [f, list] of edits) {
    const check = applyJsonEdits(docs.get(f)!.text, list);
    if (!check.ok) return refuse(`${relTo(co, f)}: ${check.reason}`);
  }
  const files = [...edits.keys()];
  return planned("extract-include", `Extract a block of ${files.length} product${files.length === 1 ? "" : "s"} into ${relTo(co, file)}`, {
    edits: files.map((f) => ({ file: f, json: edits.get(f)! })),
    creates: [{ file, text }],
    deletes: [],
    affected: files,
  });
}

// ---------------------------------------------------------------------------------------------
// Consolidate duplicate files

interface Reference {
  /** the file holding the string, and where */
  file: string;
  path: JsonPath;
  kind: "json" | "css";
  value: string;
  products: Map<string, ProductRef>;
}

/**
 * Every `json:` string and `css` name, in each product of the root and the files it includes
 * (as the product resolves them), that resolves to one of `targets`. A `css` name is a `css`
 * member, or a variant member whose key ends in `.css`.
 */
function referencesTo(co: Checkout, root: RootKind, targets: Set<string>): Reference[] {
  const out = new Map<string, Reference>();
  const docs = new Map<string, Doc | null>();
  const load = (f: string) => {
    if (!docs.has(f)) docs.set(f, readDoc(co.fs, f) ?? null);
    return docs.get(f) ?? undefined;
  };
  const record = (p: ProductRef, file: string, path: JsonPath, kind: "json" | "css", value: string) => {
    const k = `${file}\0${JSON.stringify(path)}`;
    let r = out.get(k);
    if (r === undefined) out.set(k, (r = { file, path, kind, value, products: new Map() }));
    r.products.set(p.file, p);
  };
  const base = rootDir(co, root);
  for (const p of listProducts(co, root)) {
    const layers = layersDir(co, root, p.customer) + "/";
    const walkFile = (file: string, chain: string[]) => {
      const doc = load(file);
      if (doc === undefined) return;
      const walk = (v: JsonValue, path: JsonPath) => {
        if (typeof v === "string") {
          if (!v.startsWith("json:")) return;
          const hit = resolveJsonInclude(co.fs, base, layers, v.slice(5)).file;
          if (hit === undefined) return;
          if (targets.has(hit)) record(p, file, path, "json", v);
          if (hit.endsWith(".json") && !chain.includes(hit)) walkFile(hit, [...chain, hit]);
        } else if (Array.isArray(v)) v.forEach((x, i) => walk(x, [...path, i]));
        else if (isObj(v)) {
          for (const [k, x] of Object.entries(v)) {
            const variantKey = file === p.file && path.length === 2 && path[0] === "variants";
            if (typeof x === "string" && x !== "" && (k === "css" || (variantKey && asciiLower(k).endsWith(".css")))) {
              const hit = resolveFilePath(co.fs, base, p.customer, "/layers/", x).file;
              if (hit !== undefined && targets.has(hit)) record(p, file, [...path, k], "css", x);
            } else walk(x, [...path, k]);
          }
        }
      };
      walk(doc.value, []);
    };
    walkFile(p.file, [p.file]);
  }
  return [...out.values()];
}

/**
 * Keep `group.keep` and delete the other copies (identical bytes, one root, JSON or CSS). Every
 * `json:` string and `css` name that resolves to a deleted copy, from any product that reaches
 * it, is repointed to the kept file with the shortest name that resolves to it from all of those
 * products once the copies are gone (unchanged when its current name already does).
 */
export function planConsolidate(co: Checkout, group: { files: string[]; keep: string }): PlanResult {
  const files = [...new Set(group.files.map(normPath))];
  const keep = normPath(group.keep);
  if (files.length < 2 || !files.includes(keep)) return refuse("The group must hold the kept file and at least one copy");
  const kind = files.every((f) => f.endsWith(".json")) ? "json" : files.every((f) => f.endsWith(".css")) ? "css" : undefined;
  if (kind === undefined) return refuse("Only JSON include files or CSS files can be consolidated, not a mix");
  const root = rootOf(co, keep);
  if (root === undefined || files.some((f) => rootOf(co, f) !== root)) return refuse("The files must be in one root");
  const bytes = (f: string) => {
    const b = co.fs.readBytes?.(f);
    if (b !== undefined) return Array.from(b).join(",");
    return co.fs.readText(f);
  };
  const want = bytes(keep);
  if (want === undefined) return refuse(`${relTo(co, keep)} cannot be read`);
  for (const f of files) if (bytes(f) !== want) return refuse(`${relTo(co, f)} is not identical to ${relTo(co, keep)}`);
  for (const f of files) if (productRefOf(co, f) !== undefined) return refuse(`${relTo(co, f)} is a product file`);

  const dropped = files.filter((f) => f !== keep);
  const gone = new Set(dropped);
  const after = overlayFs(co.fs, new Map(dropped.map((f) => [f, null])));
  const edits = new Map<string, JsonEdit[]>();
  const affected = new Map<string, ProductRef>();
  for (const r of referencesTo(co, root, gone)) {
    for (const [f, p] of r.products) affected.set(f, p);
    if (gone.has(r.file)) continue; // deleted with the copies; the kept file has the same text
    const products = [...r.products.values()];
    const current = r.kind === "json" ? r.value.slice(5) : r.value;
    const ok = r.kind === "json" ? jsonResolves : cssResolves;
    if (products.every((p) => ok(after, co, p, current, keep))) continue;
    const name = refName(after, co, products, keep, r.kind);
    if (name === undefined) return refuse(`${relTo(co, r.file)} at ${showPath(r.path)}: no name reaches ${relTo(co, keep)} from every product using it`);
    const list = edits.get(r.file) ?? [];
    list.push({ op: "set", path: r.path, value: r.kind === "json" ? `json:${name}` : name });
    edits.set(r.file, list);
  }
  const editList: FileEdits = [...edits.keys()].sort(compareBytes).map((file) => ({ file, json: edits.get(file)! }));
  for (const e of editList) {
    const text = co.fs.readText(e.file);
    const check = text === undefined ? { ok: false as const, reason: "cannot be read" } : applyJsonEdits(text, e.json!);
    if (!check.ok) return refuse(`${relTo(co, e.file)}: ${check.reason}`);
  }
  const order = new Map(listProducts(co, root).map((p, i) => [p.file, i]));
  return planned("consolidate", `Keep ${relTo(co, keep)}, delete ${dropped.length} cop${dropped.length === 1 ? "y" : "ies"}`, {
    edits: editList,
    creates: [],
    deletes: dropped,
    affected: [...affected.keys()].sort((a, b) => order.get(a)! - order.get(b)!),
  });
}

// ---------------------------------------------------------------------------------------------
// Merge into variants

function shape(v: JsonValue): string {
  if (Array.isArray(v)) return "[" + v.map(shape).join(",") + "]";
  if (isObj(v)) return "{" + Object.keys(v).sort(compareBytes).map((k) => JSON.stringify(k) + ":" + shape(v[k])).join(",") + "}";
  return "s";
}

function leafPaths(v: JsonValue, path: JsonPath, out: JsonPath[]): JsonPath[] {
  if (Array.isArray(v)) v.forEach((x, i) => leafPaths(x, [...path, i], out));
  else if (isObj(v)) for (const [k, x] of Object.entries(v)) leafPaths(x, [...path, k], out);
  else out.push(path);
  return out;
}

/** Every `qid` and `id` string below v, ASCII lower-cased, with how often it occurs. */
function names(v: JsonValue | undefined, out: Map<string, number>, keys = ["qid", "id"]): Map<string, number> {
  if (Array.isArray(v)) for (const x of v) names(x, out, keys);
  else if (isObj(v))
    for (const [k, x] of Object.entries(v)) {
      if (keys.includes(k) && typeof x === "string") out.set(asciiLower(x), (out.get(asciiLower(x)) ?? 0) + 1);
      else names(x, out, keys);
    }
  return out;
}

/** A string starting with json: or ref: anywhere in v. */
function holdsReference(v: JsonValue): boolean {
  if (typeof v === "string") return v.startsWith("json:") || v.startsWith("ref:");
  if (Array.isArray(v)) return v.some(holdsReference);
  if (isObj(v)) return Object.values(v).some(holdsReference);
  return false;
}

const isReference = (v: JsonValue | undefined) => typeof v === "string" && (v.startsWith("json:") || v.startsWith("ref:"));

/** store_value walks lower-cased object members split at dots: each segment must survive that. */
const addressable = (segs: JsonPath) => segs.length > 0 && segs.every((s) => typeof s === "string" && s !== "" && !s.includes(".") && asciiLower(s) === s);

function commonPrefix(xs: string[]): string {
  let p = xs[0] ?? "";
  for (const x of xs) while (!x.startsWith(p)) p = p.slice(0, -1);
  return p;
}

/**
 * Merge wms products of one customer with the same structure into one new product file with
 * `variants` (spec §8.3). The new file is the first product as written plus a `variants` array:
 * per original, `name` = its layer name, its `title` and `abstract`, and one `<qid>.<path>` (or
 * top-level `<path>`) member per differing setting. Each difference is addressed from the
 * nearest ancestor object that has a qid (equal in every product and unique in the product);
 * failing that, from the top level when the path holds no array; failing that, a qid is added to
 * the nearest enclosing array element object (a layer or view; this changes the output, which
 * the proof reports). When the remaining path passes through an array, the whole first
 * array-valued member below that object is overridden (R6). Refused for a difference with no
 * enclosing layer object (e.g. inside a top-level array). The originals are deleted.
 */
export function planMergeIntoVariants(co: Checkout, group: { products: string[] }): PlanResult {
  const files = [...new Set(group.products.map(normPath))];
  if (files.length < 2) return refuse("At least two products are needed");
  const refs: ProductRef[] = [];
  const docs: Doc[] = [];
  for (const f of files) {
    const p = productRefOf(co, f);
    const doc = p && readDoc(co.fs, f);
    if (p === undefined || doc === undefined) return refuse(`${relTo(co, f)} is not a readable product file`);
    if (p.root !== "wms") return refuse("Only wms products have variants");
    if (!isObj(doc.value)) return refuse(`${relTo(co, f)} is not a JSON object`);
    if (Object.hasOwn(doc.value, "variants")) return refuse(`${relTo(co, f)} already has variants`);
    refs.push(p);
    docs.push(doc);
  }
  if (refs.some((p) => p.customer !== refs[0].customer)) return refuse("The products must belong to one customer");
  if (docs.some((d) => shape(d.value) !== shape(docs[0].value))) return refuse("The products differ in structure");
  const baseValue = docs[0].value as Obj;
  for (const [i, d] of docs.entries())
    if (!Object.hasOwn(d.value as Obj, "title")) return refuse(`${relTo(co, files[i])} has no title, and every variant must have one`);

  // Qids as the server sees them: in the file, and in the resolved product (includes).
  const before = refs.map((p) => expandWmsLayers(co, p));
  for (const [i, w] of before.entries()) {
    if (w.layers.length !== 1 || w.layers[0].issues.some((x) => x.severity === "error") || w.issues.some((x) => x.severity === "error"))
      return refuse(`${relTo(co, files[i])} does not resolve without errors`);
  }
  const resolvedQids = names(toJson(before[0].layers[0].root!), new Map(), ["qid"]);
  const rawQids = names(baseValue, new Map(), ["qid"]);
  const taken = new Map<string, number>();
  for (const w of before) names(toJson(w.layers[0].root!), taken);
  for (const d of docs) names(d.value, taken);

  const values = (path: JsonPath) => docs.map((d) => valueAt(d.value, path));
  const differing = leafPaths(baseValue, [], []).filter((path) => new Set(values(path).map((v) => JSON.stringify(v))).size > 1);
  const differs = (path: JsonPath) => differing.some((d) => d.length === path.length && d.every((s, i) => s === path[i]));

  const added = new Map<string, string>(); // path of the object (JSON) -> new qid
  const keys = new Map<string, JsonPath>(); // variant key -> value path
  const qidOf = (a: JsonPath): string | undefined => {
    const o = valueAt(baseValue, a);
    const q = isObj(o) ? o.qid : undefined;
    if (typeof q !== "string" || q === "" || q.includes(".") || differs([...a, "qid"])) return undefined;
    const l = asciiLower(q);
    return rawQids.get(l) === 1 && (resolvedQids.get(l) ?? 0) <= 1 ? l : undefined;
  };
  /** The overridden member below the object at a: up to the first array-valued member. */
  const memberBelow = (a: JsonPath, path: JsonPath): JsonPath => {
    const rest = path.slice(a.length);
    const i = rest.findIndex((s) => typeof s === "number");
    return i < 0 ? rest : rest.slice(0, i);
  };
  /**
   * Every product's value can be stored in the phase the server applies it in: a json:/ref:
   * string before the includes (the addressing qid is in the file itself), any other value after
   * them, so it must not hold references (they would stay unresolved).
   */
  const storable = (vp: JsonPath) => values(vp).every((v) => v !== undefined && (isReference(v) || !holdsReference(v)));

  for (const path of differing) {
    if (path[0] === "title" || path[0] === "abstract") continue;
    if (path[path.length - 1] === "qid") return refuse(`The products differ in the qid at ${showPath(path)}`);
    if (path[0] === "name") return refuse("The products differ in their top-level `name`, which a variant cannot override");
    let key: string | undefined;
    let vp: JsonPath | undefined;
    // 1. the nearest ancestor with a qid
    for (let n = path.length - 1; n >= 1 && key === undefined; n--) {
      const a = path.slice(0, n);
      const q = qidOf(a);
      if (q === undefined) continue;
      const m = memberBelow(a, path);
      if (addressable(m) && storable([...a, ...m])) {
        key = [q, ...m].join(".");
        vp = [...a, ...m];
      }
    }
    // 2. the top level, when the path holds no array (or only below a nested object member)
    if (key === undefined) {
      const m = memberBelow([], path);
      if ((m.length === path.length || m.length >= 2) && addressable(m) && !rawQids.has(m[0] as string) && !resolvedQids.has(m[0] as string) && storable(m)) {
        key = m.join(".");
        vp = m;
      }
    }
    // 3. a new qid on the nearest enclosing array element object
    if (key === undefined) {
      let n = path.length - 1;
      while (n >= 1 && !(typeof path[n - 1] === "number" && isObj(valueAt(baseValue, path.slice(0, n))))) n--;
      if (n < 1) {
        return refuse(`The products differ at ${showPath(path)}, inside a top-level array: a variant can only override a whole top-level array, not a layer setting in it`);
      }
      const a = path.slice(0, n);
      const m = memberBelow(a, path);
      if (!addressable(m)) return refuse(`The setting ${showPath(path)} cannot be addressed by a variant key (upper case or a dot in a name)`);
      if (!storable([...a, ...m])) return refuse(`The differing array ${showPath([...a, ...m])} holds json:/ref: references, which a variant value cannot carry`);
      const ak = JSON.stringify(a);
      let q = added.get(ak);
      if (q === undefined) {
        q = asciiLower(suggestQid(valueAt(baseValue, a)!, new Set(taken.keys())));
        for (let i = 2; taken.has(q); i++) q = `${q}_${i}`;
        taken.set(q, 1);
        added.set(ak, q);
      }
      key = [q, ...m].join(".");
      vp = [...a, ...m];
    }
    keys.set(key, vp!);
  }
  // A member overridden whole covers the keys below it.
  const prefixOf = (a: JsonPath, b: JsonPath) => a.length < b.length && a.every((s, i) => b[i] === s);
  for (const [k, vp] of [...keys]) if ([...keys.values()].some((o) => prefixOf(o, vp))) keys.delete(k);
  if ([...keys.keys()].some((k) => k === "name" || k === "title")) return refuse("A difference maps to the variant's own `name` or `title`");

  const hasAbstract = Object.hasOwn(baseValue, "abstract");
  const sortedKeys = [...keys.keys()].sort(compareBytes);
  const variants: JsonValue[] = docs.map((d, i) => {
    const v = d.value as Obj;
    const out: Obj = { name: refs[i].layerName!, title: v.title };
    if (hasAbstract) out.abstract = v.abstract;
    for (const k of sortedKeys) out[k] = valueAt(v, keys.get(k)!)!;
    return out;
  });

  const dir = commonPrefix(files.map((f) => f.slice(0, f.lastIndexOf("/") + 1)));
  const dirClean = dir.slice(0, dir.lastIndexOf("/"));
  const stems = files.map((f) => f.slice(f.lastIndexOf("/") + 1, -".json".length));
  let stem = commonPrefix(stems).replace(/[-_. ]+$/, "");
  if (stem === "" || stem.startsWith(".")) stem = dirClean.slice(dirClean.lastIndexOf("/") + 1) || "merged";
  let newFile = `${dirClean}/${stem}-variants.json`;
  for (let i = 2; co.fs.isFile(newFile) || co.fs.isDir(newFile); i++) newFile = `${dirClean}/${stem}-variants-${i}.json`;

  const edits: JsonEdit[] = [...added].map(([ak, q]) => ({ op: "set", path: [...(JSON.parse(ak) as JsonPath), "qid"], value: q }));
  edits.push({ op: "set", path: ["variants"], value: variants });
  const made = applyJsonEdits(docs[0].text, edits);
  if (!made.ok) return refuse(`${relTo(co, files[0])}: ${made.reason}`);
  return planned("merge-variants", `Merge ${files.length} products into variants of ${relTo(co, newFile)}`, {
    edits: [],
    creates: [{ file: newFile, text: made.text }],
    deletes: files,
    affected: [...files, newFile],
  });
}
