// The server's only write path (spec §5, §7.3, §7.4): edit batches with base-hash conflict checks,
// private copies, and undo/redo. Every target is checked by writeTarget: a .json or .css file below
// a root (wms/dali/csection), not under .git, not through a symlink, in an existing real directory
// inside the checkout. Files are replaced atomically (temp file in the same directory, fsync,
// rename) keeping their mode; new files are linked into place so an existing file is never
// overwritten. Files are removed only when undoing a copy the server made (its bytes unchanged),
// when discarding an untracked file (git.ts; undoable) and by a refactoring batch (writeFiles:
// a proven plan's deletions; undoable).
//
// All checks and writes of one request run synchronously inside one Serial job, so a batch's
// check-then-write is atomic with respect to other API writes. Git commands run in the same queue
// (Editor.exclusive), so a commit or a branch switch never interleaves with a save.
import { createHash, randomBytes } from "node:crypto";
import * as fs from "node:fs";
import * as path from "node:path";
import {
  applyCssEdits,
  applyJsonEdits,
  decodeUtf8,
  type Checkout,
  type CssEdit,
  type JsonEdit,
  type JsonPath,
} from "@smartmet-layer-editor/core";
import type { BatchEditRequest, ConflictDto, CopyRequest, EditPreviewDto, EditRequest, EditResponse, RefusedDto, RelPath, WriteFailedDto } from "./dto.js";
import { History, type HistoryEntry, type HistoryFile } from "./history.js";
import { toAbs } from "./paths.js";

/** Files larger than this are neither edited nor copied. */
export const MAX_EDIT_BYTES = 2 * 1024 * 1024;
const MAX_BATCH_FILES = 100;
/** A refactoring batch (writeFiles) may touch more files: repointing every user of an include. */
export const MAX_PLANNED_FILES = 2000;
/** The mode of a file a refactoring creates. */
const CREATED_MODE = 0o644;
const MAX_EDITS = 10_000;
const MAX_LABEL = 200;
/** The largest initial text of a file an edit creates (a new press product copies its template). */
const MAX_CREATE = MAX_EDIT_BYTES;

export const sha256 = (bytes: Uint8Array): string => createHash("sha256").update(bytes).digest("hex");

/** An HTTP answer. */
export interface Outcome {
  status: number;
  body: unknown;
}

/** A refused request: the answer to send. Messages never hold absolute paths. */
class Stop extends Error {
  constructor(readonly outcome: Outcome) {
    super("stop");
  }
}
export const stop = (status: number, body: Record<string, unknown>): never => {
  throw new Stop({ status, body });
};
/** A requested path is echoed only when relative: an absolute one never goes back out. */
const echo = (file: string | undefined) => (file !== undefined && !file.startsWith("/") ? { file } : {});
const bad = (error: string, file?: string): never => stop(400, { error, ...echo(file) });
const forbidden = (error: string, file: string): never => stop(403, { error, ...echo(file) });
export const refused = (file: RelPath, reason: string): never => stop(422, { error: "refused", file, reason } satisfies RefusedDto);

// ---------------------------------------------------------------------------------------------
// Request validation

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const onlyKeys = (o: Record<string, unknown>, allowed: string[]) => Object.keys(o).every((k) => allowed.includes(k));
const isStr = (v: unknown): v is string => typeof v === "string";
const isIndex = (v: unknown): v is number => typeof v === "number" && Number.isInteger(v) && v >= 0;
const isPath = (v: unknown): v is JsonPath => Array.isArray(v) && v.every((s) => isStr(s) || isIndex(s));
const isHash = (v: unknown): v is string => isStr(v) && /^[0-9a-f]{64}$/.test(v);

function isJsonValue(v: unknown, depth = 0): boolean {
  if (depth > 200) return false;
  if (v === null || typeof v === "string" || typeof v === "boolean") return true;
  if (typeof v === "number") return Number.isFinite(v);
  if (Array.isArray(v)) return v.every((x) => isJsonValue(x, depth + 1));
  if (isObj(v)) return Object.values(v).every((x) => isJsonValue(x, depth + 1));
  return false;
}

