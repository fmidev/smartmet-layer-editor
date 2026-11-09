// Equivalence proof for refactorings (spec §8.4): every affected product is resolved before (the
// checkout) and after (an overlay of the checkout with the plan's edits, creations and deletions,
// never written anywhere) at stage 4, for every WMS layer and variant; the published layer names,
// titles and abstracts and the stage-4 JSON must be identical.
import { byName, type Fs } from "../fs.js";
import { applyCssEdits } from "../cssdoc/cssdoc.js";
import { applyJsonEdits } from "../jsondoc/edit.js";
import { resolveFilePath } from "../resolve/lookup.js";
import { resolveProduct } from "../resolve/product.js";
import { toJson } from "../resolve/rnode.js";
import { listProducts, rootDir, symlinksUnder, wmsLayerName, type Checkout, type ProductRef, type RootKind } from "../tree/tree.js";
import type { Issue, JsonValue } from "../types.js";
import { compareBytes } from "../util/compare.js";
import { normalizePath } from "../util/path.js";
import { sha256Hex } from "../util/sha256.js";
import { expandWmsLayers } from "../variants/variants.js";
import type { FileEdits } from "../edit/scale-ops.js";
import { canonical as canonicalJson } from "./common.js";

export type RefactorKind = "use-include" | "extract-include" | "consolidate" | "merge-variants";

export interface RefactorPlan {
  kind: RefactorKind;
  title: string;
  /** absolute paths */
  edits: FileEdits;
  creates: { file: string; text: string }[];
  deletes: string[];
  /** product files (absolute) whose resolution must be proven: before, after or both */
  affected: string[];
}

export interface ProofDifference {
  /** the product file (before; after for a layer only published after) */
  product: string;
  /** the WMS layer name (variant or plain layer); undefined for dali and csection products */
  variant?: string;
  what: "name" | "title" | "abstract" | "stage4";
  detail: string;
}

export interface ProofResult {
  ok: boolean;
  /** layers (WMS layers and variants, dali and csection products) resolved before */
  checked: number;
  differences: ProofDifference[];
}

// ---------------------------------------------------------------------------------------------
// The overlay

/**
 * An Fs that reads `changes` over `base`: a string is the file's new text (created or edited),
 * null deletes the file. Directories holding a created file exist; a directory whose files are all
 * deleted still exists (as on disk). Nothing is ever written to `base`.
 */
export function overlayFs(base: Fs, changes: Map<string, string | null>): Fs {
  // "." and ".." resolved lexically: a lookup like layers/../x.json reaches the changed x.json.
  const norm = normalizePath;
  const ch = new Map<string, string | null>();
  for (const [k, v] of changes) ch.set(norm(k), v);
  const created = [...ch].filter(([, v]) => v !== null).map(([k]) => k);
  const isFile = (abs: string) => {
    const k = norm(abs);
    const c = ch.get(k);
    return c === undefined ? base.isFile(k) : c !== null;
  };
  return {
    readText(abs) {
      const c = ch.get(norm(abs));
      if (c !== undefined) return c ?? undefined;
      return base.readText(abs);
    },
    readBytes(abs) {
      const c = ch.get(norm(abs));
      if (c !== undefined) return c === null ? undefined : new TextEncoder().encode(c);
      if (base.readBytes) return base.readBytes(abs);
      const t = base.readText(abs);
      return t === undefined ? undefined : new TextEncoder().encode(t);
    },
    isFile,
    isDir(abs) {
      const k = norm(abs);
      if (ch.get(k) !== undefined && ch.get(k) !== null) return false;
      const prefix = k === "/" ? "/" : k + "/";
      return base.isDir(k) || created.some((f) => f.startsWith(prefix));
    },
    list(absDir) {
      const k = norm(absDir);
      const prefix = k === "/" ? "/" : k + "/";
      const out = new Map<string, { name: string; isDir: boolean; isSymlink?: boolean }>();
      for (const e of base.list(k)) {
        if (!e.isDir && ch.get(prefix + e.name) === null) continue;
        out.set(e.name, e);
      }
      for (const f of created) {
        if (!f.startsWith(prefix)) continue;
        const rest = f.slice(prefix.length);
        const i = rest.indexOf("/");
        const name = i < 0 ? rest : rest.slice(0, i);
        if (!out.has(name)) out.set(name, { name, isDir: i >= 0 });
      }
      return [...out.values()].sort(byName);
    },
  };
}

