// Duplication analysis (spec §8.1–8.2): identical include and CSS files, blocks repeated verbatim
// in product files, wms products that differ in a few values only (variant candidates), and the
// per-product suggestions derived from them. Nothing here changes a file; the refactorings are
// planned and proven elsewhere (refactor/actions.ts, refactor/proof.ts).
import type { Node } from "jsonc-parser";
import type { JsonPath, JsonValue } from "../types.js";
import { compactLineCounts, formatCompact } from "../format/compact.js";
import { parseJsonDoc } from "../jsondoc/parse.js";
import { resolveJsonInclude } from "../resolve/lookup.js";
import { layersDir, listLayerFiles, listProducts, listResourceFiles, rootDir, symlinksUnder, type Checkout, type ProductRef, type RootKind } from "../tree/tree.js";
import type { UsageIndex } from "../usage/usage.js";
import { compareBytes } from "../util/compare.js";
import { normPath } from "../util/path.js";
import { sha256Hex } from "../util/sha256.js";
import { canonical, isObj, valueAt } from "./common.js";
import { chooseVariantKey, qidCounts } from "./variant-keys.js";

/** A product file as written: its text, parsed value (duplicate keys: the last wins) and tree. */
export interface ProductSource {
  product: ProductRef;
  text: string;
  value: JsonValue;
  tree: Node;
}

/** An include JSON file (under customers/<c>/layers/ or <root>/resources/) as written. */
export interface IncludeSource {
  file: string;
  root: RootKind;
  text: string;
  tree: Node;
}

export interface DuplicateFileGroup {
  /** absolute paths, byte order; all in one root, never product files */
  files: string[];
  /** size of each copy */
  bytes: number;
  /** the copy to keep when consolidating */
  keep: string;
  reason: string;
  savingLines: number;
  savingBytes: number;
}

export interface BlockOccurrence {
  file: string;
  path: JsonPath;
}

export interface RepeatedBlock {
  /** sha256 hex of the block's canonical JSON (sorted keys) */
  hash: string;
  /** the first occurrence, as written, in the compact format */
  text: string;
  /** compact-format lines of the first occurrence */
  lines: number;
  /** files then document order */
  occurrences: BlockOccurrence[];
  /** an include file of the same root whose value equals the block */
  existingInclude?: string;
  savingLines: number;
  savingBytes: number;
}

export interface VariantGroup {
  /** product files; the first is the group's base */
  products: string[];
  /** leaf paths whose values are not the same in every product, in the base's document order */
  differing: { path: JsonPath; values: Record<string, JsonValue> }[];
  /** qids a merge would add (each changes the output, so the merge cannot be proven equivalent) */
  addsQids: number;
  /** why the group cannot be merged into variants (chooseVariantKey); empty when it can */
  blockers: string[];
  savingLines: number;
  savingBytes: number;
}

export type Suggestion =
  | {
      kind: "use-include";
      message: string;
      /** name: the `json:` name to use from this product (verified with resolveJsonInclude) */
      target: { path: JsonPath; include: string; name: string };
      savingLines: number;
    }
  | {
      kind: "variant-of";
      message: string;
      /** product: the one to add this product to; group: every product of the variant group */
      target: { product: string; group: string[]; differing: JsonPath[] };
      savingLines: number;
    };

export interface DuplicationReport {
  checkout: string;
  /** each list sorted by savingLines (descending) */
  files: DuplicateFileGroup[];
  blocks: RepeatedBlock[];
  variants: VariantGroup[];
  /** per product file: its outermost blocks equal to an include file reachable from it */
  includeMatches: Map<string, IncludeMatch[]>;
  /** per product file: index into `variants` */
  variantOf: Map<string, number>;
  /** products using each matched include file (usedBy) */
  includeUsers: Map<string, number>;
  /** symbolic links below the roots (tree.ts symlinksUnder): refactorings are not offered while there are any */
  symlinks: string[];
}

export interface IncludeMatch {
  path: JsonPath;
  include: string;
  /** the shortest `json:` name that resolveJsonInclude resolves to `include` from the product */
  name: string;
  lines: number;
}

export interface RankedSaving {
  kind: "files" | "block" | "variants";
  /** index into the report's list of that kind */
  index: number;
  savingLines: number;
  savingBytes: number;
}

// ---------------------------------------------------------------------------------------------
// Reading