function isJsonEdit(e: unknown): e is JsonEdit {
  if (!isObj(e)) return false;
  switch (e.op) {
    case "set":
      return onlyKeys(e, ["op", "path", "value"]) && isPath(e.path) && "value" in e && isJsonValue(e.value);
    case "remove":
      return onlyKeys(e, ["op", "path"]) && isPath(e.path);
    case "insert":
      return onlyKeys(e, ["op", "path", "index", "value"]) && isPath(e.path) && isIndex(e.index) && "value" in e && isJsonValue(e.value);
    default:
      return false;
  }
}

function isCssEdit(e: unknown): e is CssEdit {
  if (!isObj(e) || !isStr(e.className)) return false;
  switch (e.op) {
    case "setDecl":
      return onlyKeys(e, ["op", "className", "prop", "value"]) && isStr(e.prop) && isStr(e.value);
    case "removeDecl":
      return onlyKeys(e, ["op", "className", "prop"]) && isStr(e.prop);
    case "addRule":
      return onlyKeys(e, ["op", "className", "decls"]) && isObj(e.decls) && Object.values(e.decls).every(isStr);
    case "removeRule":
      return onlyKeys(e, ["op", "className"]);
    default:
      return false;
  }
}

const ext = (rel: string) => /\.([^./]*)$/.exec(rel)?.[1];

/** The SVG filter files that may be created: <root>/customers/<c>/filters/<name>.svg and <root>/resources/filters/<name>.svg. */
const SVG_FILTER_FILE = /^(wms|dali)\/(customers\/[\w-][\w.-]*|resources)\/filters\/[\w-][\w.-]*\.svg$/;

/** The request body as a BatchEditRequest; throws a 400 Stop for anything else. */
export function parseBatch(body: unknown): BatchEditRequest {
  if (!isObj(body) || !onlyKeys(body, ["edits", "copies", "label"])) return bad("Bad request body");
  const { edits, copies, label } = body;
  if (!Array.isArray(edits)) return bad("Bad request body: edits");
  if (copies !== undefined && !Array.isArray(copies)) return bad("Bad request body: copies");
  if (label !== undefined && (!isStr(label) || label.length > MAX_LABEL)) return bad("Bad request body: label");
  if (edits.length + (copies?.length ?? 0) > MAX_BATCH_FILES) return bad("Too many files in one batch");
  let count = 0;
  const seen = new Set<string>();
  const out: EditRequest[] = edits.map((e: unknown): EditRequest => {
    if (!isObj(e) || !onlyKeys(e, ["file", "baseHash", "json", "css", "create"]) || !isStr(e.file) || !(isHash(e.baseHash) || (e.baseHash === "" && e.create !== undefined)))
      return bad("Bad edit request");
    const { file, baseHash, json, css, create } = e;
    if (create !== undefined && (!isStr(create) || create.length > MAX_CREATE || baseHash !== ""))
      return bad("create needs a text and an empty baseHash", file);
    if (json === undefined && css === undefined && create !== undefined) {
      // A new SVG filter for "filter": "url(#name)": created as it is (no edits), only in a filters/ directory
      if (!SVG_FILTER_FILE.test(file) || !/^\s*<filter\b/.test(create as string) || /<script|<foreignObject|\bon\w+\s*=|javascript:/i.test(create as string))
        return bad("Only a filter (<filter ...>) can be created as a .svg file of a filters/ directory", file);
      if (seen.has(file)) return bad("A file appears twice in the batch", file);
      seen.add(file);
      return { file, baseHash, create: create as string };
    }
    if ((json === undefined) === (css === undefined)) return bad("An edit has exactly one of json and css", file);
    if (seen.has(file)) return bad("A file appears twice in the batch", file);
    seen.add(file);
    if (json !== undefined) {
      if (!Array.isArray(json) || !json.every(isJsonEdit)) return bad("Bad JSON edit", file);
      if (ext(file) !== "json") return bad("JSON edits need a .json file", file);
      count += json.length;
      return { file, baseHash, json, ...(create !== undefined ? { create } : {}) };
    }
    if (!Array.isArray(css) || !css.every(isCssEdit)) return bad("Bad CSS edit", file);
    if (ext(file) !== "css") return bad("CSS edits need a .css file", file);
    count += css.length;
    return { file, baseHash, css, ...(create !== undefined ? { create } : {}) };
  });
  if (count > MAX_EDITS) return bad("Too many edits in one batch");
  const targets = new Set<string>();
  const cps = (copies ?? []).map((c: unknown): CopyRequest => {
    if (!isObj(c) || !onlyKeys(c, ["from", "to"]) || !isStr(c.from) || !isStr(c.to)) return bad("Bad copy request");
    if (targets.has(c.to)) return bad("A copy target appears twice in the batch", c.to);
    targets.add(c.to);
    return { from: c.from, to: c.to };
  });
  return { edits: out, ...(copies !== undefined ? { copies: cps } : {}), ...(label !== undefined ? { label } : {}) };
}

