// Editing client: save, conflict and history requests, plus the pure helpers the editable views use
// (CSS value diff, line diff for the conflict dialog, private-copy batch for a shared include).
import {
  applyCssEdits, applyJsonEdits, editsFromCompact, parseCssDoc, parseJsonDoc, resolveJsonInclude,
  type CssEdit, type Fs, type JsonEdit, type JsonPath, type JsonValue,
} from "@smartmet-layer-editor/core";
import type { BatchEditRequest, ConflictDto, EditResponse, HistoryDto, HistoryErrorDto, RefusedDto, ScaleOpRequest, WriteFailedDto } from "@smartmet-layer-editor/server/dto";
import { api, post } from "../api";

export const CSS_REFUSED = "Edit this CSS change in a text editor; only declaration values can be changed here";

export type Computed<E> = { ok: true; edits: E[] } | { ok: false; reason: string };

/** JSON: the edited compact (or exact) text against the file's exact text. */
export const jsonEdits = (fileText: string, editedText: string): Computed<JsonEdit> => editsFromCompact(fileText, editedText);

/**
 * CSS: only declaration values of single-class rules may change. Same rules, selectors and declaration
 * names in the same order; the setDecl edits must reproduce the edited text exactly.
 */
export function cssEdits(fileText: string, editedText: string): Computed<CssEdit> {
  if (fileText === editedText) return { ok: true, edits: [] };
  const a = parseCssDoc(fileText);
  const b = parseCssDoc(editedText);
  if (b.issues.length) return { ok: false, reason: b.issues[0].message };
  if (a.issues.length || a.rules.length !== b.rules.length) return { ok: false, reason: CSS_REFUSED };
  const edits: CssEdit[] = [];
  for (let i = 0; i < a.rules.length; i++) {
    const ra = a.rules[i], rb = b.rules[i];
    const ka = Object.keys(ra.decls), kb = Object.keys(rb.decls);
    if (ra.selector !== rb.selector || ka.length !== kb.length || ka.some((k, j) => k !== kb[j])) return { ok: false, reason: CSS_REFUSED };
    for (const k of ka) {
      if (ra.decls[k] === rb.decls[k]) continue;
      if (!ra.className) return { ok: false, reason: CSS_REFUSED };
      edits.push({ op: "setDecl", className: ra.className, prop: k, value: rb.decls[k] });
    }
  }
  const applied = applyCssEdits(fileText, edits);
  if (!applied.ok || applied.text !== editedText) return { ok: false, reason: CSS_REFUSED };
  return { ok: true, edits };
}

/** The file text the edits would produce (for the conflict diff). */
export function appliedText(fileText: string, edits: { json?: JsonEdit[]; css?: CssEdit[] }): string | undefined {
  const r = edits.json ? applyJsonEdits(fileText, edits.json) : applyCssEdits(fileText, edits.css ?? []);
  return r.ok ? r.text : undefined;
}

export type DiffRow = { kind: "same" | "del" | "add" | "change"; left?: string; right?: string };

/** Two-column line diff (LCS); deletions and insertions between equal lines are paired as changes. */
export function lineDiff(left: string, right: string): DiffRow[] {
  const a = left.split("\n"), b = right.split("\n");
  // Trim the common head and tail so the table stays small for typical edits.
  let head = 0;
  while (head < a.length && head < b.length && a[head] === b[head]) head++;
  let tail = 0;
  while (tail < a.length - head && tail < b.length - head && a[a.length - 1 - tail] === b[b.length - 1 - tail]) tail++;
  const x = a.slice(head, a.length - tail), y = b.slice(head, b.length - tail);
  const n = x.length, m = y.length;
  if (n * m > 4_000_000) { // too large for the table: one changed block
    return [...a.slice(0, head).map((l): DiffRow => ({ kind: "same", left: l, right: l })),
      ...pairUp(x, y), ...a.slice(a.length - tail).map((l): DiffRow => ({ kind: "same", left: l, right: l }))];
  }
  const L: number[][] = Array.from({ length: n + 1 }, () => new Array<number>(m + 1).fill(0));
  for (let i = n - 1; i >= 0; i--) for (let j = m - 1; j >= 0; j--) L[i][j] = x[i] === y[j] ? L[i + 1][j + 1] + 1 : Math.max(L[i + 1][j], L[i][j + 1]);
  const rows: DiffRow[] = a.slice(0, head).map((l) => ({ kind: "same", left: l, right: l }));
  let dels: string[] = [], adds: string[] = [];
  const flush = () => { rows.push(...pairUp(dels, adds)); dels = []; adds = []; };
  let i = 0, j = 0;
  while (i < n || j < m) {
    if (i < n && j < m && x[i] === y[j]) { flush(); rows.push({ kind: "same", left: x[i], right: y[j] }); i++; j++; }
    else if (j < m && (i === n || L[i][j + 1] >= L[i + 1][j])) adds.push(y[j++]);
    else dels.push(x[i++]);
  }
  flush();
  for (const l of a.slice(a.length - tail)) rows.push({ kind: "same", left: l, right: l });
  return rows;
}