/** Product files that parse (unreadable or syntactically broken ones are skipped). */
export function readProducts(co: Checkout, refs?: ProductRef[]): ProductSource[] {
  const out: ProductSource[] = [];
  for (const p of refs ?? co.roots.flatMap((r) => listProducts(co, r))) {
    const s = readProduct(co, p);
    if (s !== undefined) out.push(s);
  }
  return out;
}

function readProduct(co: Checkout, p: ProductRef): ProductSource | undefined {
  const parsed = readJson(co, p.file);
  return parsed && { product: p, ...parsed };
}

function readJson(co: Checkout, file: string): { text: string; value: JsonValue; tree: Node } | undefined {
  const text = co.fs.readText(file);
  if (text === undefined) return undefined;
  const doc = parseJsonDoc(text, file);
  if (doc.tree === undefined || doc.value === undefined || doc.issues.some((i) => i.code === "json-syntax")) return undefined;
  return { text, value: doc.value, tree: doc.tree };
}

/** Every include JSON file of every root that parses. */
export function readIncludeFiles(co: Checkout): IncludeSource[] {
  const out: IncludeSource[] = [];
  for (const file of includeFileNames(co)) {
    const s = readInclude(co, file.file, file.root);
    if (s !== undefined) out.push(s);
  }
  return out;
}

function includeFileNames(co: Checkout): { file: string; root: RootKind }[] {
  const out: { file: string; root: RootKind }[] = [];
  for (const root of co.roots) {
    const customers = co.fs.list(`${rootDir(co, root)}/customers`).filter((e) => e.isDir).map((e) => e.name);
    const files = [...customers.flatMap((c) => listLayerFiles(co, root, c)), ...listResourceFiles(co, root)];
    for (const file of files) if (file.endsWith(".json")) out.push({ file, root });
  }
  return out;
}

function readInclude(co: Checkout, file: string, root: RootKind): IncludeSource | undefined {
  const parsed = readJson(co, file);
  return parsed && { file, root, text: parsed.text, tree: parsed.tree };
}

// ---------------------------------------------------------------------------------------------
// Paths within the checkout

interface Place {
  root?: RootKind;
  /** customer directory, "" under resources/ */
  customer?: string;
  inProducts: boolean;
  inResources: boolean;
}

function placeOf(co: Checkout, file: string): Place {
  const rel = file.startsWith(co.path + "/") ? file.slice(co.path.length + 1) : file;
  const parts = rel.split("/");
  const root = co.roots.find((r) => r === parts[0]);
  if (root === undefined) return { inProducts: false, inResources: false };
  if (parts[1] === "customers" && parts.length > 3) {
    return { root, customer: parts[2], inProducts: parts[3] === "products", inResources: false };
  }
  return { root, customer: "", inProducts: false, inResources: parts[1] === "resources" };
}

const relTo = (co: { path: string }, f: string) => (f.startsWith(co.path + "/") ? f.slice(co.path.length + 1) : f);

/**
 * The shortest `json:` name by which a product reaches an include file in its own customer's
 * layers/ or its root's resources/, verified with resolveJsonInclude (a file of the same name
 * earlier in the server's search order shadows it); undefined when there is none. Another
 * customer's files are never offered.
 */
function includeName(co: Checkout, product: ProductRef, include: string): string | undefined {
  const base = rootDir(co, product.root);
  const layers = layersDir(co, product.root, product.customer);
  const names: string[] = [];
  const below = (dir: string) => (include.startsWith(dir + "/") ? include.slice(dir.length + 1) : undefined);
  const inLayers = below(layers);
  if (inLayers !== undefined) names.push(inLayers);
  for (const dir of [`${base}/resources/layers`, `${base}/resources`]) {
    const r = below(dir);
    if (r !== undefined) names.push(r);
  }
  const fromRoot = below(base);
  if (fromRoot !== undefined && (inLayers !== undefined || fromRoot.startsWith("resources/"))) names.push("/" + fromRoot);
  names.sort((a, b) => a.length - b.length || compareBytes(a, b));
  const target = normPath(include);
  // The server passes the layers path with a trailing slash (see resolveProduct).
  return names.find((n) => resolveJsonInclude(co.fs, base, layers + "/", n).file === target);
}

// ---------------------------------------------------------------------------------------------
// Duplicate files