/** The texts the plan writes: edited and created files by path, null for a deleted one. */
export function planFiles(fs: Fs, plan: Pick<RefactorPlan, "edits" | "creates" | "deletes">): { ok: true; files: Map<string, string | null> } | { ok: false; reason: string } {
  const files = new Map<string, string | null>();
  for (const c of plan.creates) {
    if (fs.isFile(c.file) || fs.isDir(c.file)) return { ok: false, reason: `${c.file} already exists` };
    files.set(normalizePath(c.file), c.text);
  }
  for (const e of plan.edits) {
    const file = normalizePath(e.file);
    let text = files.get(file) ?? fs.readText(file);
    if (text === undefined || text === null) return { ok: false, reason: `${e.file} cannot be read` };
    if (e.json?.length) {
      const r = applyJsonEdits(text, e.json);
      if (!r.ok) return { ok: false, reason: `${e.file}: ${r.reason}` };
      text = r.text;
    }
    if (e.css?.length) {
      const r = applyCssEdits(text, e.css);
      if (!r.ok) return { ok: false, reason: `${e.file}: ${r.reason}` };
      text = r.text;
    }
    files.set(file, text);
  }
  for (const d of plan.deletes) {
    const file = normalizePath(d);
    if (!fs.isFile(file)) return { ok: false, reason: `${d} does not exist` };
    files.set(file, null);
  }
  return { ok: true, files };
}

/** The product a file is (root, customer, name), whether or not it exists; undefined elsewhere. */
export function productRefOf(co: Checkout, file: string): ProductRef | undefined {
  for (const root of co.roots) {
    const base = `${rootDir(co, root)}/customers/`;
    if (!file.startsWith(base)) continue;
    const rest = file.slice(base.length).split("/");
    if (rest.length < 3 || rest[1] !== "products" || !file.endsWith(".json")) return undefined;
    const customer = rest[0];
    const name = rest.slice(2).join("/").slice(0, -".json".length);
    const ref: ProductRef = { root, customer, file, name };
    if (root === "wms") ref.layerName = wmsLayerName(customer, name);
    return ref;
  }
  return undefined;
}

// ---------------------------------------------------------------------------------------------
// Published layers

interface Published {
  key: string;
  product: string;
  /** WMS layer name */
  variant?: string;
  title?: string;
  abstract?: string;
  stage4: JsonValue | undefined;
  errors: string[];
}

const canonical = (v: JsonValue | undefined) => (v === undefined ? "(absent)" : canonicalJson(v));

/**
 * The stage-4 value with every `css` file name replaced by the content of the file it resolves to
 * (Plugin::getStyle, "/layers/"): the plugin only reads the file, so a reference repointed to an
 * identical copy publishes the same thing.
 */
function normaliseCss(v: JsonValue, fs: Fs, co: Checkout, p: ProductRef): JsonValue {
  if (Array.isArray(v)) return v.map((x) => normaliseCss(x, fs, co, p));
  if (v === null || typeof v !== "object") return v;
  const out: { [k: string]: JsonValue } = {};
  for (const [k, x] of Object.entries(v)) {
    if (k === "css" && typeof x === "string" && x !== "" && p.customer !== "") {
      const { file } = resolveFilePath(fs, rootDir(co, p.root), p.customer, "/layers/", x);
      const text = file === undefined ? undefined : fs.readText(file);
      out[k] = text === undefined ? x : `(css file, sha256 ${sha256Hex(new TextEncoder().encode(text))})`;
    } else out[k] = normaliseCss(x, fs, co, p);
  }
  return out;
}

const errorsOf = (issues: Issue[]) => issues.filter((i) => i.severity === "error").map((i) => `${i.code}: ${i.message}`);

function publishedBy(co: Checkout, p: ProductRef): Published[] {
  if (!co.fs.isFile(p.file)) return [];
  if (p.root !== "wms") {
    const r = resolveProduct(co, p, { stage: 4 });
    const v = r.root === undefined ? undefined : normaliseCss(toJson(r.root), co.fs, co, p);
    const obj = v !== null && typeof v === "object" && !Array.isArray(v) ? v : undefined;
    return [{ key: p.file, product: p.file, stage4: v, title: canonical(obj?.title), abstract: canonical(obj?.abstract), errors: errorsOf(r.issues) }];
  }
  const w = expandWmsLayers(co, p);
  const out: Published[] = [];
  const productErrors = errorsOf(w.issues);
  if (w.layers.length === 0 && productErrors.length > 0) {
    out.push({ key: `${p.file}#file`, product: p.file, stage4: undefined, errors: productErrors });
  }
  for (const l of w.layers) {
    const v = l.root === undefined ? undefined : normaliseCss(toJson(l.root), co.fs, co, p);
    const obj = v !== null && typeof v === "object" && !Array.isArray(v) ? v : undefined;
    out.push({
      key: l.name ?? `${p.file}#${l.index}`,
      product: p.file,
      ...(l.name !== undefined ? { variant: l.name } : {}),
      title: canonical(l.title),
      abstract: canonical(obj?.abstract),
      stage4: v,
      errors: [...productErrors, ...errorsOf(l.issues)],
    });
  }
  return out;
}