/** Deleted and inserted lines side by side: pairs are changes, the rest deletions or insertions. */
function pairUp(dels: string[], adds: string[]): DiffRow[] {
  const rows: DiffRow[] = [];
  for (let k = 0; k < Math.max(dels.length, adds.length); k++) {
    const l = dels[k], r = adds[k];
    rows.push(l !== undefined && r !== undefined ? { kind: "change", left: l, right: r } : l !== undefined ? { kind: "del", left: l } : { kind: "add", right: r });
  }
  return rows;
}

// ---- Private copy of a shared include (spec §4.8) ----

/** `<dir>/<name>-<product-basename>.json` */
export function privateCopyName(include: string, product: string): string {
  const slash = include.lastIndexOf("/");
  const dir = include.slice(0, slash + 1);
  const base = include.slice(slash + 1).replace(/\.json$/, "");
  const prod = product.slice(product.lastIndexOf("/") + 1).replace(/\.json$/, "");
  return `${dir}${base}-${prod}.json`;
}

/** `dir/base.ext` → `dir/base-<product>.ext`: a private copy's file next to the original. */
const suffixed = (file: string, product: string): string => {
  const prod = product.slice(product.lastIndexOf("/") + 1).replace(/\.json$/, "");
  const dot = file.lastIndexOf(".");
  return dot > file.lastIndexOf("/") ? `${file.slice(0, dot)}-${prod}${file.slice(dot)}` : `${file}-${prod}`;
};

/**
 * A private copy of a layer's colour scale for this product: the limits file (`isobands`/`isolines` as json:) and
 * the stylesheet (`css`) copied next to the originals as <name>-<product>, and the layer pointed at the copies.
 * `isobandsFile` and `cssFile` are the files the layer's values resolve to (ScaleDto). A copy that exists is refused
 * by the server when the batch is sent.
 */
export function scaleCopyPlan(product: string, layerPath: JsonPath, layer: JsonValue | undefined, isobandsFile: string | undefined, cssFile: string | undefined):
  { ok: true; copies: { from: string; to: string }[]; edits: JsonEdit[] } | { ok: false; reason: string } {
  const dirs = productDirs(product);
  const obj = layer !== null && typeof layer === "object" && !Array.isArray(layer) ? layer : {};
  const copies: { from: string; to: string }[] = [];
  const edits: JsonEdit[] = [];
  const key = typeof obj.isobands === "string" ? "isobands" : typeof obj.isolines === "string" ? "isolines" : undefined;
  const ref = key ? obj[key] as string : undefined;
  if (dirs && key && ref?.startsWith("json:") && isobandsFile) {
    const to = suffixed(isobandsFile, product);
    const name = refFor(dirs, ref.slice(5), to, new Set());
    if (name === undefined) return { ok: false, reason: `${to} cannot be named with json: from ${product}` };
    copies.push({ from: isobandsFile, to });
    edits.push({ op: "set", path: [...layerPath, key], value: `json:${name}` });
  }
  if (typeof obj.css === "string" && obj.css !== "" && cssFile) {
    const to = suffixed(cssFile, product);
    copies.push({ from: cssFile, to });
    const v = obj.css;
    edits.push({ op: "set", path: [...layerPath, "css"], value: v.slice(0, v.lastIndexOf("/") + 1) + to.slice(to.lastIndexOf("/") + 1) });
  }
  if (copies.length === 0) return { ok: false, reason: "The layer's limits and stylesheet are not in files of their own: nothing to copy" };
  return { ok: true, copies, edits };
}

