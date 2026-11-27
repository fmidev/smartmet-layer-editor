// Thumbnails of press products for the product browser: PNGs rendered by the SmartMet server, kept on disk by
// file, the file's hash and the forecast hour, and a limiter that keeps the renders running upstream few.

import { createHash } from "node:crypto";
import { mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import type { PreviewErrorDto } from "./dto.js";

/** How long a failed render is answered from the cache before it is tried again. */
export const ERROR_TTL_MS = 5 * 60_000;
const HOUR_MS = 3_600_000;

/** $XDG_CACHE_HOME/smartmet-layer-editor/thumbnails, else ~/.cache/smartmet-layer-editor/thumbnails. */
export function thumbnailDir(env: NodeJS.ProcessEnv): string {
  const base = env.XDG_CACHE_HOME !== undefined && env.XDG_CACHE_HOME !== "" ? env.XDG_CACHE_HOME : join(env.HOME ?? homedir(), ".cache");
  return join(base, "smartmet-layer-editor", "thumbnails");
}

export type Thumbnail = { png: Buffer } | { error: PreviewErrorDto };

export class ThumbnailCache {
  constructor(private readonly dir: string, private readonly now: () => number = Date.now) {}

  /** The key of a product version at a time (absent: now), rounded down to the hour. */
  key(file: string, hash: string, time: Date | undefined): string {
    const ms = time !== undefined ? time.getTime() : this.now();
    const hour = new Date(Math.floor(ms / HOUR_MS) * HOUR_MS).toISOString();
    return createHash("sha256").update(`${file}\n${hash}\n${hour}`).digest("hex");
  }

  get(key: string): Thumbnail | undefined {
    try { return { png: readFileSync(join(this.dir, `${key}.png`)) }; } catch { /* not stored */ }
    try {
      const e = JSON.parse(readFileSync(join(this.dir, `${key}.error.json`), "utf8")) as { at: number; error: PreviewErrorDto };
      if (this.now() - e.at < ERROR_TTL_MS) return { error: e.error };
    } catch { /* not stored or unreadable */ }
    return undefined;
  }

  putPng(key: string, png: Buffer): void {
    mkdirSync(this.dir, { recursive: true });
    writeFileSync(join(this.dir, `${key}.png`), png);
    rmSync(join(this.dir, `${key}.error.json`), { force: true });
  }

  putError(key: string, error: PreviewErrorDto): void {
    mkdirSync(this.dir, { recursive: true });
    writeFileSync(join(this.dir, `${key}.error.json`), JSON.stringify({ at: this.now(), error }));
  }

  /** Removes the cached files not written within maxAgeMs. */
  prune(maxAgeMs: number): void {
    let names: string[];
    try { names = readdirSync(this.dir); } catch { return; }
    const limit = Date.now() - maxAgeMs;
    for (const n of names) {
      const p = join(this.dir, n);
      try { if (statSync(p).mtimeMs < limit) rmSync(p, { force: true }); } catch { /* gone meanwhile */ }
    }
  }
}

/** Runs at most `max` jobs at a time, the others in the order they came. */
export class Limiter {
  private running = 0;
  private readonly waiting: (() => void)[] = [];
  constructor(private readonly max: number) {}

  async run<T>(fn: () => Promise<T>): Promise<T> {
    if (this.running >= this.max) await new Promise<void>((r) => this.waiting.push(r));
    this.running++;
    try {
      return await fn();
    } finally {
      this.running--;
      this.waiting.shift()?.();
    }
  }
}