function publishedAll(co: Checkout, files: string[]): Map<string, Published> {
  const out = new Map<string, Published>();
  for (const f of files) {
    const p = productRefOf(co, f);
    if (p === undefined) continue;
    for (const x of publishedBy(co, p)) {
      let key = x.key;
      for (let i = 2; out.has(key); i++) key = `${x.key}#${i}`;
      out.set(key, x);
    }
  }
  return out;
}

/** The first place where two values differ, as "path: before → after". */
function firstDifference(a: JsonValue | undefined, b: JsonValue | undefined, path = ""): string | undefined {
  if (canonical(a) === canonical(b)) return undefined;
  const isObj = (v: JsonValue | undefined): v is { [k: string]: JsonValue } => v !== null && typeof v === "object" && !Array.isArray(v);
  if (isObj(a) && isObj(b)) {
    for (const k of [...new Set([...Object.keys(a), ...Object.keys(b)])].sort(compareBytes)) {
      const d = firstDifference(a[k], b[k], path === "" ? k : `${path}.${k}`);
      if (d !== undefined) return d;
    }
  }
  if (Array.isArray(a) && Array.isArray(b) && a.length === b.length) {
    for (let i = 0; i < a.length; i++) {
      const d = firstDifference(a[i], b[i], `${path}[${i}]`);
      if (d !== undefined) return d;
    }
  }
  const show = (v: JsonValue | undefined) => {
    const s = v === undefined ? "(absent)" : JSON.stringify(v);
    return s.length > 80 ? s.slice(0, 77) + "..." : s;
  };
  return `${path === "" ? "(root)" : path}: ${show(a)} → ${show(b)}`;
}

// ---------------------------------------------------------------------------------------------
// Which products a change can affect

/** Probe keys and changed paths compare lexically normalised ("." and ".." resolved). */
const normKey = normalizePath;
const parentOf = (p: string) => normKey(p).slice(0, Math.max(1, normKey(p).lastIndexOf("/")));

/** An Fs that records every path it is asked about (files probed, directories listed). */
export function probingFs(base: Fs, probed: (path: string) => void, listed: (dir: string) => void): Fs {
  return {
    readText: (abs) => (probed(normKey(abs)), base.readText(abs)),
    readBytes(abs) {
      probed(normKey(abs));
      if (base.readBytes) return base.readBytes(abs);
      const t = base.readText(abs);
      return t === undefined ? undefined : new TextEncoder().encode(t);
    },
    isFile: (abs) => (probed(normKey(abs)), base.isFile(abs)),
    isDir: (abs) => (probed(normKey(abs)), base.isDir(abs)),
    list: (dir) => (listed(normKey(dir)), base.list(dir)),
  };
}

/**
 * For every product of the checkout, every path its resolution (as proveEquivalent resolves it,
 * css files included) probes. A product whose probes avoid every changed path reads exactly the
 * same files after a change, so it publishes exactly the same: the proof need not resolve it.
 * Build it once per checkout state and reuse it; it must be rebuilt after the checkout changes.
 */
export interface ProbeIndex {
  /** the checkout's roots when the index was built */
  roots: RootKind[];
  /**
   * Every symbolic link (file or directory) below the roots when the index was built (see
   * symlinksUnder). The proof keys paths lexically and cannot tell that two paths are one file, so a
   * refactoring must not be offered while there are any.
   */
  symlinks: string[];
  /** product files whose resolution probed one of the paths or listed a directory holding one */
  productsProbing(paths: Iterable<string>): string[];
}