/** The `id` of an undo/redo body; throws a 400 Stop for a bad body. */
export function parseUndo(body: unknown): string | undefined {
  if (body === undefined || body === null) return undefined;
  if (!isObj(body) || !onlyKeys(body, ["id"]) || (body.id !== undefined && !isStr(body.id))) return bad("Bad request body");
  return body.id as string | undefined;
}

// ---------------------------------------------------------------------------------------------
// Targets and file access

/** A checked write target: `abs` is its real path (its directory is a real directory, no symlinks). */
interface Target {
  rel: RelPath;
  abs: string;
  dir: string;
  name: string;
}

/** A file that may be read for copying: a .json or .css file below a root, not under .git. */
function checkedRel(co: Checkout, rel: string): string {
  const abs = toAbs(co, rel);
  if (abs === undefined) return bad("Bad file path", rel);
  const segs = rel.split("/");
  if (segs.some((s) => s.toLowerCase() === ".git")) return forbidden("Forbidden path", rel);
  const name = segs[segs.length - 1];
  const e = ext(name);
  if ((e !== "json" && e !== "css" && !(e === "svg" && SVG_FILTER_FILE.test(rel))) || name.startsWith(".") || name.endsWith("~"))
    return bad("Only .json and .css files can be written", rel);
  return abs;
}

/** The write target for `rel`; throws a 400/403 Stop when it is not acceptable. */
function writeTarget(co: Checkout, rel: string): Target {
  const abs = checkedRel(co, rel);
  const dir = path.dirname(abs);
  let real: string;
  try {
    real = fs.realpathSync.native(dir);
  } catch {
    return bad("Directory does not exist", rel);
  }
  // co.path is a real path: a lexical directory that differs from its real path goes through a link.
  if (real !== dir) return forbidden("Path goes through a symbolic link", rel);
  let isDir = false;
  try {
    isDir = fs.statSync(real).isDirectory();
  } catch {
    // isDir stays false
  }
  if (!isDir) return bad("Directory does not exist", rel);
  return { rel, abs, dir, name: path.basename(abs) };
}

/** A file's current state. */
type Current = { kind: "absent" } | { kind: "file"; bytes: Uint8Array; mode: number; mtimeMs: number };

/** Reads the target without following a symlink; throws a Stop for a link or a non-regular file. */
function readCurrent(t: Target): Current {
  let st: fs.Stats;
  try {
    st = fs.lstatSync(t.abs);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return { kind: "absent" };
    throw err;
  }
  if (st.isSymbolicLink()) return forbidden("Path is a symbolic link", t.rel);
  if (!st.isFile()) return bad("Not a regular file", t.rel);
  if (st.size > MAX_EDIT_BYTES) return refused(t.rel, "The file is too large to edit");
  // O_NONBLOCK: a FIFO swapped in after the lstat must not block the open; fstat rejects it below.
  const fd = fs.openSync(t.abs, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK);
  try {
    const fst = fs.fstatSync(fd);
    if (!fst.isFile()) return bad("Not a regular file", t.rel);
    if (fst.size > MAX_EDIT_BYTES) return refused(t.rel, "The file is too large to edit");
    const b = fs.readFileSync(fd);
    return { kind: "file", bytes: new Uint8Array(b.buffer, b.byteOffset, b.byteLength), mode: fst.mode & 0o7777, mtimeMs: fst.mtimeMs };
  } finally {
    fs.closeSync(fd);
  }
}

const bytesOf = (c: Current) => (c.kind === "file" ? c.bytes : undefined);
const hashOf = (c: Current) => (c.kind === "file" ? sha256(c.bytes) : "");

/** 409: the file is `bytes` (undefined: missing), not what the request expected. */
export function conflict(file: RelPath, bytes: Uint8Array | undefined): never {
  const text = bytes === undefined ? undefined : decodeUtf8(bytes);
  const body: ConflictDto = { error: "conflict", file, currentHash: bytes === undefined ? "" : sha256(bytes), ...(text !== undefined ? { currentText: text } : {}) };
  return stop(409, body as unknown as Record<string, unknown>);
}