/**
 * Include JSON and CSS files with identical bytes (UsageIndex.duplicates, i.e. the index's hashes),
 * one group per root (a file can only be referenced from its own root); product files are left
 * out. `keep` is under resources/ when the group spans customers, otherwise the most referenced
 * copy, then the shortest path.
 */
export function findDuplicateFiles(co: Checkout, usage: UsageIndex): DuplicateFileGroup[] {
  const out: DuplicateFileGroup[] = [];
  for (const dup of usage.duplicates()) {
    const byRoot = new Map<RootKind, string[]>();
    for (const f of dup) {
      const pl = placeOf(co, f);
      if (pl.root === undefined || pl.inProducts) continue;
      const g = byRoot.get(pl.root);
      if (g === undefined) byRoot.set(pl.root, [f]);
      else g.push(f);
    }
    for (const files of byRoot.values()) {
      if (files.length < 2) continue;
      files.sort(compareBytes);
      const text = co.fs.readText(files[0]);
      const bytes = fileSize(co, files[0], text);
      const lines = text === undefined ? 0 : files[0].endsWith(".json") ? compactLines(text) : lineCount(text);
      const { keep, reason } = chooseKeep(co, usage, files);
      out.push({ files, bytes, keep, reason, savingLines: lines * (files.length - 1), savingBytes: bytes * (files.length - 1) });
    }
  }
  return out.sort(bySaving((g) => g.files[0]));
}

function chooseKeep(co: Checkout, usage: UsageIndex, files: string[]): { keep: string; reason: string } {
  const users = new Map(files.map((f) => [f, usage.usedBy(f).length]));
  const best = (cands: string[]) =>
    [...cands].sort((a, b) => users.get(b)! - users.get(a)! || a.length - b.length || compareBytes(a, b))[0];
  const customers = [...new Set(files.map((f) => placeOf(co, f).customer ?? ""))].filter((c) => c !== "").sort(compareBytes);
  const resources = files.filter((f) => placeOf(co, f).inResources);
  const spans = customers.length >= 2 || (customers.length === 1 && resources.length > 0);
  if (spans && resources.length > 0) {
    const keep = best(resources);
    return { keep, reason: `under resources/, shared by customers ${customers.join(", ")}` };
  }
  const keep = best(files);
  const n = users.get(keep)!;
  const prefix = spans ? `spans customers ${customers.join(", ")} but has no copy under resources/; ` : "";
  if (files.every((f) => users.get(f) === n)) return { keep, reason: `${prefix}shortest path (each copy referenced by ${plural(n, "product")})` };
  return { keep, reason: `${prefix}most referenced (${plural(n, "product")})` };
}

function fileSize(co: Checkout, file: string, text: string | undefined): number {
  const b = co.fs.readBytes?.(file);
  if (b !== undefined) return b.length;
  return text === undefined ? 0 : new TextEncoder().encode(text).length;
}

// ---------------------------------------------------------------------------------------------
// Structural identity: equal parsed values get equal ids (hash-consing, so the cost is linear)

class Interner {
  private ids = new Map<string, number>();
  id(key: string): number {
    let i = this.ids.get(key);
    if (i === undefined) this.ids.set(key, (i = this.ids.size));
    return i;
  }
}

/** The members of an object node as parsing keeps them: a duplicated key's last occurrence. */
function members(n: Node): [string, Node][] {
  const last = new Map<string, Node>();
  for (const pr of n.children ?? []) {
    const k = pr.children?.[0]?.value as string | undefined;
    const v = pr.children?.[1];
    if (k !== undefined && v !== undefined) {
      last.delete(k); // keep document order of the surviving occurrence
      last.set(k, v);
    }
  }
  return [...last];
}

function scalarKey(n: Node): string {
  return n.type === "null" ? "null" : JSON.stringify(n.value);
}

function nodeId(it: Interner, n: Node): number {
  if (n.type === "object") {
    const parts = members(n).map(([k, v]) => [k, nodeId(it, v)] as const);
    parts.sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0));
    return it.id("{" + parts.map(([k, id]) => JSON.stringify(k) + ":" + id).join(","));
  }
  if (n.type === "array") return it.id("[" + (n.children ?? []).map((c) => nodeId(it, c)).join(","));
  return it.id(scalarKey(n));
}