/** Root and layers directory of a checkout-relative product path (`<root>/customers/<c>/products/...`). */
function productDirs(product: string): { root: string; layers: string } | undefined {
  const m = /^([^/]+)\/customers\/([^/]+)\//.exec(product);
  return m ? { root: m[1], layers: `${m[1]}/customers/${m[2]}/layers` } : undefined;
}

/** An Fs that knows only which files exist: `known` plus `file`. */
const filesFs = (known: Set<string>, file: string): Fs => {
  const norm = (f: string) => f.replace(/\/+/g, "/");
  return { isFile: (f) => { const n = norm(f); return n === file || known.has(n); }, isDir: () => false, readText: () => undefined, list: () => [] };
};

/** The server's json: lookup for `name` lands on `file` (an earlier existing candidate wins). */
const resolvesTo = (dirs: { root: string; layers: string }, name: string, file: string, known: Set<string>): boolean =>
  resolveJsonInclude(filesFs(known, file), dirs.root, dirs.layers, name).file === file;

/** Every "json:..." string value in the document with its path. */
function jsonRefs(v: JsonValue | undefined, path: JsonPath = [], out: { path: JsonPath; name: string }[] = []) {
  if (typeof v === "string") { if (v.startsWith("json:")) out.push({ path, name: v.slice(5) }); }
  else if (Array.isArray(v)) v.forEach((x, i) => jsonRefs(x, [...path, i], out));
  else if (v && typeof v === "object") for (const [k, x] of Object.entries(v)) jsonRefs(x, [...path, k], out);
  return out;
}

/** The json: name that makes the server load `copy`; keeps the original's directory form when it can. */
function refFor(dirs: { root: string; layers: string }, oldName: string, copy: string, known: Set<string>): string | undefined {
  const base = copy.slice(copy.lastIndexOf("/") + 1);
  const sameForm = oldName.slice(0, oldName.lastIndexOf("/") + 1) + base;
  if (resolvesTo(dirs, sameForm, copy, known)) return sameForm;
  for (const prefix of [`${dirs.layers}/`, `${dirs.root}/`]) {
    if (!copy.startsWith(prefix)) continue;
    const name = (prefix === `${dirs.root}/` ? "/" : "") + copy.slice(prefix.length);
    if (resolvesTo(dirs, name, copy, known)) return name;
  }
  return undefined;
}

/**
 * The repoint edit for a private copy: the product's single json: value that loads `include` is set to
 * load `copy` instead. Refused when there is not exactly one such value in the product file.
 * `known` lists the checkout's existing files: a json: name whose lookup reaches an existing file
 * before `include` does not load `include`, and the copy must not exist yet.
 */
export function repointEdit(productFile: string, productText: string, include: string, copy: string, known: Set<string> = new Set()): Computed<JsonEdit> {
  const dirs = productDirs(productFile);
  if (!dirs) return { ok: false, reason: `${productFile} is not a product file` };
  if (copy.includes("./") || copy.includes("..") || copy.includes("//") || !copy.startsWith(`${dirs.root}/`))
    return { ok: false, reason: `The copy must be a path below ${dirs.root}/ without "./" or ".."` };
  if (!copy.endsWith(".json") || copy === include) return { ok: false, reason: "The copy must be a new .json file" };
  if (known.has(copy)) return { ok: false, reason: `${copy} already exists; choose another name` };
  const doc = parseJsonDoc(productText);
  const hits = jsonRefs(doc.value).filter((r) => resolvesTo(dirs, r.name, include, known));
  if (hits.length === 0) return { ok: false, reason: `${productFile} does not name ${include} itself (it is included through another file); edit the shared file or the including file` };
  if (hits.length > 1) return { ok: false, reason: `${productFile} names ${include} ${hits.length} times; a private copy is offered only for a single reference` };
  const name = refFor(dirs, hits[0].name, copy, known);
  if (name === undefined) return { ok: false, reason: `${copy} cannot be named with json: from ${productFile}` };
  return { ok: true, edits: [{ op: "set", path: hits[0].path, value: `json:${name}` }] };
}

// ---- Requests ----