/** Resolve every product of every root with a recording Fs; awaits `pause` after every `batch` products. */
export async function probeIndex(co: Checkout, opts: { pause?: () => Promise<void>; batch?: number } = {}): Promise<ProbeIndex> {
  const batch = Math.max(1, opts.batch ?? 10);
  const products: string[] = [];
  const byPath = new Map<string, number[]>();
  const byDir = new Map<string, number[]>();
  const add = (m: Map<string, number[]>, k: string, i: number) => {
    const l = m.get(k);
    if (l === undefined) m.set(k, [i]);
    else if (l[l.length - 1] !== i) l.push(i);
  };
  let n = 0;
  for (const root of co.roots) {
    for (const p of listProducts(co, root)) {
      const i = products.push(p.file) - 1;
      const fs = probingFs(co.fs, (f) => add(byPath, f, i), (d) => add(byDir, d, i));
      publishedBy({ ...co, fs }, p);
      if (++n % batch === 0) await opts.pause?.();
    }
  }
  const symlinks = await symlinksUnder(co, opts.pause);
  return {
    roots: [...co.roots],
    symlinks,
    productsProbing(paths) {
      const hit = new Set<number>();
      for (const f of paths) {
        for (const i of byPath.get(normKey(f)) ?? []) hit.add(i);
        for (const i of byDir.get(parentOf(f)) ?? []) hit.add(i);
      }
      return [...hit].sort((a, b) => a - b).map((i) => products[i]);
    },
  };
}

/**
 * The products to prove: the plan's own `affected`, every product file the plan creates, edits
 * or deletes, and every product whose resolution probes a changed path (probes given), or else
 * every product of each root the plan touches.
 */
export function affectedProducts(co: Checkout, plan: RefactorPlan, probes?: ProbeIndex): string[] {
  const changed = [...plan.edits.map((e) => e.file), ...plan.creates.map((c) => c.file), ...plan.deletes].map(normKey);
  const out = new Set(plan.affected.map(normKey));
  for (const f of changed) if (productRefOf(co, f) !== undefined) out.add(f);
  if (probes !== undefined) for (const f of probes.productsProbing(changed)) out.add(f);
  else {
    const roots = new Set(co.roots.filter((r) => changed.some((f) => f.startsWith(rootDir(co, r) + "/"))));
    for (const r of roots) for (const p of listProducts(co, r)) out.add(p.file);
  }
  return [...out];
}

/**
 * Resolve every affected product (see affectedProducts: derived from the change itself, the planner's
 * `affected` is not trusted alone) before (co) and after (co with the plan applied on an overlay
 * Fs) and compare what they publish: per WMS layer name (every variant) or per dali/csection
 * product, the title, the abstract and the stage-4 JSON (object member order ignored; `css`
 * names compared by the content of the file they resolve to). A layer published only before or
 * only after is a `name` difference; an error that appears only after (e.g. a failing variant,
 * which makes the server reject the whole file) is a `stage4` difference.
 */
export function proveEquivalent(co: Checkout, plan: RefactorPlan, opts: { probes?: ProbeIndex } = {}): ProofResult {
  const applied = planFiles(co.fs, plan);
  if (!applied.ok) {
    return { ok: false, checked: 0, differences: [{ product: plan.affected[0] ?? "", what: "stage4", detail: `the plan cannot be applied: ${applied.reason}` }] };
  }
  const after: Checkout = { ...co, fs: overlayFs(co.fs, applied.files) };
  const files = affectedProducts(co, plan, opts.probes);
  const was = publishedAll(co, files);
  const now = publishedAll(after, files);
  const differences: ProofDifference[] = [];
  const at = (x: Published) => ({ product: x.product, ...(x.variant !== undefined ? { variant: x.variant } : {}) });
  for (const [key, b] of was) {
    const a = now.get(key);
    if (a === undefined) {
      differences.push({ ...at(b), what: "name", detail: `${b.variant ?? b.product} is published before but not after` });
      continue;
    }
    if (a.title !== b.title) differences.push({ ...at(b), what: "title", detail: `${b.title} → ${a.title}` });
    if (a.abstract !== b.abstract) differences.push({ ...at(b), what: "abstract", detail: `${b.abstract} → ${a.abstract}` });
    const fresh = a.errors.filter((e) => !b.errors.includes(e));
    if (fresh.length > 0) differences.push({ ...at(b), what: "stage4", detail: `fails after: ${fresh.join("; ")}` });
    else {
      const d = firstDifference(b.stage4, a.stage4);
      if (d !== undefined) differences.push({ ...at(b), what: "stage4", detail: d });
    }
  }
  for (const [key, a] of now) {
    if (!was.has(key)) differences.push({ ...at(a), what: "name", detail: `${a.variant ?? a.product} is published after but not before` });
  }
  return { ok: differences.length === 0, checked: was.size, differences };
}