/** Writes all of `bytes` to a new temp file next to the target; returns its path. */
function writeTemp(t: Target, bytes: Uint8Array, mode: number): string {
  const tmp = path.join(t.dir, `.${t.name}.slayer-${randomBytes(6).toString("hex")}.tmp`);
  const fd = fs.openSync(tmp, fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_EXCL | fs.constants.O_NOFOLLOW, 0o600);
  try {
    let off = 0;
    while (off < bytes.length) off += fs.writeSync(fd, bytes, off, bytes.length - off);
    fs.fchmodSync(fd, mode);
    fs.fsyncSync(fd);
  } catch (err) {
    fs.closeSync(fd);
    fs.rmSync(tmp, { force: true });
    throw err;
  }
  fs.closeSync(fd);
  return tmp;
}

function syncDir(dir: string): void {
  try {
    const fd = fs.openSync(dir, fs.constants.O_RDONLY);
    try {
      fs.fsyncSync(fd);
    } finally {
      fs.closeSync(fd);
    }
  } catch {
    // best effort
  }
}

/**
 * Replaces (`prev` given) or creates the file atomically. A replaced file keeps `mode`; when its new
 * mtime falls in the same whole second as the previous one it becomes the previous + 1 s (§6.3).
 */
function putFile(t: Target, bytes: Uint8Array, mode: number, prev: { mtimeMs: number } | undefined): void {
  const tmp = writeTemp(t, bytes, mode);
  try {
    // A new file is linked into place: that fails if something appeared there meanwhile.
    if (prev === undefined) {
      fs.linkSync(tmp, t.abs);
      fs.unlinkSync(tmp);
    } else fs.renameSync(tmp, t.abs);
  } catch (err) {
    fs.rmSync(tmp, { force: true });
    throw err;
  }
  if (prev !== undefined) {
    const st = fs.statSync(t.abs);
    if (Math.floor(st.mtimeMs / 1000) === Math.floor(prev.mtimeMs / 1000))
      fs.utimesSync(t.abs, st.atime, (prev.mtimeMs + 1000) / 1000);
  }
  syncDir(t.dir);
}

/** One planned change: `after` undefined removes the file (undo of a copy). */
interface Step {
  target: Target;
  current: Current;
  /** mode for a created file */
  mode: number;
  after: Uint8Array | undefined;
}

class WriteFailed extends Error {
  constructor(
    readonly file: RelPath,
    readonly written: RelPath[],
    readonly cause: unknown,
  ) {
    super("write failed");
  }
}

/** Applies the steps in order; on an error, throws WriteFailed with the files already written. */
function execute(steps: Step[], beforeStep?: (file: RelPath) => void): void {
  const written: RelPath[] = [];
  for (const s of steps) {
    try {
      beforeStep?.(s.target.rel);
      if (s.after === undefined) fs.unlinkSync(s.target.abs);
      else if (s.current.kind === "file") putFile(s.target, s.after, s.current.mode, s.current);
      else putFile(s.target, s.after, s.mode, undefined);
    } catch (err) {
      throw new WriteFailed(s.target.rel, written, err);
    }
    written.push(s.target.rel);
  }
}

const sameBytes = (a: Uint8Array, b: Uint8Array) => a.length === b.length && Buffer.compare(a, b) === 0;

// ---------------------------------------------------------------------------------------------
// The editor

/** A batch of whole-file writes (Editor.writeFiles). */
export interface FileBatch {
  label: string;
  /** baseHash: SHA-256 of the file now, "" = it must not exist; after undefined = delete it */
  files: { file: RelPath; baseHash: string; after: Uint8Array | undefined }[];
}

/** Runs jobs one at a time, in order. */
export class Serial {
  private tail: Promise<unknown> = Promise.resolve();
  run<T>(job: () => T | Promise<T>): Promise<T> {
    const r = this.tail.then(job);
    this.tail = r.catch(() => undefined);
    return r;
  }
}

export interface EditorOptions {
  /** called after files were written (or removed), with their checkout-relative paths */
  written: (files: RelPath[]) => void;
  log: (err: unknown) => void;
  /** tests only: called before each file is written; throwing simulates an I/O failure */
  beforeStep?: (file: RelPath) => void;
}

