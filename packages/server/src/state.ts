// The server's view of the checkout over time: the checkout index (built in the background,
// rebuilt after changes) and a file watcher that reports changes to subscribers.
import * as fs from "node:fs";
import {
  analyseDuplication,
  buildCheckoutIndex,
  probeIndex,
  rootDir,
  type Checkout,
  type CheckoutIndex,
  type DuplicationReport,
  type ProbeIndex,
  type RootKind,
} from "@smartmet-layer-editor/core";
import type { EventDto, RelPath, StatusDto } from "./dto.js";

export interface CheckoutStateOptions {
  watch: boolean;
  /** how long changes collect before one `changed` event and one rebuild (default 300 ms) */
  debounceMs?: number;
  /** passed to buildCheckoutIndex; default: yield to the event loop (setImmediate) */
  pause?: () => Promise<void>;
  /** where errors of the watcher and the index build are reported (default console.error) */
  log?: (err: unknown) => void;
  /**
   * After each index build, compute the duplication report and the probe index in the background
   * (default false; the app turns it on).
   */
  analyse?: boolean;
}

/** The duplication report and the probe index of one state of the checkout. */
export interface Analysis {
  report: DuplicationReport;
  probes: ProbeIndex;
  /** the change generation (CheckoutState.generation) when the analysis started */
  generation: number;
}

const yieldToEventLoop = () => new Promise<void>((r) => setImmediate(r));

/** Editor temp files (".x.swp", "x~") change often and are never configuration. */
const isTempName = (rel: string) => {
  const base = rel.slice(rel.lastIndexOf("/") + 1);
  return base.startsWith(".") || base.endsWith("~");
};

class Closed extends Error {}
/** The checkout changed while the analysis ran: it starts again after the next index build. */
class Superseded extends Error {}

/** How long the watcher's report of an own write is expected. */
const OWN_WRITE_MS = 10_000;

export class CheckoutState {
  private readonly debounceMs: number;
  private readonly pause: () => Promise<void>;
  private readonly log: (err: unknown) => void;
  private readonly listeners = new Set<(e: EventDto) => void>();
  /** by absolute directory path */
  private readonly watchers = new Map<string, { w: fs.FSWatcher; rel: RelPath; ino: number }>();
  private current: CheckoutIndex | undefined;
  private progress: StatusDto["index"] = { state: "building", done: 0, total: 0 };
  private building = false;
  private dirty = false;
  private closed = false;
  private pending = new Set<RelPath>();
  private timer: NodeJS.Timeout | undefined;
  private firstPendingAt = 0;
  /** The API's own writes not yet reported by the watcher: what each file looked like right after. */
  private own = new Map<RelPath, { sig: string; at: number }>();
  /** Counts changes of the checkout seen (own writes, watcher reports): see generation(). */
  private changes = 0;
  private analysis: Analysis | undefined;
  private analysing = false;
  private analysisDirty = false;
  private analysisFailed = false;

  constructor(
    private readonly co: Checkout,
    private readonly opts: CheckoutStateOptions,
  ) {
    this.debounceMs = opts.debounceMs ?? 300;
    this.pause = opts.pause ?? yieldToEventLoop;
    this.log = opts.log ?? ((err) => console.error(err));
  }

  /** Starts the first index build and, with `watch`, the watcher. */
  start(): void {
    if (this.opts.watch) for (const root of this.co.roots) this.watchRoot(root);
    void this.rebuild();
  }

  close(): void {
    this.closed = true;
    for (const { w } of this.watchers.values()) w.close();
    this.watchers.clear();
    clearTimeout(this.timer);
    this.listeners.clear();
  }

  /**
   * The API changed these files: one `changed` event goes out and a rebuild starts at once. The
   * watcher's later report of the same change is dropped (as long as the file still looks as the
   * API left it), so an own write gives one event and one rebuild.
   */
  noteWritten(files: RelPath[]): void {
    if (this.closed || files.length === 0) return;
    this.changes++;
    const at = Date.now();
    for (const rel of files) this.own.set(rel, { sig: this.signature(rel), at });
    this.emit({ type: "changed", files: [...files].sort() });
    void this.rebuild();
  }

  /** Inode, size and mtime of a file, or "absent". */
  private signature(rel: RelPath): string {
    try {
      const st = fs.lstatSync(`${this.co.path}/${rel}`);
      return `${st.ino}:${st.size}:${st.mtimeMs}`;
    } catch {
      return "absent";
    }
  }

  /** The watched directories (checkout-relative), sorted. */
  watching(): RelPath[] {
    return [...this.watchers.values()].map((x) => x.rel).sort();
  }