function nodeValue(n: Node): JsonValue {
  if (n.type === "object") return Object.fromEntries(members(n).map(([k, v]) => [k, nodeValue(v)]));
  if (n.type === "array") return (n.children ?? []).map(nodeValue);
  return n.type === "null" ? null : (n.value as JsonValue);
}

// ---------------------------------------------------------------------------------------------
// Repeated blocks

interface Occ {
  product: number;
  path: JsonPath;
  node: Node;
  offset: number;
  length: number;
  lines: number;
  /** occurrence of the enclosing container, -1 at the top level */
  parent: number;
  /** group key: root, the customer for blocks whose meaning depends on it, value id */
  key: string;
  /** root and value id, to look up include files */
  incKey: string;
}

/** Members naming a file looked up per customer (Plugin::getStyle, resolveSvgPath). */
const FILE_KEYS = new Set(["css", "symbol", "pattern", "filter", "marker", "marker-start", "marker-mid", "marker-end"]);
const HAS_REF = 1;
const PER_CUSTOMER = 2;

/** Collects the blocks of products one at a time (so a caller can pause in between). */
class BlockScanner {
  private it = new Interner();
  private occs: Occ[] = [];
  private products: ProductSource[] = [];
  private includeIds = new Map<string, string[]>();
  private names = new Map<string, string | undefined>();
  readonly matches = new Map<string, IncludeMatch[]>();

  constructor(
    private co: Checkout | undefined,
    includes: IncludeSource[],
  ) {
    for (const inc of includes) {
      if (inc.tree.type !== "object" && inc.tree.type !== "array") continue;
      const key = `${inc.root}:${nodeId(this.it, inc.tree)}`;
      const l = this.includeIds.get(key);
      if (l === undefined) this.includeIds.set(key, [inc.file]);
      else l.push(inc.file);
    }
  }