export class Editor {
  readonly history = new History();
  private readonly serial = new Serial();

  constructor(
    private readonly co: Checkout,
    private readonly opts: EditorOptions,
  ) {}

  edit(body: unknown): Promise<Outcome> {
    return this.serial.run(() => this.guard(() => this.editNow(parseBatch(body))));
  }

  /**
   * The batch as /api/edit would apply it (the same checks, conflicts and refusals), without writing:
   * each changed file before and after (EditPreviewDto). Nothing enters the history.
   */
  previewEdit(body: unknown): Promise<Outcome> {
    return this.serial.run(() => this.guard(() => this.editNow(parseBatch(body), true)));
  }

  /**
   * Runs `plan` in the write queue and applies the batch it returns exactly as /api/edit does (the
   * same checks, conflicts, refusals and undo entry). `plan` reads the files it needs itself, so
   * nothing can change between its reading and the write; it may throw a Stop (stop, refused,
   * conflict) to answer instead. Its batch is trusted: it is not validated as a request body.
   */
  editPlanned(plan: () => BatchEditRequest): Promise<Outcome> {
    return this.serial.run(() => this.guard(() => this.editNow(plan())));
  }

  /**
   * Runs `plan` in the write queue and writes the files it returns as one undoable batch: each file
   * becomes exactly `after` (created when `baseHash` is "", which requires it to be absent; replaced
   * otherwise), or is deleted (`after` undefined). Every file must be as `baseHash` says (409
   * otherwise), and every one is a checked write target (writeTarget, readCurrent: a .json or .css
   * file below a root, a regular file, never through a symlink). `plan` may throw a Stop. Used by
   * refactorings, whose proof covers exactly these bytes.
   */
  writeFiles(plan: () => FileBatch): Promise<Outcome> {
    return this.serial.run(() => this.guard(() => this.writeNow(plan())));
  }

  undo(body: unknown): Promise<Outcome> {
    return this.serial.run(() => this.guard(() => this.step("undo", parseUndo(body))));
  }

  redo(body: unknown): Promise<Outcome> {
    return this.serial.run(() => this.guard(() => this.step("redo", parseUndo(body))));
  }

  /** Runs `job` in the write queue: no edit, undo or redo runs meanwhile (git operations). */
  exclusive<T>(job: () => T | Promise<T>): Promise<T> {
    return this.serial.run(job);
  }

  /**
   * Removes `rel` (a .json or .css file below a root, as every write target) as one undoable entry;
   * undo creates it again with the same bytes and mode. Call only inside `exclusive`: the caller has
   * checked that removing it is what the user asked for (git.ts: an untracked file to discard).
   */
  removeFile(rel: RelPath, label: string): Outcome {
    return this.guard(() => {
      const target = writeTarget(this.co, rel);
      const current = readCurrent(target);
      if (current.kind === "absent") return stop(404, { error: "File not found", file: rel });
      const entry: HistoryEntry = {
        id: History.newId(),
        label,
        files: [{ file: rel, before: current.bytes, after: undefined, beforeHash: sha256(current.bytes), afterHash: "", mode: current.mode }],
      };
      try {
        execute([{ target, current, mode: current.mode, after: undefined }], this.opts.beforeStep);
      } catch (err) {
        if (!(err instanceof WriteFailed)) throw err;
        this.opts.log(err.cause);
        const body: WriteFailedDto = { error: "write-failed", file: err.file, written: [] };
        return { status: 500, body };
      }
      this.history.push(entry);
      this.opts.written([rel]);
      return { status: 200, body: { files: [{ file: rel, hash: "" }], undoId: entry.id } satisfies EditResponse };
    });
  }

  private guard(job: () => Outcome): Outcome {
    try {
      return job();
    } catch (err) {
      if (err instanceof Stop) return err.outcome;
      throw err;
    }
  }