export type SaveOutcome =
  | { kind: "saved"; response: EditResponse }
  | { kind: "conflict"; conflict: ConflictDto }
  | { kind: "refused"; reason: string }
  | { kind: "failed"; message: string };

export const saveBatch = (req: BatchEditRequest): Promise<SaveOutcome> => postEdit("/api/edit", req);

/** A colour scale operation, run and written by the server (one batch, one undo step). */
export const scaleOp = (req: ScaleOpRequest): Promise<SaveOutcome> => postEdit("/api/scale/op", req);

async function postEdit(path: string, req: unknown): Promise<SaveOutcome> {
  try {
    const r = await post<unknown>(path, req);
    if (r.status === 200) { historyChanged(); saved(r.body as EditResponse); return { kind: "saved", response: r.body as EditResponse }; }
    if (r.status === 409 && (r.body as { error?: string } | undefined)?.error === "conflict") return { kind: "conflict", conflict: r.body as ConflictDto };
    if (r.status === 422) return { kind: "refused", reason: (r.body as RefusedDto).reason };
    if (r.status === 500) {
      const w = r.body as WriteFailedDto;
      if (w?.error === "write-failed") return { kind: "failed", message: `Writing ${w.file} failed${w.written?.length ? ` after writing ${w.written.join(", ")}` : ""}; see the server log` };
    }
    const reason = (r.body as { reason?: string; error?: string } | undefined);
    return { kind: "failed", message: reason?.reason ?? reason?.error ?? `Save failed (${r.status})` };
  } catch (e) {
    return { kind: "failed", message: e instanceof Error ? e.message : String(e) };
  }
}

export type HistoryOutcome = { ok: true; response: EditResponse } | { ok: false; message: string };

const HISTORY_ERRORS: Record<HistoryErrorDto["error"], string> = {
  "nothing-to-undo": "Nothing to undo",
  "nothing-to-redo": "Nothing to redo",
  "history-changed": "The history changed meanwhile; try again",
};

export async function undoRedo(which: "undo" | "redo", id?: string): Promise<HistoryOutcome> {
  try {
    const r = await post<unknown>(`/api/${which}`, id === undefined ? {} : { id });
    if (r.status === 200) { historyChanged(); saved(r.body as EditResponse); return { ok: true, response: r.body as EditResponse }; }
    const b = r.body as { error?: string; file?: string } | undefined;
    if (b?.error === "conflict") return { ok: false, message: `Cannot ${which}: ${b.file} changed since` };
    if (b?.error && b.error in HISTORY_ERRORS) return { ok: false, message: HISTORY_ERRORS[b.error as HistoryErrorDto["error"]] };
    return { ok: false, message: `${which === "undo" ? "Undo" : "Redo"} failed (${r.status})` };
  } catch (e) {
    return { ok: false, message: e instanceof Error ? e.message : String(e) };
  }
}

const historyListeners = new Set<() => void>();
/** Called after each own write, undo or redo (the "changed" event follows later). */
export function onHistoryChanged(fn: () => void): () => void {
  historyListeners.add(fn);
  return () => { historyListeners.delete(fn); };
}
const historyChanged = () => historyListeners.forEach((fn) => fn());

const saveListeners = new Set<(files: string[]) => void>();
/** Called with the written files after each own write, undo or redo (before the "changed" event). */
export function onSaved(fn: (files: string[]) => void): () => void {
  saveListeners.add(fn);
  return () => { saveListeners.delete(fn); };
}
/** After a write made elsewhere (e.g. an applied refactoring): history and saved-file listeners run. */
export const notifyWritten = (r: EditResponse): void => { historyChanged(); saved(r); };
const saved = (r: EditResponse) => {
  const files = Array.isArray(r?.files) ? r.files.map((f) => f.file) : [];
  if (files.length > 0) saveListeners.forEach((fn) => fn(files));
};

export const fetchHistory = (): Promise<HistoryDto> => api<HistoryDto>("/api/history");

// ---- Unsaved edits: navigation guard ----

const dirtyChecks = new Set<() => boolean>();
/** Registers an "has unsaved edits" check; returns the unregister function. */
export function registerDirty(check: () => boolean): () => void {
  dirtyChecks.add(check);
  return () => { dirtyChecks.delete(check); };
}
export const hasUnsavedEdits = (): boolean => [...dirtyChecks].some((c) => c());
