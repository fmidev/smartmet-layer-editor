import { afterEach, describe, expect, it } from "vitest";
import { existsSync, mkdtempSync, readdirSync, rmSync, utimesSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Limiter, ThumbnailCache, thumbnailDir } from "../src/thumbnails.js";

const dirs: string[] = [];
const tmp = () => { const d = mkdtempSync(join(tmpdir(), "thumbs-")); dirs.push(d); return d; };
afterEach(() => { for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); });

const F = "dali/customers/press/products/a.json";
const at = (iso: string) => new Date(iso);
const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 1, 2, 3]);

describe("thumbnail cache", () => {
  it("a stored PNG is a hit; a changed file is a miss", () => {
    const c = new ThumbnailCache(tmp());
    const t = at("2026-11-20T15:37:00Z");
    c.putPng(c.key(F, "h1", t), PNG);
    expect(c.get(c.key(F, "h1", t))).toEqual({ png: PNG });
    expect(c.get(c.key(F, "h2", t))).toBeUndefined();
  });

  it("the current hour is part of the key", () => {
    let now = at("2026-11-27T10:59:00Z").getTime();
    const c = new ThumbnailCache(tmp(), () => now);
    const before = c.key(F, "h", undefined);
    now = at("2026-11-27T11:00:00Z").getTime();
    expect(c.key(F, "h", undefined)).not.toBe(before);
    expect(c.key(F, "h", at("2026-11-27T10:05:00Z"))).toBe(c.key(F, "h", at("2026-11-27T10:55:00Z")));
  });

  it("a failure is remembered for 5 minutes", () => {
    let now = at("2026-11-27T10:00:00Z").getTime();
    const c = new ThumbnailCache(tmp(), () => now);
    const k = c.key(F, "h", at("2026-11-20T15:00:00Z"));
    const error = { error: "server" as const, status: 400, text: "No data available for producer 'x'" };
    c.putError(k, error);
    now += 4 * 60_000;
    expect(c.get(k)).toEqual({ error });
    now += 2 * 60_000;
    expect(c.get(k)).toBeUndefined();
  });

  it("prune removes files older than the age", () => {
    const d = tmp();
    const c = new ThumbnailCache(d);
    const old = c.key(F, "old", at("2026-01-01T00:00:00Z")), fresh = c.key(F, "new", at("2026-01-01T00:00:00Z"));
    c.putPng(old, PNG);
    c.putPng(fresh, PNG);
    const eightDays = (Date.now() - 8 * 86_400_000) / 1000;
    utimesSync(join(d, `${old}.png`), eightDays, eightDays);
    c.prune(7 * 86_400_000);
    expect(readdirSync(d)).toEqual([`${fresh}.png`]);
  });

  it("thumbnailDir follows XDG_CACHE_HOME", () => {
    expect(thumbnailDir({ XDG_CACHE_HOME: "/c" })).toBe("/c/smartmet-layer-editor/thumbnails");
    expect(thumbnailDir({ HOME: "/home/u" })).toMatch(/\.cache\/smartmet-layer-editor\/thumbnails$/);
  });

  it("a missing directory is created on the first write", () => {
    const d = join(tmp(), "a", "b");
    const c = new ThumbnailCache(d);
    c.putPng(c.key(F, "h", undefined), PNG);
    expect(existsSync(d)).toBe(true);
  });
});

describe("render limiter", () => {
  it("the limiter runs at most 3", async () => {
    const lim = new Limiter(3);
    let running = 0, peak = 0;
    const started: number[] = [];
    const releases: (() => void)[] = [];
    const jobs = Array.from({ length: 10 }, (_, i) => lim.run(async () => {
      started.push(i);
      running++; peak = Math.max(peak, running);
      await new Promise<void>((r) => releases.push(r));
      running--;
      return i;
    }));
    // release one at a time until all have run
    for (let n = 0; n < 10; n++) {
      await new Promise((r) => setTimeout(r, 0));
      releases.shift()!();
    }
    expect(await Promise.all(jobs)).toEqual([0, 1, 2, 3, 4, 5, 6, 7, 8, 9]);
    expect(peak).toBe(3);
    expect(started).toEqual([0, 1, 2, 3, 4, 5, 6, 7, 8, 9]);
  });

  it("a failing job frees its place", async () => {
    const lim = new Limiter(1);
    await expect(lim.run(async () => { throw new Error("x"); })).rejects.toThrow("x");
    expect(await lim.run(async () => 7)).toBe(7);
  });
});