  private editNow(req: BatchEditRequest, dryRun = false): Outcome {
    // The batch's view of each file: what it is now and what it will be.
    const plan = new Map<RelPath, Step>();
    for (const c of req.copies ?? []) {
      const fromAbs = checkedRel(this.co, c.from);
      const bytes = this.co.fs.readBytes?.(fromAbs); // confined: missing when outside or not a file
      if (bytes === undefined) return stop(404, { error: "File not found", file: c.from });
      if (bytes.length > MAX_EDIT_BYTES) return refused(c.from, "The file is too large to copy");
      const target = writeTarget(this.co, c.to);
      const current = readCurrent(target);
      if (current.kind === "file") return conflict(c.to, current.bytes);
      plan.set(c.to, { target, current, mode: fs.statSync(fromAbs).mode & 0o7777, after: bytes });
    }
    for (const e of req.edits) {
      let s = plan.get(e.file);
      if (s === undefined) {
        const target = writeTarget(this.co, e.file);
        const current = readCurrent(target);
        if (e.create !== undefined) {
          // A new file: absent now, written as the initial text with the edits applied.
          if (current.kind === "file") return conflict(e.file, current.bytes);
          const initial = new TextEncoder().encode(e.create);
          s = { target, current, mode: CREATED_MODE, after: initial };
          plan.set(e.file, s);
        } else {
          if (current.kind === "absent") return stop(404, { error: "File not found", file: e.file });
          s = { target, current, mode: current.mode, after: current.bytes };
          plan.set(e.file, s);
        }
      }
      const base = s.after!;
      if (e.create === undefined && sha256(base) !== e.baseHash) return conflict(e.file, base);
      const text = decodeUtf8(base);
      if (text === undefined) return refused(e.file, "The file is not valid UTF-8 text; it cannot be edited safely");
      if (e.json === undefined && e.css === undefined) continue; // a created SVG filter: written as it is
      const r = e.json !== undefined ? applyJsonEdits(text, e.json) : applyCssEdits(text, e.css!);
      if (!r.ok) return refused(e.file, r.reason);
      if (r.changed) s.after = new TextEncoder().encode(r.text);
    }

    const all = [...plan.values()];
    const files = all.map((s) => ({ file: s.target.rel, hash: sha256(s.after!) }));
    const steps = all.filter((s) => s.current.kind === "absent" || !sameBytes(s.current.bytes, s.after!));
    if (dryRun) {
      const text = (b: Uint8Array) => new TextDecoder().decode(b);
      const body: EditPreviewDto = { files: steps.map((s) => ({ file: s.target.rel, ...(s.current.kind === "file" ? { before: text(s.current.bytes) } : {}), after: text(s.after!) })) };
      return { status: 200, body };
    }
    if (steps.length === 0) return { status: 200, body: { files, undoId: "" } satisfies EditResponse };

    const label = req.label ?? defaultLabel(req);
    const entry = (done: Step[]): HistoryEntry => ({
      id: History.newId(),
      label,
      files: done.map(
        (s): HistoryFile => ({
          file: s.target.rel,
          before: s.current.kind === "file" ? s.current.bytes : undefined,
          after: s.after!,
          beforeHash: hashOf(s.current),
          afterHash: sha256(s.after!),
          mode: s.current.kind === "file" ? s.current.mode : s.mode,
        }),
      ),
    });
    try {
      execute(steps, this.opts.beforeStep);
    } catch (err) {
      if (!(err instanceof WriteFailed)) throw err;
      this.opts.log(err.cause);
      let undoId: string | undefined;
      if (err.written.length > 0) {
        const e = entry(steps.filter((s) => err.written.includes(s.target.rel)));
        this.history.push(e);
        undoId = e.id;
        this.opts.written(err.written);
      }
      const body: WriteFailedDto = { error: "write-failed", file: err.file, written: err.written, ...(undoId !== undefined ? { undoId } : {}) };
      return { status: 500, body };
    }
    const e = entry(steps);
    this.history.push(e);
    this.opts.written(steps.map((s) => s.target.rel));
    return { status: 200, body: { files, undoId: e.id } satisfies EditResponse };
  }