  /** Scans one product; returns the compact-format line count of the whole file. */
  add(p: ProductSource): number {
    const pi = this.products.push(p) - 1;
    const counts = compactLineCounts(p.text, p.tree);
    const mine: number[] = [];
    const { root, customer } = p.product;
    // Each call returns the value id and sets `flags` (HAS_REF, PER_CUSTOMER) for the value.
    let flags = 0;
    const walk = (n: Node, path: JsonPath, siblings: number[]): number => {
      const kids: number[] = [];
      let id: number;
      let f = 0;
      if (n.type === "object") {
        const parts = members(n).map(([k, v]) => {
          const i = walk(v, [...path, k], kids);
          f |= flags;
          if (FILE_KEYS.has(k) && v.type === "string") f |= PER_CUSTOMER;
          return [k, i] as const;
        });
        parts.sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0));
        id = this.it.id("{" + parts.map(([k, i]) => JSON.stringify(k) + ":" + i).join(","));
      } else if (n.type === "array") {
        const ids = (n.children ?? []).map((c, i) => {
          const x = walk(c, [...path, i], kids);
          f |= flags;
          return x;
        });
        id = this.it.id("[" + ids.join(","));
      } else {
        const v = n.value;
        // ref: names a place in the product's own document; json: and url(#...) resolve per customer
        flags = typeof v !== "string" ? 0 : v.startsWith("ref:") ? HAS_REF : v.startsWith("json:") || v.startsWith("url(#") ? PER_CUSTOMER : 0;
        return this.it.id(scalarKey(n));
      }
      flags = f;
      const lines = counts.get(n) ?? 1;
      // A block holding a ref: is not extractable: it is never an occurrence.
      if (path.length > 0 && lines >= 3 && (f & HAS_REF) === 0) {
        const incKey = `${root}:${id}`;
        const key = f & PER_CUSTOMER ? `${root}:${customer}:${id}` : incKey;
        const o = this.occs.push({ product: pi, path, node: n, offset: n.offset, length: n.length, lines, parent: -1, key, incKey }) - 1;
        for (const k of kids) this.occs[k].parent = o;
        siblings.push(o);
        mine.push(o);
      }
      return id;
    };
    walk(p.tree, [], []);
    const rootLines = counts.get(p.tree) ?? 1;

    // Outermost blocks equal to an include file the product can reach.
    if (this.co === undefined) return rootLines;
    const co = this.co;
    const hit = new Map<number, { include: string; name: string }>();
    for (const o of mine) {
      const cands = (this.includeIds.get(this.occs[o].incKey) ?? []).filter((f) => this.nameFor(p.product, f) !== undefined);
      if (cands.length > 0) {
        const include = preferInclude(co, cands);
        hit.set(o, { include, name: this.nameFor(p.product, include)! });
      }
    }
    const outer: number[] = [];
    for (const o of hit.keys()) {
      let a = this.occs[o].parent;
      while (a >= 0 && !hit.has(a)) a = this.occs[a].parent;
      if (a < 0) outer.push(o);
    }
    if (outer.length > 0) {
      outer.sort((a, b) => this.occs[a].offset - this.occs[b].offset);
      this.matches.set(
        p.product.file,
        outer.map((o) => ({ path: this.occs[o].path, ...hit.get(o)!, lines: this.occs[o].lines })),
      );
    }
    return rootLines;
  }

  /** includeName, cached per root, customer and file. */
  private nameFor(product: ProductRef, include: string): string | undefined {
    const k = `${product.root}\0${product.customer}\0${include}`;
    if (!this.names.has(k)) this.names.set(k, this.co === undefined ? undefined : includeName(this.co, product, include));
    return this.names.get(k);
  }

  finish(minCount: number): RepeatedBlock[] {
    const groups = new Map<string, number[]>();
    this.occs.forEach((o, i) => {
      const g = groups.get(o.key);
      if (g === undefined) groups.set(o.key, [i]);
      else g.push(i);
    });
    const qualifies = new Set<string>();
    for (const [key, g] of groups) if (new Set(g.map((i) => this.occs[i].product)).size >= minCount) qualifies.add(key);

    const out: RepeatedBlock[] = [];
    for (const key of qualifies) {
      const g = groups.get(key)!;
      // Inside a repeated block wherever it occurs: extracting that block covers this one.
      if (g.every((i) => this.occs[i].parent >= 0 && qualifies.has(this.occs[this.occs[i].parent].key))) continue;
      g.sort((a, b) => this.occs[a].product - this.occs[b].product || this.occs[a].offset - this.occs[b].offset);
      const first = this.occs[g[0]];
      const src = this.products[first.product];
      const raw = src.text.slice(first.offset, first.offset + first.length);
      const value = nodeValue(first.node);
      const includes = this.includeIds.get(first.incKey);
      const existingInclude = includes === undefined ? undefined : this.chooseInclude(includes, g);
      let savingLines = 0;
      let savingBytes = 0;
      for (const i of g) {
        // `"json:<name>"`, or a typical length for a new file
        const name = existingInclude === undefined ? undefined : this.nameFor(this.products[this.occs[i].product].product, existingInclude);
        savingLines += this.occs[i].lines - 1;
        savingBytes += this.occs[i].length - (name === undefined ? 30 : name.length + 7);
      }
      if (existingInclude === undefined) {
        savingLines -= first.lines;
        savingBytes -= first.length;
      }
      out.push({
        hash: sha256Hex(new TextEncoder().encode(canonical(value))),
        text: formatCompact(raw),
        lines: first.lines,
        occurrences: g.map((i) => ({ file: this.products[this.occs[i].product].product.file, path: this.occs[i].path })),
        ...(existingInclude !== undefined ? { existingInclude } : {}),
        savingLines,
        savingBytes,
      });
    }
    return out.sort(bySaving((b) => b.occurrences[0].file));
  }

  /**
   * The include reachable (includeName) from the most occurrences, then resources/, then the
   * shortest path; undefined when no occurrence's product can reach any (or no checkout given).
   */
  private chooseInclude(files: string[], occ: number[]): string | undefined {
    const co = this.co;
    if (co === undefined) return undefined;
    const reach = new Map(
      files.map((f) => [f, occ.filter((i) => this.nameFor(this.products[this.occs[i].product].product, f) !== undefined).length]),
    );
    const res = (f: string) => Number(placeOf(co, f).inResources);
    const best = [...files].sort((a, b) => reach.get(b)! - reach.get(a)! || res(b) - res(a) || a.length - b.length || compareBytes(a, b))[0];
    return reach.get(best)! > 0 ? best : undefined;
  }
}

/** resources/ first (shared), then the shortest path. */
function preferInclude(co: Checkout, files: string[]): string {
  return [...files].sort(
    (a, b) => Number(placeOf(co, b).inResources) - Number(placeOf(co, a).inResources) || a.length - b.length || compareBytes(a, b),
  )[0];
}