  subscribe(fn: (e: EventDto) => void): () => void {
    this.listeners.add(fn);
    return () => void this.listeners.delete(fn);
  }

  /** The latest complete index; the previous one keeps serving while a rebuild runs. */
  index(): CheckoutIndex | undefined {
    return this.current;
  }

  status(): StatusDto["index"] {
    return { ...this.progress };
  }

  /**
   * A number that changes whenever a change of the checkout is seen (an own write, or a watcher
   * report even before its debounce ends). Anything computed from the files is current only while
   * the generation it was computed at is still the current one.
   */
  generation(): number {
    return this.changes;
  }

  /** The latest complete analysis (possibly of an earlier generation), if any. */
  latestAnalysis(): Analysis | undefined {
    return this.analysis;
  }

  /** The analysis, only when it was computed at the current generation. */
  currentAnalysis(): Analysis | undefined {
    return this.analysis !== undefined && this.analysis.generation === this.changes ? this.analysis : undefined;
  }

  /** True while the index or the analysis is being (re)built; failed: the last analysis failed. */
  analysisStatus(): { running: boolean; failed: boolean } {
    return { running: this.building || this.analysing, failed: this.analysisFailed };
  }

  /** Sends an event to every subscriber (e.g. the result of a refactoring's server check). */
  publish(e: EventDto): void {
    if (!this.closed) this.emit(e);
  }

  /** Rebuilds the index; during a build, marks it dirty so exactly one more build follows. */
  async rebuild(): Promise<void> {
    if (this.closed) return;
    if (this.building) {
      this.dirty = true;
      return;
    }
    this.building = true;
    let ok = false;
    try {
      do {
        this.dirty = false;
        ok = await this.buildOnce();
      } while (this.dirty && !this.closed);
    } finally {
      this.building = false;
    }
    if (this.closed) return;
    // After a failure the next change rebuilds again (flush → rebuild).
    this.progress = { ...this.progress, state: ok ? "ready" : "failed" };
    this.emitProgress();
    if (ok && this.opts.analyse === true) void this.analyse();
  }

  /** Computes the analysis again; during a run, marks it dirty so exactly one more run follows. */
  private async analyse(): Promise<void> {
    if (this.analysing) {
      this.analysisDirty = true;
      return;
    }
    this.analysing = true;
    try {
      do {
        this.analysisDirty = false;
        await this.analyseOnce();
      } while (this.analysisDirty && !this.closed);
    } finally {
      this.analysing = false;
    }
  }

  private async analyseOnce(): Promise<void> {
    const index = this.current;
    if (index === undefined || this.closed) return;
    const generation = this.changes;
    const pause = async () => {
      if (this.closed) throw new Closed();
      await this.pause();
      if (this.closed) throw new Closed();
      // A newer index build follows a change, and starts the analysis again when it is done.
      if (this.changes !== generation) throw new Superseded();
    };
    try {
      const report = await analyseDuplication(this.co, index.usage, { pause });
      const probes = await probeIndex(this.co, { pause });
      if (this.closed || this.changes !== generation) return;
      this.analysis = { report, probes, generation };
      this.analysisFailed = false;
      this.emit({ type: "analysis", state: "ready", generation });
    } catch (err) {
      if (err instanceof Closed || err instanceof Superseded) return;
      this.analysisFailed = true;
      this.log(err);
      this.emit({ type: "analysis", state: "failed", generation });
    }
  }

  /** One build; false when it failed (logged). */
  private async buildOnce(): Promise<boolean> {
    const { builtAt } = this.progress;
    this.progress = { state: "building", done: 0, total: 0, ...(builtAt !== undefined ? { builtAt } : {}) };
    this.emitProgress();
    try {
      const index = await buildCheckoutIndex(this.co, {
        pause: async () => {
          if (this.closed) throw new Closed();
          this.emitProgress();
          await this.pause();
          if (this.closed) throw new Closed();
        },
        onProgress: (done, total) => {
          this.progress = { ...this.progress, done, total };
        },
      });
      if (this.closed) return false;
      this.current = index;
      this.progress = { ...this.progress, builtAt: new Date().toISOString() };
      return true;
    } catch (err) {
      if (!(err instanceof Closed)) this.log(err);
      return false;
    }
  }

  private emitProgress(): void {
    const { state, done, total, builtAt } = this.progress;
    this.emit({ type: "index", state, done, total, ...(builtAt !== undefined ? { builtAt } : {}) });
  }