  private writeNow(batch: FileBatch): Outcome {
    if (batch.files.length > MAX_PLANNED_FILES) return bad("Too many files in one batch");
    const seen = new Set<RelPath>();
    const steps: Step[] = [];
    for (const f of batch.files) {
      if (seen.has(f.file)) return bad("A file appears twice in the batch", f.file);
      seen.add(f.file);
      const target = writeTarget(this.co, f.file);
      const current = readCurrent(target);
      if (f.baseHash === "") {
        if (current.kind !== "absent") return conflict(f.file, current.bytes);
        if (f.after === undefined) return bad("Nothing to delete", f.file);
      } else if (current.kind === "absent" || sha256(current.bytes) !== f.baseHash) return conflict(f.file, bytesOf(current));
      if (f.after !== undefined && f.after.length > MAX_EDIT_BYTES) return refused(f.file, "The file would be too large");
      steps.push({ target, current, mode: current.kind === "file" ? current.mode : CREATED_MODE, after: f.after });
    }
    const files = batch.files.map((f) => ({ file: f.file, hash: f.after === undefined ? "" : sha256(f.after) }));
    const todo = steps.filter((s) => s.current.kind === "absent" || s.after === undefined || !sameBytes(s.current.bytes, s.after));
    if (todo.length === 0) return { status: 200, body: { files, undoId: "" } satisfies EditResponse };
    const entry = (done: Step[]): HistoryEntry => ({
      id: History.newId(),
      label: batch.label,
      files: done.map(
        (s): HistoryFile => ({
          file: s.target.rel,
          before: bytesOf(s.current),
          after: s.after,
          beforeHash: hashOf(s.current),
          afterHash: s.after === undefined ? "" : sha256(s.after),
          mode: s.mode,
        }),
      ),
    });
    try {
      execute(todo, this.opts.beforeStep);
    } catch (err) {
      if (!(err instanceof WriteFailed)) throw err;
      this.opts.log(err.cause);
      let undoId: string | undefined;
      if (err.written.length > 0) {
        const e = entry(todo.filter((s) => err.written.includes(s.target.rel)));
        this.history.push(e);
        undoId = e.id;
        this.opts.written(err.written);
      }
      const body: WriteFailedDto = { error: "write-failed", file: err.file, written: err.written, ...(undoId !== undefined ? { undoId } : {}) };
      return { status: 500, body };
    }
    const e = entry(todo);
    this.history.push(e);
    this.opts.written(todo.map((s) => s.target.rel));
    return { status: 200, body: { files, undoId: e.id } satisfies EditResponse };
  }

  /**
   * Undo or redo the next entry: every file must be exactly as the entry left it, or already as the
   * step leaves it (then it is skipped: a retry after a partial failure completes the step).
   */
  private step(dir: "undo" | "redo", id: string | undefined): Outcome {
    const entry = dir === "undo" ? this.history.nextUndo() : this.history.nextRedo();
    if (entry === undefined) return { status: 409, body: { error: dir === "undo" ? "nothing-to-undo" : "nothing-to-redo" } };
    if (id !== undefined && id !== entry.id) return { status: 409, body: { error: "history-changed" } };
    // Undo goes from after to before; redo from before to after.
    const steps: Step[] = [];
    for (const f of entry.files) {
      const target = writeTarget(this.co, f.file);
      const current = readCurrent(target);
      const [from, to] = dir === "undo" ? [f.afterHash, f.beforeHash] : [f.beforeHash, f.afterHash];
      const now = hashOf(current);
      if (now === to) continue;
      if (now !== from) return conflict(f.file, bytesOf(current));
      steps.push({ target, current, mode: f.mode, after: dir === "undo" ? f.before : f.after });
    }
    try {
      execute(steps, this.opts.beforeStep);
    } catch (err) {
      if (!(err instanceof WriteFailed)) throw err;
      this.opts.log(err.cause);
      if (err.written.length > 0) this.opts.written(err.written);
      const body: WriteFailedDto = { error: "write-failed", file: err.file, written: err.written };
      return { status: 500, body };
    }
    if (dir === "undo") this.history.undone();
    else this.history.redone();
    if (steps.length > 0) this.opts.written(steps.map((s) => s.target.rel));
    const files = entry.files.map((f) => ({ file: f.file, hash: dir === "undo" ? f.beforeHash : f.afterHash }));
    return { status: 200, body: { files, undoId: entry.id } satisfies EditResponse };
  }
}

function defaultLabel(req: BatchEditRequest): string {
  const names = [...(req.copies ?? []).map((c) => c.to), ...req.edits.map((e) => e.file)];
  const unique = [...new Set(names)];
  const verb = (req.copies?.length ?? 0) > 0 ? "Copy" : "Edit";
  return unique.length === 1 ? `${verb} ${path.posix.basename(unique[0])}` : `${verb} ${unique.length} files`;
}