/**
 * Object and array values of product files (raw, as written, not resolved) spanning at least 3
 * lines in the compact format, equal as parsed values (key order, formatting and comments do not
 * matter) in at least `minCount` product files of one root. A block that only ever occurs inside
 * other repeated blocks is not reported on its own.
 *
 * Context: a block holding a `ref:` string (it names a place in its own product) is never a
 * block. A block holding a `json:` include, a `url(#...)` or a file name in `css`, `symbol`,
 * `pattern`, `filter` or `marker*` resolves per customer, so it only groups within one customer.
 *
 * With `includes` and `checkout`, `existingInclude` names an include file with the same value
 * that at least one occurrence's product reaches (see includeName), preferring the one most
 * occurrences reach.
 */
export function findRepeatedBlocks(
  products: ProductSource[],
  opts: { minCount?: number; includes?: IncludeSource[]; checkout?: Checkout } = {},
): RepeatedBlock[] {
  const sc = new BlockScanner(opts.checkout, opts.includes ?? []);
  for (const p of products) sc.add(p);
  return sc.finish(opts.minCount ?? 3);
}

// ---------------------------------------------------------------------------------------------
// Variant groups

interface Leaves {
  file: string;
  /** leaf path key -> scalar key */
  values: Map<string, string>;
  /** leaf paths in document order */
  order: { key: string; path: JsonPath; value: JsonValue }[];
  /** the product's value */
  value: JsonValue;
  lines: number;
  bytes: number;
}

function shapeId(it: Interner, v: JsonValue): number {
  if (Array.isArray(v)) return it.id("[" + v.map((x) => shapeId(it, x)).join(","));
  if (v !== null && typeof v === "object") {
    const keys = Object.keys(v).sort();
    return it.id("{" + keys.map((k) => JSON.stringify(k) + ":" + shapeId(it, v[k])).join(","));
  }
  return it.id("s");
}

function leavesOf(p: ProductSource, lines: number): Leaves {
  const values = new Map<string, string>();
  const order: Leaves["order"] = [];
  const walk = (v: JsonValue, path: JsonPath) => {
    if (Array.isArray(v)) v.forEach((x, i) => walk(x, [...path, i]));
    else if (v !== null && typeof v === "object") for (const [k, x] of Object.entries(v)) walk(x, [...path, k]);
    else {
      const key = JSON.stringify(path);
      values.set(key, JSON.stringify(v));
      order.push({ key, path, value: v });
    }
  };
  walk(p.value, []);
  return { file: p.product.file, values, order, value: p.value, lines, bytes: p.text.length };
}

class VariantCollector {
  private it = new Interner();
  private buckets = new Map<string, Leaves[]>();

  /** `lines`: the product's compact-format line count, when the caller already has it. */
  add(p: ProductSource, lines?: number): void {
    if (p.product.root !== "wms") return;
    const v = p.value;
    // A variant needs a title (R9): a product without one cannot become a variant.
    if (!isObj(v) || Object.hasOwn(v, "variants") || !Object.hasOwn(v, "title")) return;
    const key = `${p.product.customer}\0${shapeId(this.it, v)}`;
    const leaves = leavesOf(p, lines ?? compactLines(p.text));
    const b = this.buckets.get(key);
    if (b === undefined) this.buckets.set(key, [leaves]);
    else b.push(leaves);
  }

  finish(maxDiff: number): VariantGroup[] {
    const out: VariantGroup[] = [];
    for (const bucket of this.buckets.values()) {
      let rest = [...bucket].sort((a, b) => compareBytes(a.file, b.file));
      while (rest.length >= 2) {
        const seed = rest[0];
        const diffs = rest.slice(1).map((p) => ({ p, d: diffKeys(seed, p) }));
        const cands = diffs.filter((x) => x.d.length <= maxDiff).sort((a, b) => a.d.length - b.d.length);
        const differing = new Set<string>();
        const members = [seed];
        for (const { p, d } of cands) {
          const extra = d.filter((k) => !differing.has(k));
          if (differing.size + extra.length > maxDiff) continue;
          for (const k of extra) differing.add(k);
          members.push(p);
        }
        if (members.length >= 2) out.push(variantGroup(members, differing));
        const taken = new Set(members);
        rest = rest.filter((p) => !taken.has(p));
      }
    }
    const by = bySaving((g: VariantGroup) => g.products[0]);
    return out.sort((a, b) => variantTier(a) - variantTier(b) || by(a, b));
  }
}

