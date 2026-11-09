// A value computed from the checkout in the background, lazily and per change generation (the
// duplication report and the probe index, state.ts). Nothing is computed until someone asks
// (request / fresh) after a change; a background request waits `debounceMs` after the last change
// (editing in bursts computes once), a waiter (fresh) starts it as soon as the host is ready. A
// change while it runs abandons the run (Superseded at the next pause) and the next one follows.
// A result is only ever current for the generation at which it started.

export interface LazyHost {
  generation(): number;
  /** when the last change was seen (ms since epoch; 0: none) */
  lastChangeAt(): number;
  /** whether a run may start now (e.g. the index is built and current); urgent: someone waits (fresh) */
  ready(urgent: boolean): boolean;
  closed(): boolean;
  /** the yield between batches of work */
  pause(): Promise<void>;
  log(err: unknown): void;
  /** a run completed (ready) or failed */
  done(state: "ready" | "failed", generation: number): void;
}

class Superseded extends Error {}
class Closed extends Error {}

export class Lazy<T> {
  private value: { v: T; generation: number } | undefined;
  private running = false;
  private wanted = false;
  private failedAt: number | undefined;
  private failure = "";
  private timer: NodeJS.Timeout | undefined;
  private readonly waiters = new Set<() => void>();

  constructor(
    private readonly compute: (pause: () => Promise<void>) => Promise<T>,
    private readonly host: LazyHost,
    private readonly debounceMs: number,
  ) {}

  /** The value of the current generation, if computed. */
  current(): T | undefined {
    return this.value !== undefined && this.value.generation === this.host.generation() ? this.value.v : undefined;
  }

  /** The latest value, of whatever generation, and whether it is of the current one. */
  latest(): { value: T; stale: boolean } | undefined {
    return this.value === undefined ? undefined : { value: this.value.v, stale: this.value.generation !== this.host.generation() };
  }

  /** A run is going on or will start (requested, not yet current). */
  pending(): boolean {
    return this.running || ((this.wanted || this.waiters.size > 0) && this.current() === undefined && this.failedAt !== this.host.generation());
  }

  /** The last run for the current generation failed. */
  failed(): boolean {
    return this.failedAt === this.host.generation();
  }

  /** Why the last run for the current generation failed (undefined: it did not). */
  failureReason(): string | undefined {
    return this.failed() ? this.failure : undefined;
  }

  /** Asks for the value of the current generation, in the background. */
  request(): void {
    if (this.current() !== undefined) return;
    this.wanted = true;
    this.schedule();
  }

  /**
   * The value of the current generation, computed now if need be; undefined after `timeoutMs` or a
   * failure (then failed() and failureReason() tell). A failure of an earlier run is not final for a
   * waiter: it tries again (a background request does not, until the next change).
   */
  fresh(timeoutMs: number): Promise<T | undefined> {
    const now = this.current();
    if (now !== undefined || this.host.closed()) return Promise.resolve(now);
    if (this.failed() && !this.running) this.failedAt = undefined;
    return new Promise((resolve) => {
      const check = () => {
        const v = this.current();
        if (v === undefined && !this.failed() && !this.host.closed()) return;
        finish(v);
      };
      const finish = (v: T | undefined) => {
        clearTimeout(timer);
        this.waiters.delete(check);
        resolve(v);
      };
      const timer = setTimeout(() => finish(undefined), timeoutMs);
      this.waiters.add(check);
      this.schedule();
    });
  }

  /** The checkout changed: a background request only counts until the next change. */
  changed(): void {
    this.wanted = false;
    if (this.waiters.size > 0) this.schedule();
  }

  /** The host may have become ready (e.g. an index build finished). */
  kick(): void {
    this.schedule();
  }

  close(): void {
    clearTimeout(this.timer);
    for (const w of [...this.waiters]) w();
  }

  private schedule(): void {
    if (this.host.closed() || this.running) return;
    if (!this.wanted && this.waiters.size === 0) return;
    if (this.current() !== undefined || this.failedAt === this.host.generation()) return;
    if (!this.host.ready(this.waiters.size > 0)) return; // kick() comes back
    const wait = this.waiters.size > 0 ? 0 : this.host.lastChangeAt() + this.debounceMs - Date.now();
    clearTimeout(this.timer);
    this.timer = undefined;
    if (wait > 0) {
      this.timer = setTimeout(() => this.schedule(), wait);
      this.timer.unref?.();
      return;
    }
    void this.run();
  }

  private async run(): Promise<void> {
    this.running = true;
    const generation = this.host.generation();
    const pause = async () => {
      if (this.host.closed()) throw new Closed();
      await this.host.pause();
      if (this.host.closed()) throw new Closed();
      if (this.host.generation() !== generation) throw new Superseded();
    };
    try {
      const v = await this.compute(pause);
      if (!this.host.closed() && this.host.generation() === generation) {
        this.value = { v, generation };
        this.wanted = false;
        this.host.done("ready", generation);
      }
    } catch (err) {
      if (!(err instanceof Closed || err instanceof Superseded)) {
        this.failedAt = generation;
        this.failure = err instanceof Error ? err.message : String(err);
        this.host.log(err);
        this.host.done("failed", generation);
      }
    } finally {
      this.running = false;
    }
    for (const w of [...this.waiters]) w();
    this.schedule();
  }
}