  private emit(e: EventDto): void {
    for (const fn of this.listeners) {
      try {
        fn(e);
      } catch (err) {
        this.log(err);
      }
    }
  }

  /**
   * Watches every directory below the root with its own non-recursive watcher (a directory watch
   * reports its children by name, so a file replaced by another keeps being seen; one inotify watch per
   * directory). Symlinked directories are not followed, and nothing outside the checkout is watched.
   */
  private watchRoot(root: RootKind): void {
    const abs = rootDir(this.co, root);
    if (!this.co.fs.isDir(abs)) return; // missing, or pointing out of the checkout
    try {
      this.watchTree(fs.realpathSync.native(abs), root, false); // the root itself may point elsewhere within
    } catch (err) {
      this.log(err);
    }
  }

  /** Watches `abs` and every real directory below it; with `report`, each file found is a change. */
  private watchTree(abs: string, rel: RelPath, report: boolean): void {
    if (this.closed) return;
    let ino: number;
    try {
      const st = fs.lstatSync(abs);
      if (!st.isDirectory()) return;
      ino = st.ino;
    } catch {
      return;
    }
    const known = this.watchers.get(abs);
    if (known !== undefined) {
      if (known.ino === ino) return;
      this.unwatchTree(abs); // replaced by another directory of the same name
    }
    try {
      const w = fs.watch(abs, (_event, name) => this.onWatchEvent(abs, rel, name));
      w.on("error", (err) => {
        if (fs.existsSync(abs)) this.log(err);
        this.unwatchTree(abs);
      });
      this.watchers.set(abs, { w, rel, ino });
    } catch (err) {
      this.log(err);
      return;
    }
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(abs, { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of entries) {
      if (isTempName(e.name)) continue;
      if (e.isDirectory()) this.watchTree(`${abs}/${e.name}`, `${rel}/${e.name}`, report);
      else if (report) this.changed(`${rel}/${e.name}`);
    }
  }

  /** Stops watching `abs` and every directory below it. */
  private unwatchTree(abs: string): void {
    for (const [dir, { w }] of this.watchers) {
      if (dir === abs || dir.startsWith(`${abs}/`)) {
        w.close();
        this.watchers.delete(dir);
      }
    }
  }

  private onWatchEvent(dirAbs: string, dirRel: RelPath, name: string | Buffer | null): void {
    if (this.closed) return;
    // A watched directory that is gone (or replaced) reports itself by its own name: drop it; its
    // parent reports the change.
    const own = this.watchers.get(dirAbs);
    if (own === undefined) return;
    let ino: number | undefined;
    try {
      ino = fs.lstatSync(dirAbs).ino;
    } catch {
      // gone
    }
    if (ino !== own.ino) {
      this.unwatchTree(dirAbs);
      return;
    }
    if (name === null) {
      this.changed(dirRel);
      return;
    }
    const base = String(name);
    if (isTempName(base)) return;
    const abs = `${dirAbs}/${base}`;
    const rel = `${dirRel}/${base}`;
    let isDir = false;
    try {
      isDir = fs.lstatSync(abs).isDirectory();
    } catch {
      // gone
    }
    if (isDir) this.watchTree(abs, rel, true);
    else this.unwatchTree(abs);
    this.changed(rel);
  }

  /**
   * Collects a change; `debounceMs` after the last one (at most 10 × debounceMs after the first)
   * the collected files go out in one `changed` event and one rebuild starts.
   */
  private changed(rel: RelPath): void {
    if (this.closed || isTempName(rel)) return;
    // The watcher's report of an own write, the file still as the API left it, is no new change.
    const o = this.own.get(rel);
    if (o === undefined || this.signature(rel) !== o.sig) this.changes++;
    const now = Date.now();
    if (this.pending.size === 0) this.firstPendingAt = now;
    this.pending.add(rel);
    clearTimeout(this.timer);
    const wait = Math.max(0, Math.min(this.debounceMs, this.firstPendingAt + 10 * this.debounceMs - now));
    this.timer = setTimeout(() => this.flush(), wait);
  }

  private flush(): void {
    const now = Date.now();
    const files = [...this.pending].sort().filter((rel) => {
      const o = this.own.get(rel);
      if (o === undefined) return true;
      this.own.delete(rel);
      return now - o.at > OWN_WRITE_MS || this.signature(rel) !== o.sig;
    });
    for (const [rel, o] of this.own) if (now - o.at > OWN_WRITE_MS) this.own.delete(rel);
    this.pending = new Set();
    if (this.closed || files.length === 0) return;
    this.emit({ type: "changed", files });
    void this.rebuild();
  }
}