/** Groups that cannot merge rank last, groups needing new qids (unprovable) before them (R9). */
const variantTier = (g: VariantGroup) => (g.blockers.length > 0 ? 2 : g.addsQids > 0 ? 1 : 0);

function diffKeys(a: Leaves, b: Leaves): string[] {
  const out: string[] = [];
  for (const [k, v] of a.values) if (b.values.get(k) !== v) out.push(k);
  return out;
}

function variantGroup(members: Leaves[], differing: Set<string>): VariantGroup {
  const base = members[0];
  const products = [base.file, ...members.slice(1).map((m) => m.file).sort(compareBytes)];
  const byFile = new Map(members.map((m) => [m.file, m]));
  const diff = base.order
    .filter((l) => differing.has(l.key))
    .map((l) => ({
      path: l.path,
      values: Object.fromEntries(products.map((f) => [f, JSON.parse(byFile.get(f)!.values.get(l.key)!) as JsonValue])),
    }));
  // One merged file: the base, a "variants" array, and per product an object with name, title
  // and one member per other differing value.
  // How a merge would address each difference (planMergeIntoVariants does the same, also checking
  // the qids of the resolved product).
  const differ = new Set(diff.map((d) => JSON.stringify(d.path)));
  const ctx = {
    base: base.value,
    values: (path: JsonPath) => members.map((m) => valueAt(m.value, path)),
    differs: (path: JsonPath) => differ.has(JSON.stringify(path)),
    rawQids: qidCounts(base.value),
  };
  const blockers = new Set<string>();
  const qidAt = new Set<string>();
  for (const d of diff) {
    const c = chooseVariantKey(ctx, d.path);
    if (c.kind === "blocked") blockers.add(c.reason);
    else if (c.kind === "add-qid") qidAt.add(JSON.stringify(c.at));
  }
  const n = members.length;
  const keys = diff.filter((d) => !(d.path.length === 1 && d.path[0] === "title")).length;
  const keyBytes = diff.reduce((s, d) => s + JSON.stringify(d.path).length + 12, 0);
  const savingLines = members.reduce((s, m) => s + m.lines, 0) - (base.lines + 2 + n * (4 + keys));
  const savingBytes = members.reduce((s, m) => s + m.bytes, 0) - (base.bytes + 20 + n * (40 + keyBytes));
  return { products, differing: diff, addsQids: qidAt.size, blockers: [...blockers], savingLines, savingBytes };
}

/**
 * wms products (raw values, as written) with the same structure in which at most `maxDiff` leaf
 * values differ across the group, per customer (includes resolve per customer). Products that
 * already have `variants`, other roots and files that do not parse are skipped. Greedy: the
 * first remaining product (byte order) seeds a group and takes the closest products first.
 */
export function findVariantGroups(wmsProducts: ProductSource[], maxDiff = 6): VariantGroup[] {
  const vc = new VariantCollector();
  for (const p of wmsProducts) vc.add(p);
  return vc.finish(maxDiff);
}

// ---------------------------------------------------------------------------------------------
// The report

/**
 * The whole duplication report for a checkout, from its usage index (hashes, users). Awaits
 * `pause` after every `batch` files (default 10) so a server can run it in the background.
 */
export async function analyseDuplication(
  co: Checkout,
  usage: UsageIndex,
  opts: { pause?: () => Promise<void>; batch?: number; minCount?: number; maxDiff?: number } = {},
): Promise<DuplicationReport> {
  const batch = Math.max(1, opts.batch ?? 10);
  let n = 0;
  const step = async () => {
    if (++n % batch === 0) await opts.pause?.();
  };

  const files = findDuplicateFiles(co, usage);
  await opts.pause?.();

  const includes: IncludeSource[] = [];
  for (const { file, root } of includeFileNames(co)) {
    const s = readInclude(co, file, root);
    if (s !== undefined) includes.push(s);
    await step();
  }

  const scanner = new BlockScanner(co, includes);
  const variants = new VariantCollector();
  for (const root of co.roots) {
    for (const p of listProducts(co, root)) {
      const s = readProduct(co, p);
      if (s !== undefined) variants.add(s, scanner.add(s));
      await step();
    }
  }
  const blocks = scanner.finish(opts.minCount ?? 3);
  await opts.pause?.();
  const groups = variants.finish(opts.maxDiff ?? 6);

  const variantOf = new Map<string, number>();
  groups.forEach((g, i) => g.products.forEach((f) => variantOf.set(f, i)));
  const includeUsers = new Map<string, number>();
  for (const ms of scanner.matches.values()) for (const m of ms) if (!includeUsers.has(m.include)) includeUsers.set(m.include, usage.usedBy(m.include).length);

  const symlinks = await symlinksUnder(co, opts.pause);

  return { checkout: co.path, files, blocks, variants: groups, includeMatches: scanner.matches, variantOf, includeUsers, symlinks };
}

