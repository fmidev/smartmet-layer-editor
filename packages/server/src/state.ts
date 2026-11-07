// The server's view of the checkout over time: the checkout index (built in the background,
// rebuilt after changes) and a file watcher that reports changes to subscribers.
import * as fs from "node:fs";
import { buildCheckoutIndex, rootDir, type Checkout, type CheckoutIndex, type RootKind } from "@tessera/core";
import type { EventDto, RelPath, StatusDto } from "./dto.js";

export interface CheckoutStateOptions {
  watch: boolean;
  /** how long changes collect before one `changed` event and one rebuild (default 300 ms) */
  debounceMs?: number;
  /** passed to buildCheckoutIndex; default: yield to the event loop (setImmediate) */
  pause?: () => Promise<void>;
  /** where errors of the watcher and the index build are reported (default console.error) */
  log?: (err: unknown) => void;
}

const yieldToEventLoop = () => new Promise<void>((r) => setImmediate(r));

/** Editor temp files (".x.swp", "x~") change often and are never configuration. */
const isTempName = (rel: string) => {
  const base = rel.slice(rel.lastIndexOf("/") + 1);
  return base.startsWith(".") || base.endsWith("~");
};

class Closed extends Error {}

export class CheckoutState {
  private readonly debounceMs: number;
  private readonly pause: () => Promise<void>;
  private readonly log: (err: unknown) => void;
  private readonly listeners = new Set<(e: EventDto) => void>();
  private readonly watchers: fs.FSWatcher[] = [];
  private current: CheckoutIndex | undefined;
  private progress: StatusDto["index"] = { state: "building", done: 0, total: 0 };
  private building = false;
  private dirty = false;
  private closed = false;
  private pending = new Set<RelPath>();
  private timer: NodeJS.Timeout | undefined;
  private firstPendingAt = 0;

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
    for (const w of this.watchers) w.close();
    this.watchers.length = 0;
    clearTimeout(this.timer);
    this.listeners.clear();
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

  /** Rebuilds the index; during a build, marks it dirty so exactly one more build follows. */
  async rebuild(): Promise<void> {
    if (this.closed) return;
    if (this.building) {
      this.dirty = true;
      return;
    }
    this.building = true;
    try {
      do {
        this.dirty = false;
        await this.buildOnce();
      } while (this.dirty && !this.closed);
    } finally {
      this.building = false;
    }
    if (this.closed) return;
    this.progress = { ...this.progress, state: "ready" };
    this.emitProgress();
  }

  private async buildOnce(): Promise<void> {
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
      if (this.closed) return;
      this.current = index;
      this.progress = { ...this.progress, builtAt: new Date().toISOString() };
    } catch (err) {
      if (!(err instanceof Closed)) this.log(err);
    }
  }

  private emitProgress(): void {
    const { state, done, total } = this.progress;
    this.emit({ type: "index", state, done, total });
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

  private watchRoot(root: RootKind): void {
    try {
      const w = fs.watch(rootDir(this.co, root), { recursive: true }, (_event, name) => {
        this.changed(name ? `${root}/${name.replaceAll("\\", "/")}` : root);
      });
      w.on("error", (err) => this.log(err));
      this.watchers.push(w);
    } catch (err) {
      this.log(err);
    }
  }

  /**
   * Collects a change; `debounceMs` after the last one (at most 10 × debounceMs after the first)
   * the collected files go out in one `changed` event and one rebuild starts.
   */
  private changed(rel: RelPath): void {
    if (this.closed || isTempName(rel)) return;
    const now = Date.now();
    if (this.pending.size === 0) this.firstPendingAt = now;
    this.pending.add(rel);
    clearTimeout(this.timer);
    const wait = Math.max(0, Math.min(this.debounceMs, this.firstPendingAt + 10 * this.debounceMs - now));
    this.timer = setTimeout(() => this.flush(), wait);
  }

  private flush(): void {
    const files = [...this.pending].sort();
    this.pending = new Set();
    if (this.closed || files.length === 0) return;
    this.emit({ type: "changed", files });
    void this.rebuild();
  }
}
