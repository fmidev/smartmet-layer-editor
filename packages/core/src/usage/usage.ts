import type { Fs } from "../fs.js";
import { resolveFilePath } from "../resolve/lookup.js";
import { resolveProduct } from "../resolve/product.js";
import type { RNode } from "../resolve/rnode.js";
import { listProducts, rootDir, type Checkout, type ProductRef } from "../tree/tree.js";
import { compareBytes } from "../util/compare.js";
import { normPath } from "../util/path.js";
import { sha256Hex } from "../util/sha256.js";
import { expandWmsLayers } from "../variants/variants.js";

export interface UsageIndex {
  /** products that include the file (transitively, in any variant) or use it as `css`; listProducts order */
  usedBy(file: string): ProductRef[];
  /** groups of ≥ 2 JSON or CSS files under the checkout's roots with identical bytes, sorted */
  duplicates(): string[][];
  /** sha256 hex of the file's bytes; undefined when it cannot be read */
  hash(file: string): string | undefined;
}

/**
 * One pass over every product of every root: the include graph is recorded while the product is
 * resolved as the server does (expandWmsLayers for wms, every variant; resolveProduct otherwise),
 * and every `css` string of the resolved trees is resolved like Plugin::getStyle ("/layers/").
 * Hashes (SHA-256, pure JavaScript: see sha256Hex) and duplicate groups are computed on first use,
 * or up front with UsageBuilder.hashAll.
 *
 * Files are hashed from `Fs.readBytes` when the Fs has it (the exact bytes); otherwise from the
 * UTF-8 encoding of `Fs.readText`, which equals the bytes for any file it can read (readText
 * gives undefined for a file that is not valid UTF-8, which then has no hash).
 */
export function buildUsageIndex(co: Checkout): UsageIndex {
  const b = createUsageBuilder(co);
  for (const root of co.roots) for (const p of listProducts(co, root)) b.addProduct(p);
  return b.finish();
}

/** What resolving one product yielded, for callers that look into the resolved trees too. */
export interface ProductResolution {
  /** resolved trees: one per wms layer or variant that could be built, one otherwise */
  roots: RNode[];
  /** wms layer names of the product (the layer and every variant with a name); empty otherwise */
  layerNames: string[];
}

export interface UsageBuilder {
  /** Resolve the product like the server, record its includes and `css` files, return the trees. */
  addProduct(p: ProductRef): ProductResolution;
  /** Hashes every data file and groups the duplicates now, awaiting `pause` after every `batch` files. */
  hashAll(opts?: { pause?: () => Promise<void>; batch?: number }): Promise<void>;
  finish(): UsageIndex;
}

/** The per-product step of buildUsageIndex; products are numbered in the order they are added. */
export function createUsageBuilder(co: Checkout): UsageBuilder {
  const products: ProductRef[] = [];
  const users = new Map<string, Set<number>>();
  const use = (file: string, i: number) => {
    let s = users.get(file);
    if (s === undefined) users.set(file, (s = new Set()));
    s.add(i);
  };

  const addProduct = (p: ProductRef): ProductResolution => {
    const i = products.push(p) - 1;
    const onInclude = (file: string) => use(file, i);
    const trees: RNode[] = [];
    const layerNames: string[] = [];
    if (p.root === "wms") {
      for (const v of expandWmsLayers(co, p, { onInclude }).layers) {
        if (v.root !== undefined) trees.push(v.root);
        if (v.name !== undefined) layerNames.push(v.name);
      }
    } else {
      const r = resolveProduct(co, p, { onInclude });
      if (r.root !== undefined) trees.push(r.root);
    }
    const cssSeen = new Set<string>();
    for (const t of trees)
      for (const css of cssValues(t)) {
        if (cssSeen.has(css) || p.customer === "") continue;
        cssSeen.add(css);
        const { file } = resolveFilePath(co.fs, rootDir(co, p.root), p.customer, "/layers/", css);
        if (file !== undefined) use(file, i);
      }
    return { roots: trees, layerNames };
  };

  const hashes = new Map<string, string | undefined>();
  const hash = (file: string) => {
    const f = normPath(file);
    if (!hashes.has(f)) {
      let bytes: Uint8Array | undefined;
      try {
        bytes = readBytes(co.fs, f);
      } catch {
        bytes = undefined; // an unreadable file has no hash
      }
      hashes.set(f, bytes === undefined ? undefined : sha256Hex(bytes));
    }
    return hashes.get(f);
  };

  const groups = (files: string[]): string[][] => {
    const byHash = new Map<string, string[]>();
    for (const f of files) {
      const h = hashes.get(normPath(f));
      if (h === undefined) continue;
      const g = byHash.get(h);
      if (g === undefined) byHash.set(h, [f]);
      else g.push(f);
    }
    return [...byHash.values()]
      .filter((g) => g.length >= 2)
      .map((g) => g.sort(compareBytes))
      .sort((a, b) => compareBytes(a[0], b[0]));
  };
  const allDataFiles = () => co.roots.flatMap((root) => dataFiles(co, rootDir(co, root)));

  let dups: string[][] | undefined;
  const duplicates = () => {
    if (dups === undefined) {
      const files = allDataFiles();
      for (const f of files) hash(f);
      dups = groups(files);
    }
    return dups.map((g) => [...g]);
  };

  const hashAll = async (opts: { pause?: () => Promise<void>; batch?: number } = {}) => {
    const batch = Math.max(1, opts.batch ?? 10);
    const files = allDataFiles();
    let n = 0;
    for (const f of files) {
      hash(f);
      if (++n % batch === 0) await opts.pause?.();
    }
    dups = groups(files);
  };

  const finish = (): UsageIndex => ({
    usedBy: (file) => [...(users.get(normPath(file)) ?? [])].sort((a, b) => a - b).map((i) => products[i]),
    duplicates,
    hash,
  });

  return { addProduct, hashAll, finish };
}

function readBytes(fs: Fs, file: string): Uint8Array | undefined {
  if (fs.readBytes !== undefined) return fs.readBytes(file);
  const text = fs.readText(file);
  return text === undefined ? undefined : new TextEncoder().encode(text);
}

/** Every non-empty string value of a `css` member in the tree. */
function cssValues(n: RNode): string[] {
  const out: string[] = [];
  const walk = (x: RNode) => {
    if (x.kind === "array") x.items.forEach(walk);
    else if (x.kind === "object")
      for (const [k, v] of x.entries) {
        if (k === "css" && v.kind === "scalar" && typeof v.value === "string" && v.value !== "") out.push(v.value);
        else walk(v);
      }
  };
  walk(n);
  return out;
}

/** `.json` and `.css` files below a directory; directory symlinks are not followed. */
function dataFiles(co: Checkout, dir: string): string[] {
  const out: string[] = [];
  const walk = (d: string) => {
    for (const e of co.fs.list(d)) {
      const f = `${d}/${e.name}`;
      if (e.isDir) {
        if (!e.isSymlink) walk(f);
      } else if ((e.name.endsWith(".json") || e.name.endsWith(".css")) && co.fs.isFile(f)) out.push(f);
    }
  };
  walk(dir);
  return out;
}