/** Every item of the report, largest saving first (lines, then bytes); see variantTier. */
export function rankSavings(report: DuplicationReport): RankedSaving[] {
  const out: RankedSaving[] = [
    ...report.files.map((g, index) => ({ kind: "files" as const, index, savingLines: g.savingLines, savingBytes: g.savingBytes })),
    ...report.blocks.map((g, index) => ({ kind: "block" as const, index, savingLines: g.savingLines, savingBytes: g.savingBytes })),
    ...report.variants.map((g, index) => ({ kind: "variants" as const, index, savingLines: g.savingLines, savingBytes: g.savingBytes })),
  ];
  // Variant groups that need new qids or cannot merge rank after everything else (R9).
  const tier = (r: RankedSaving) => (r.kind === "variants" ? variantTier(report.variants[r.index]) : 0);
  return out.sort((a, b) => tier(a) - tier(b) || b.savingLines - a.savingLines || b.savingBytes - a.savingBytes);
}

/** The §8.2 suggestions for one product file, largest saving first. */
export function suggestionsFor(report: DuplicationReport, product: string): Suggestion[] {
  const out: Suggestion[] = [];
  const rel = (f: string) => relTo({ path: report.checkout }, f);
  for (const m of report.includeMatches.get(product) ?? []) {
    const users = report.includeUsers.get(m.include) ?? 0;
    out.push({
      kind: "use-include",
      message: `This block is identical to \`${rel(m.include)}\` (used by ${plural(users, "product")}) — use \`json:\` instead`,
      target: { path: m.path, include: m.include, name: m.name },
      savingLines: m.lines - 1,
    });
  }
  const gi = report.variantOf.get(product);
  // A group that cannot be merged is not suggested (the report shows its blockers).
  if (gi !== undefined && report.variants[gi].blockers.length === 0) {
    const g = report.variants[gi];
    const other = g.products.find((f) => f !== product)!;
    const differing = g.differing.filter((d) => !deepEq(d.values[product], d.values[other])).map((d) => d.path);
    const names = [...new Set(differing.map(settingName))];
    const what = names.length === 0 ? "nothing but its file name" : `only in ${names.map((s) => `\`${s}\``).join(", ")}`;
    out.push({
      kind: "variant-of",
      message: `This product differs from \`${rel(other)}\` ${what} — add it as a variant there instead`,
      target: { product: other, group: [...g.products], differing },
      savingLines: Math.max(0, Math.round(g.savingLines / g.products.length)),
    });
  }
  return out.sort((a, b) => b.savingLines - a.savingLines);
}

// ---------------------------------------------------------------------------------------------
// Helpers

/** The last member name on a path ("bbox" for ["projection", "bbox", 2]). */
function settingName(path: JsonPath): string {
  for (let i = path.length - 1; i >= 0; i--) if (typeof path[i] === "string") return path[i] as string;
  return JSON.stringify(path);
}

function deepEq(a: JsonValue | undefined, b: JsonValue | undefined): boolean {
  return a === b || (a !== undefined && b !== undefined && canonical(a) === canonical(b));
}

function plural(n: number, what: string): string {
  return `${n} ${what}${n === 1 ? "" : "s"}`;
}

function lineCount(text: string): number {
  const t = text.endsWith("\n") ? text.slice(0, -1) : text;
  return t === "" ? 0 : t.split("\n").length;
}

function compactLines(text: string): number {
  return lineCount(formatCompact(text));
}

function bySaving<T extends { savingLines: number; savingBytes: number }>(first: (x: T) => string) {
  return (a: T, b: T) => b.savingLines - a.savingLines || b.savingBytes - a.savingBytes || compareBytes(first(a), first(b));
}
