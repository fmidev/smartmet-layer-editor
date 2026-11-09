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
import { asciiLower, collectQids } from "../resolve/substitute.js";
import { bytesEqual, canonical, isObj, showPath, valueAt, type Obj } from "./common.js";
import { chooseVariantKey, qidCounts, type KeyContext } from "./variant-keys.js";
import { loadJsonFile } from "../resolve/preprocess.js";
import type { RNode } from "../resolve/rnode.js";
import { layersDir, listCustomers, listProducts, looksValidFilename, rootDir, type Checkout, type ProductRef, type RootKind } from "../tree/tree.js";
import type { JsonPath, JsonValue } from "../types.js";
import { compareBytes } from "../util/compare.js";
import { normPath } from "../util/path.js";
import { expandWmsLayers } from "../variants/variants.js";
import type { BlockOccurrence } from "./duplicates.js";
import { overlayFs, productRefOf, type ProbeIndex, type RefactorKind, type RefactorPlan } from "./proof.js";

export type { RefactorKind, RefactorPlan } from "./proof.js";
export type PlanResult = { ok: true; plan: RefactorPlan } | { ok: false; reason: string };

const refuse = (reason: string): PlanResult => ({ ok: false, reason });
const planned = (kind: RefactorKind, title: string, p: Omit<RefactorPlan, "kind" | "title">): PlanResult => ({ ok: true, plan: { kind, title, ...p } });
const relTo = (co: Checkout, f: string) => (f.startsWith(co.path + "/") ? f.slice(co.path.length + 1) : f);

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

const resolves = (kind: "json" | "css") => (kind === "json" ? jsonResolves : cssResolves);

/** The directories a name of each kind is looked up in, for the product. */
function lookupDirs(co: Checkout, p: ProductRef, kind: "json" | "css"): string[] {
  const base = rootDir(co, p.root);
  const layers = layersDir(co, p.root, p.customer);
  return kind === "json" ? [layers, base, `${base}/resources/layers`, `${base}/resources`] : [layers, base, `${base}/resources/layers/layers`, `${base}/resources/layers`, `${base}/resources`];
}

/** `target` is in the product's own customer's layers/ or under its root's resources/. */
const ownOrShared = (co: Checkout, p: ProductRef, target: string) =>
  normPath(target).startsWith(layersDir(co, p.root, p.customer) + "/") || normPath(target).startsWith(`${rootDir(co, p.root)}/resources/`);

/**
 * The shortest name for `offer` that resolves, on `fs`, to each product's own wanted target
 * (`offer` for some, an unchanged other file for others of a shared include), verified for every
 * product. As in the duplication analysis, only a file in the product's own customer's layers/ or
 * under its root's resources/ is offered, never another customer's file.
 */
function refNameFor(fs: Fs, co: Checkout, wants: { p: ProductRef; target: string }[], offer: string, kind: "json" | "css"): string | undefined {
  const names = new Set<string>();
  for (const w of wants) {
    if (w.target !== offer) continue;
    if (!ownOrShared(co, w.p, offer)) return undefined;
    for (const n of candidateNames(normPath(offer), lookupDirs(co, w.p, kind))) names.add(n);
  }
  const ok = resolves(kind);
  return [...names].sort((a, b) => a.length - b.length || compareBytes(a, b)).find((n) => wants.every((w) => ok(fs, co, w.p, n, w.target)));
}

/** The shortest name that resolves to `target` from every product (on `fs`), verified. */
const refName = (fs: Fs, co: Checkout, products: ProductRef[], target: string, kind: "json" | "css") =>
  refNameFor(fs, co, products.map((p) => ({ p, target })), target, kind);

/**
 * A name by which some product of the root resolved another file before and resolves `file`
 * once it is created (the new file shadows a lower-priority candidate); undefined when none.
 */
function shadows(co: Checkout, after: Fs, root: RootKind, file: string): string | undefined {
  for (const customer of listCustomers(co, root)) {
    const p: ProductRef = { root, customer, file: "", name: "" };
    for (const n of candidateNames(file, lookupDirs(co, p, "json"))) {
      const layers = layersDir(co, root, customer) + "/";
      const was = resolveJsonInclude(co.fs, rootDir(co, root), layers, n).file;
      if (was !== undefined && was !== file && resolveJsonInclude(after, rootDir(co, root), layers, n).file === file) return was;
    }
  }
  return undefined;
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
  const hidden = shadows(co, after, root!, file);
  if (hidden !== undefined) return refuse(`${relTo(co, file)} would shadow ${relTo(co, hidden)}, which products reach by the same name; choose another name`);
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
  /** every product reaching this string, with the file it resolves to from that product */
  products: Map<string, { p: ProductRef; target: string }>;
}

/**
 * Every `json:` string and `css` name that resolves to a file, in each product of the root and the
 * files it includes (as that product resolves them), with what it resolves to per product. A
 * `css` name is a `css` member, or a variant member of the product whose key ends in `.css`.
 */
function references(co: Checkout, root: RootKind, only?: Set<string>): Reference[] {
  const out = new Map<string, Reference>();
  const docs = new Map<string, Doc | null>();
  const load = (f: string) => {
    if (!docs.has(f)) docs.set(f, readDoc(co.fs, f) ?? null);
    return docs.get(f) ?? undefined;
  };
  const record = (p: ProductRef, file: string, path: JsonPath, kind: "json" | "css", value: string, target: string) => {
    const k = `${file}\0${JSON.stringify(path)}`;
    let r = out.get(k);
    if (r === undefined) out.set(k, (r = { file, path, kind, value, products: new Map() }));
    r.products.set(p.file, { p, target });
  };
  const base = rootDir(co, root);
  for (const p of listProducts(co, root)) {
    if (only !== undefined && !only.has(p.file)) continue;
    const layers = layersDir(co, root, p.customer) + "/";
    const walkFile = (file: string, chain: string[]) => {
      const doc = load(file);
      if (doc === undefined) return;
      const walk = (v: JsonValue, path: JsonPath) => {
        if (typeof v === "string") {
          if (!v.startsWith("json:")) return;
          const hit = resolveJsonInclude(co.fs, base, layers, v.slice(5)).file;
          if (hit === undefined) return;
          record(p, file, path, "json", v, hit);
          if (hit.endsWith(".json") && !chain.includes(hit)) walkFile(hit, [...chain, hit]);
        } else if (Array.isArray(v)) v.forEach((x, i) => walk(x, [...path, i]));
        else if (isObj(v)) {
          for (const [k, x] of Object.entries(v)) {
            const variantKey = file === p.file && path.length === 2 && path[0] === "variants";
            if (typeof x === "string" && x !== "" && (k === "css" || (variantKey && asciiLower(k).endsWith(".css")))) {
              const hit = resolveFilePath(co.fs, base, p.customer, "/layers/", x).file;
              if (hit !== undefined) record(p, file, [...path, k], "css", x, hit);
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
 * The references reaching a copy from some product, each with every product reaching it. With a
 * probe index only the products that probe a copy, or a file holding such a reference, are
 * walked (repeated until no new file turns up); otherwise every product of the root.
 */
function referencesToCopies(co: Checkout, root: RootKind, gone: Set<string>, probes?: ProbeIndex): Reference[] {
  const hits = (refs: Reference[]) => refs.filter((r) => [...r.products.values()].some((u) => gone.has(u.target)));
  if (probes === undefined) return hits(references(co, root));
  let only = new Set(probes.productsProbing(gone));
  for (;;) {
    const found = hits(references(co, root, only));
    const more = new Set([...only, ...probes.productsProbing(new Set(found.map((r) => r.file)))]);
    if (more.size === only.size) return found;
    only = more;
  }
}

/**
 * Keep `group.keep` and delete the other copies (identical bytes, one root, JSON or CSS). Every
 * `json:` string and `css` name that resolves to a deleted copy from some product is repointed so
 * that, once the copies are gone, it resolves to the kept file from each product that reached a
 * copy and to the same file as before from every other product reaching that string (a shared
 * include is used by several customers); the shortest such name, unchanged when the current one
 * already does. Refused when there is none. `probes` (probeIndex) only makes it faster.
 */
export function planConsolidate(co: Checkout, group: { files: string[]; keep: string }, opts: { probes?: ProbeIndex } = {}): PlanResult {
  const files = [...new Set(group.files.map(normPath))];
  const keep = normPath(group.keep);
  if (files.length < 2 || !files.includes(keep)) return refuse("The group must hold the kept file and at least one copy");
  const kind = files.every((f) => f.endsWith(".json")) ? "json" : files.every((f) => f.endsWith(".css")) ? "css" : undefined;
  if (kind === undefined) return refuse("Only JSON include files or CSS files can be consolidated, not a mix");
  const root = rootOf(co, keep);
  if (root === undefined || files.some((f) => rootOf(co, f) !== root)) return refuse("The files must be in one root");
  const bytes = (f: string) => co.fs.readBytes?.(f) ?? (co.fs.readText(f) === undefined ? undefined : new TextEncoder().encode(co.fs.readText(f)));
  const want = bytes(keep);
  if (want === undefined) return refuse(`${relTo(co, keep)} cannot be read`);
  for (const f of files) {
    const b = bytes(f);
    if (b === undefined || !bytesEqual(b, want)) return refuse(`${relTo(co, f)} is not identical to ${relTo(co, keep)}`);
  }
  for (const f of files) if (productRefOf(co, f) !== undefined) return refuse(`${relTo(co, f)} is a product file`);

  const dropped = files.filter((f) => f !== keep);
  const gone = new Set(dropped);
  const after = overlayFs(co.fs, new Map(dropped.map((f) => [f, null])));
  const edits = new Map<string, JsonEdit[]>();
  const affected = new Map<string, ProductRef>();
  for (const r of referencesToCopies(co, root, gone, opts.probes)) {
    const users = [...r.products.values()];
    for (const u of users) affected.set(u.p.file, u.p);
    if (gone.has(r.file)) continue; // deleted with the copies; the kept file has the same text
    const wants = users.map((u) => ({ p: u.p, target: gone.has(u.target) ? keep : u.target }));
    const current = r.kind === "json" ? r.value.slice(5) : r.value;
    const ok = resolves(r.kind);
    if (wants.every((w) => ok(after, co, w.p, current, w.target))) continue;
    const name = refNameFor(after, co, wants, keep, r.kind);
    if (name === undefined) {
      return refuse(`${relTo(co, r.file)} at ${showPath(r.path)}: no name reaches ${relTo(co, keep)} from every product that reached a copy and keeps its target for the others`);
    }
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

function commonPrefix(xs: string[]): string {
  let p = xs[0] ?? "";
  for (const x of xs) while (!x.startsWith(p)) p = p.slice(0, -1);
  return p;
}

/**
 * Merge wms products of one customer with the same structure into one new product file with
 * `variants` (spec §8.3). The new file is the first product as written plus a `variants` array:
 * per original, `name` = its layer name, its `title` and `abstract`, and one member per
 * differing setting as chooseVariantKey (variant-keys.ts) maps it; a qid it needs is added to the
 * object (this changes the output, which the proof reports). Refused when chooseVariantKey blocks
 * a difference. The originals are deleted.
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
  const taken = new Map<string, number>();
  for (const w of before) qidCounts(toJson(w.layers[0].root!), taken, ["qid", "id"]);
  for (const d of docs) qidCounts(d.value, taken, ["qid", "id"]);

  const values = (path: JsonPath) => docs.map((d) => valueAt(d.value, path));
  const differing = leafPaths(baseValue, [], []).filter((path) => new Set(values(path).map((v) => JSON.stringify(v))).size > 1);
  const differ = new Set(differing.map((d) => JSON.stringify(d)));
  // collect_qids registers the last object with a qid (pre-order, members in sorted order): the
  // object at `a` is addressable by its qid when it is the one registered, both in the file as
  // written (references phase) and after the includes (expand phase).
  const rawTree = loadJsonFile(co.fs, files[0], []);
  if (rawTree === undefined) return refuse(`${relTo(co, files[0])} is not a readable product file`);
  if (rawTree.kind === "object") rawTree.entries.delete("variants");
  const registered = [collectQids(rawTree, [], true), collectQids(before[0].layers[0].root!, [], true)];
  const at = (n: RNode | undefined, a: JsonPath) =>
    n !== undefined && n.origin.file === files[0] && n.origin.via === undefined && JSON.stringify(n.origin.path) === JSON.stringify(a);
  const ctx: KeyContext = {
    base: baseValue,
    values,
    differs: (path: JsonPath) => differ.has(JSON.stringify(path)),
    rawQids: qidCounts(baseValue),
    allQids: new Set([...registered[0].keys(), ...registered[1].keys()]),
    qidAt: (a) => {
      const q = asciiLower(String((valueAt(baseValue, a) as Obj).qid));
      return registered.every((m) => at(m.get(q), a)) ? q : undefined;
    },
  };

  const added = new Map<string, string>(); // path of the object (JSON) -> new qid
  const keys = new Map<string, JsonPath>(); // variant key -> value path
  for (const path of differing) {
    const c = chooseVariantKey(ctx, path);
    if (c.kind === "lead") continue;
    if (c.kind === "blocked") return refuse(`Cannot merge: ${c.reason}`);
    if (c.kind === "key") {
      keys.set(c.key, c.valuePath);
      continue;
    }
    const ak = JSON.stringify(c.at);
    let q = added.get(ak);
    if (q === undefined) {
      q = asciiLower(suggestQid(valueAt(baseValue, c.at)!, new Set(taken.keys())));
      for (let i = 2; taken.has(q); i++) q = `${q}_${i}`;
      taken.set(q, 1);
      added.set(ak, q);
    }
    keys.set([q, ...c.member].join("."), [...c.at, ...c.member]);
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
