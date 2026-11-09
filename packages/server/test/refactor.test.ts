// Suggestions, the duplication report and the refactoring routes (preview, apply, server check).
import Fastify, { type FastifyInstance } from "fastify";
import * as fs from "node:fs";
import type { AddressInfo } from "node:net";
import * as path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { openCheckout } from "@smartmet-layer-editor/core";
import { createApp } from "../src/app.js";
import { confinedFs } from "../src/confine.js";
import type { DuplicatesDto, EventDto, RefactorCheckEvent, RefactorPreviewDto, SuggestionsDto } from "../src/dto.js";
import { parseCapabilities } from "../src/capabilities.js";
import type { RefactorOptions } from "../src/refactor.js";
import { newToken } from "../src/security.js";
import { SmartmetManager } from "../src/smartmetd.js";
import type { CheckoutState } from "../src/state.js";
import { Editor, sha256 } from "../src/write.js";
import { writeFixture } from "./fixture.js";

const token = newToken();
const SHARED = {
  layer_type: "map",
  map: { lines: true, borders: true, minarea: 10, resolution: "50m", where: "featurecla = 'Land' and scalerank < 3" },
  attributes: { stroke: "#000", "stroke-width": "0.5px", fill: "none", "stroke-opacity": "0.8", "fill-opacity": "0.2" },
};
const product = (title: string, producer: string, qid = true) => ({
  title,
  abstract: "Forecast",
  views: [{ layers: [{ ...(qid ? { qid: "t" } : {}), layer_type: "isoband", parameter: "Temperature", producer }, SHARED] }],
});
const pretty = (v: unknown) => JSON.stringify(v, null, 2) + "\n";
const FMI = "wms/customers/fmi";
const A = `${FMI}/products/r/a.json`;
const B = `${FMI}/products/r/b.json`;
const C = `${FMI}/products/r/c.json`;
const N1 = `${FMI}/products/n/n1.json`;
const N2 = `${FMI}/products/n/n2.json`;
const MAP = `${FMI}/layers/map.json`;

interface Ctx {
  fx: ReturnType<typeof writeFixture>;
  app: FastifyInstance;
  state: CheckoutState;
  base: string;
  events: EventDto[];
  read(rel: string): string | undefined;
  get(p: string): Promise<{ status: number; body: any }>;
  post(p: string, body: unknown): Promise<{ status: number; body: any }>;
}
const open: Ctx[] = [];
const upstreams: FastifyInstance[] = [];

afterEach(async () => {
  for (const c of open.splice(0)) {
    await c.app.close();
    c.fx.cleanup();
  }
  for (const u of upstreams.splice(0)) await u.close();
});

async function setup(o: { smartmet?: SmartmetManager; refactor?: RefactorOptions; pause?: () => Promise<void>; debounceMs?: number; watch?: boolean; extra?: (fx: ReturnType<typeof writeFixture>) => void } = {}): Promise<Ctx> {
  const fx = writeFixture();
  o.extra?.(fx);
  fx.write(MAP, pretty(SHARED));
  fx.write(A, pretty(product("A", "ecmwf")));
  fx.write(B, pretty(product("B", "hirlam")));
  fx.write(C, pretty(product("C", "gfs")));
  fx.write(N1, pretty(product("N1", "ecmwf", false)));
  fx.write(N2, pretty(product("N2", "hirlam", false)));
  let port = 0;
  const { app, state } = await createApp({
    conf: fx.conf,
    token,
    port: () => port,
    watch: o.watch ?? false,
    log: () => {},
    ...(o.smartmet !== undefined ? { smartmet: o.smartmet } : {}),
    ...(o.refactor !== undefined ? { refactor: o.refactor } : {}),
    ...(o.pause !== undefined ? { pause: o.pause } : {}),
    analysisDebounceMs: o.debounceMs ?? 0,
  });
  await app.listen({ host: "127.0.0.1", port: 0 });
  port = (app.server.address() as AddressInfo).port;
  const base = `http://127.0.0.1:${port}`;
  const events: EventDto[] = [];
  state.subscribe((e) => events.push(e));
  const json = async (r: Response) => {
    const text = await r.text();
    expect(text).not.toContain(fx.conf); // never an absolute path
    return { status: r.status, body: text === "" ? undefined : JSON.parse(text) };
  };
  const ctx: Ctx = {
    fx,
    app,
    state,
    base,
    events,
    read: (rel) => (fs.existsSync(path.join(fx.conf, rel)) ? fs.readFileSync(path.join(fx.conf, rel), "utf8") : undefined),
    get: async (p) => json(await fetch(`${base}${p}`, { headers: { authorization: `Bearer ${token}` } })),
    post: async (p, body) =>
      json(await fetch(`${base}${p}`, { method: "POST", headers: { authorization: `Bearer ${token}`, "content-type": "application/json" }, body: JSON.stringify(body) })),
  };
  open.push(ctx);
  return ctx;
}

async function until<T>(f: () => Promise<T | undefined>, ms = 10_000): Promise<T> {
  const end = Date.now() + ms;
  for (;;) {
    const v = await f();
    if (v !== undefined) return v;
    if (Date.now() > end) throw new Error("timeout");
    await new Promise((r) => setTimeout(r, 20));
  }
}

/** The report once the analysis of the current state is done. */
const analysed = (c: Ctx) =>
  until(async () => {
    const r = await c.get("/api/duplicates");
    return r.body.indexing === false && r.body.stale === undefined && c.state.report.current() !== undefined ? (r.body as DuplicatesDto) : undefined;
  });

const snapshot = (c: Ctx) => {
  const out: Record<string, string> = {};
  const walk = (d: string) => {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      const p = path.join(d, e.name);
      if (e.isDirectory()) walk(p);
      else out[path.relative(c.fx.conf, p)] = sha256(fs.readFileSync(p));
    }
  };
  walk(c.fx.conf);
  return out;
};

describe("duplication report size", () => {
  it("limit, totals, capped display lists with intact refactor requests", async () => {
    const c = await setup({ extra: (fx) => { for (let i = 0; i < 60; i++) fx.write(`${FMI}/layers/dup/d${String(i).padStart(2, "0")}.json`, pretty(SHARED)); } });
    const report = await analysed(c);
    expect(report.limit).toBe(100);
    expect(report.totals.files).toBe(report.files.length);
    const g = report.files[0];
    expect(g.files.length).toBe(50);
    expect(g.more).toBeGreaterThanOrEqual(10);
    expect((g.refactor.args as { files: string[] }).files.length).toBe(50 + g.more!);
    expect((g.refactor.args as { files: string[] }).files).toEqual(expect.arrayContaining(g.files));
    expect(g.files).toContain(g.keep);
    const lim = (await c.get("/api/duplicates?limit=0")).body as DuplicatesDto;
    expect(lim.files).toEqual([]);
    expect(lim.totals).toEqual(report.totals);
    expect(lim.limit).toBe(0);
    expect(((await c.get("/api/duplicates?limit=999999")).body as DuplicatesDto).limit).toBe(2000);
    expect(((await c.get("/api/duplicates?limit=abc")).body as DuplicatesDto).limit).toBe(100);
    expect(((await c.get("/api/duplicates?limit=1&ranked=1")).body as DuplicatesDto).ranked!.every((r) => r.index === 0)).toBe(true);
  });
});

describe("suggestions and report", () => {
  it("report while indexing", async () => {
    let release!: () => void;
    let gate = new Promise<void>((r) => (release = r));
    const c = await setup({ pause: () => gate });
    // the index build is held at its first pause: nothing yet, indexing
    const first = await c.get("/api/duplicates");
    expect(first.status).toBe(200);
    expect(first.body).toMatchObject({ indexing: true, files: [], blocks: [], variants: [] });
    expect(first.body.updating).toBeUndefined();
    gate = Promise.resolve();
    release();
    const report = await analysed(c);
    expect(report.indexing).toBe(false);
    expect(report.files.map((g) => g.files)).toEqual([[`${FMI}/layers/isobands/t-copy.json`, `${FMI}/layers/isobands/t.json`]]);
    expect(report.files[0].refactor).toEqual({ kind: "consolidate", args: { files: report.files[0].files, keep: report.files[0].keep } });
    const block = report.blocks.find((b) => b.existingInclude === MAP);
    expect(block?.occurrences.map((o) => o.file)).toEqual(expect.arrayContaining([A, B, C]));
    expect(report.ranked).toBeUndefined();
    const full = (await c.get("/api/duplicates?ranked=1")).body as DuplicatesDto;
    expect(full.ranked!.length).toBe(full.files.length + full.blocks.length + full.variants.length);

    // after a write the previous report is served, marked updating and stale; so are suggestions
    let hold!: () => void;
    gate = new Promise<void>((r) => (hold = r));
    fs.writeFileSync(path.join(c.fx.conf, C), pretty(product("C2", "gfs")));
    c.state.noteWritten([C]);
    const during = await c.get("/api/duplicates");
    expect(during.body).toMatchObject({ indexing: true, updating: true, stale: true });
    expect(during.body.files).toEqual(report.files);
    const sug = await c.get(`/api/suggestions?product=${encodeURIComponent(A)}`);
    expect(sug.body).toMatchObject({ indexing: true, stale: true });
    expect(sug.body.suggestions.length).toBeGreaterThan(0);
    expect(c.state.report.current()).toBeUndefined(); // never used stale
    expect(c.state.probes.current()).toBeUndefined();
    gate = Promise.resolve();
    hold();
    await analysed(c);
  });

  it("analysis is lazy and debounced", async () => {
    const c = await setup({ debounceMs: 400 });
    await until(async () => (c.state.status().state === "ready" ? true : undefined));
    await new Promise((r) => setTimeout(r, 100));
    // nothing asked: nothing computed
    expect(c.events.filter((e) => e.type === "analysis")).toEqual([]);
    expect(c.state.report.latest()).toBeUndefined();
    // the first request computes at once (no change seen yet)
    await analysed(c);
    expect(c.events.filter((e) => e.type === "analysis")).toEqual([{ type: "analysis", what: "report", state: "ready", generation: 0 }]);
    // a change, then a request: the report is made 400 ms after the change, not before
    fs.writeFileSync(path.join(c.fx.conf, C), pretty(product("C2", "gfs")));
    const changedAt = Date.now();
    c.state.noteWritten([C]);
    c.events.length = 0;
    expect((await c.get("/api/duplicates")).body).toMatchObject({ indexing: true, stale: true });
    await analysed(c);
    const done = Date.now();
    expect(done - changedAt).toBeGreaterThanOrEqual(400);
    // a change nobody asks about is not analysed
    c.events.length = 0;
    c.state.noteWritten([C]);
    await new Promise((r) => setTimeout(r, 700));
    expect(c.events.filter((e) => e.type === "analysis")).toEqual([]);
  });

  it("suggestions peek never starts an analysis", async () => {
    const c = await setup();
    await until(async () => (c.state.status().state === "ready" ? true : undefined));
    const url = `/api/suggestions?product=${encodeURIComponent(A)}&peek=1`;
    expect((await c.get(url)).body).toEqual({ suggestions: [], indexing: false, unanalysed: true });
    await new Promise((r) => setTimeout(r, 100));
    expect(c.events.filter((e) => e.type === "analysis")).toEqual([]);
    expect(c.state.report.latest()).toBeUndefined();
    await analysed(c);
    const fresh = (await c.get(url)).body as SuggestionsDto;
    expect(fresh.suggestions.length).toBeGreaterThan(0);
    expect(fresh.unanalysed).toBeUndefined();
    // after a change: the previous suggestions, stale, and still no new analysis
    fs.writeFileSync(path.join(c.fx.conf, C), pretty(product("C2", "gfs")));
    c.state.noteWritten([C]);
    c.events.length = 0;
    expect((await c.get(url)).body).toMatchObject({ indexing: false, stale: true });
    await new Promise((r) => setTimeout(r, 100));
    expect(c.events.filter((e) => e.type === "analysis")).toEqual([]);
    expect(c.state.report.pending()).toBe(false);
  });

  it("suggestions of a product carry their refactoring", async () => {
    const c = await setup();
    await analysed(c);
    const r = await c.get(`/api/suggestions?product=${encodeURIComponent(A)}`);
    expect(r.status).toBe(200);
    const s = r.body as SuggestionsDto;
    expect(s.indexing).toBe(false);
    const use = s.suggestions.find((x) => x.kind === "use-include");
    expect(use).toMatchObject({ target: { path: ["views", 0, "layers", 1], include: MAP, name: "map.json" } });
    expect(use?.refactor).toEqual({ kind: "use-include", args: { product: A, path: ["views", 0, "layers", 1], include: MAP } });
    expect((await c.get(`/api/suggestions?product=${encodeURIComponent("../x.json")}`)).status).toBe(400);
    expect((await c.get(`/api/suggestions?product=${encodeURIComponent(MAP)}`)).status).toBe(404);
  });
});

describe("preview and apply", () => {
  it("preview returns diff and proof", async () => {
    const c = await setup();
    await analysed(c);
    const r = await c.post("/api/refactor/preview", { kind: "use-include", args: { product: A, path: ["views", 0, "layers", 1], include: MAP } });
    expect(r.status).toBe(200);
    const p = r.body as RefactorPreviewDto;
    expect(p.planId).toMatch(/^[\w-]{16}$/);
    expect(p.kind).toBe("use-include");
    expect(p.diff).toHaveLength(1);
    expect(p.diff[0].file).toBe(A);
    expect(p.diff[0].old).toBe(c.read(A));
    expect(p.diff[0].new).toContain('"json:map.json"');
    expect(p.proof).toEqual({ ok: true, checked: 1, differences: [] });
    expect(p.baseHashes).toEqual({ [A]: sha256(fs.readFileSync(path.join(c.fx.conf, A))) });

    // creates and deletes appear in the diff
    const x = await c.post("/api/refactor/preview", {
      kind: "extract-include",
      args: { occurrences: [A, B, C].map((file) => ({ file, path: ["views", 0, "layers", 1] })), newFile: `${FMI}/layers/shared2.json` },
    });
    expect(x.status).toBe(200);
    const created = (x.body as RefactorPreviewDto).diff.find((d) => d.file === `${FMI}/layers/shared2.json`);
    expect(created?.old).toBeUndefined();
    expect(JSON.parse(created!.new!)).toEqual(SHARED);
    expect((x.body as RefactorPreviewDto).baseHashes[`${FMI}/layers/shared2.json`]).toBe("");
    const m = await c.post("/api/refactor/preview", { kind: "merge-variants", args: { products: [A, B] } });
    expect(m.status).toBe(200);
    const deleted = (m.body as RefactorPreviewDto).diff.find((d) => d.file === B);
    expect(deleted).toEqual({ file: B, old: c.read(B) });
    expect((m.body as RefactorPreviewDto).proof.ok).toBe(true);

    // bad and refused requests
    expect((await c.post("/api/refactor/preview", { kind: "nope", args: {} })).status).toBe(400);
    expect((await c.post("/api/refactor/preview", { kind: "use-include", args: { product: "/etc/passwd", path: [], include: MAP } })).status).toBe(400);
    expect((await c.post("/api/refactor/preview", { kind: "extract-include", args: { occurrences: [{ file: A, path: ["title"] }], newFile: `${FMI}/layers/x.css` } })).status).toBe(400);
    const refused = await c.post("/api/refactor/preview", { kind: "use-include", args: { product: A, path: ["views", 0, "layers", 0], include: MAP } });
    expect(refused.status).toBe(422);
    expect(refused.body.error).toBe("refused");
  });

  it("apply writes batch and undo restores all", async () => {
    const c = await setup();
    await analysed(c);
    const before = snapshot(c);
    const m = (await c.post("/api/refactor/preview", { kind: "merge-variants", args: { products: [A, B, C] } })).body as RefactorPreviewDto;
    expect(m.proof.ok).toBe(true);
    const r = await c.post("/api/refactor/apply", { planId: m.planId });
    expect(r.status).toBe(200);
    expect(r.body.serverCheck).toEqual({ status: "skipped", reason: "no SmartMet Server is running" });
    // merged into a new product file; the three are deleted
    const merged = `${FMI}/products/r/r-variants.json`;
    expect(m.diff.map((d) => [d.file, d.old !== undefined, d.new !== undefined])).toEqual([
      [merged, false, true],
      [A, true, false],
      [B, true, false],
      [C, true, false],
    ]);
    expect([A, B, C].map(c.read)).toEqual([undefined, undefined, undefined]);
    expect(JSON.parse(c.read(merged)!).variants).toHaveLength(3);
    expect(r.body.files.map((f: { file: string }) => f.file).sort()).toEqual([A, B, C, merged]);
    const history = (await c.get("/api/history")).body;
    expect(history.undo[0]).toMatchObject({ id: r.body.undoId, label: m.title });
    // the plan is used up
    expect((await c.post("/api/refactor/apply", { planId: m.planId })).status).toBe(404);

    const u = await c.post("/api/undo", { id: r.body.undoId });
    expect(u.status).toBe(200);
    expect(snapshot(c)).toEqual(before);
    const rd = await c.post("/api/redo", { id: r.body.undoId });
    expect(rd.status).toBe(200);
    expect(c.read(B)).toBeUndefined();
    await c.post("/api/undo", {});
    expect(snapshot(c)).toEqual(before);

    // a create: extract-include, undone
    await analysed(c);
    const x = (await c.post("/api/refactor/preview", {
      kind: "extract-include",
      args: { occurrences: [A, B].map((file) => ({ file, path: ["views", 0, "layers", 1] })), newFile: `${FMI}/layers/shared2.json` },
    })).body as RefactorPreviewDto;
    expect(x.proof.ok).toBe(true);
    const ax = await c.post("/api/refactor/apply", { planId: x.planId });
    expect(ax.status).toBe(200);
    expect(JSON.parse(c.read(`${FMI}/layers/shared2.json`)!)).toEqual(SHARED);
    expect(c.read(A)).toContain("json:shared2.json");
    await c.post("/api/undo", { id: ax.body.undoId });
    expect(snapshot(c)).toEqual(before);
  });

  it("stale plan conflict", async () => {
    const c = await setup();
    await analysed(c);
    const p = (await c.post("/api/refactor/preview", { kind: "merge-variants", args: { products: [A, B] } })).body as RefactorPreviewDto;
    // a file of the plan changes after the preview (e.g. another editor)
    const changed = pretty({ ...product("B", "hirlam"), abstract: "Changed" });
    fs.writeFileSync(path.join(c.fx.conf, B), changed);
    const r = await c.post("/api/refactor/apply", { planId: p.planId });
    expect(r.status).toBe(409);
    expect(r.body).toMatchObject({ error: "conflict", file: B, currentHash: sha256(Buffer.from(changed)) });
    expect(c.read(B)).toBe(changed);
    expect(c.read(A)).toBeDefined();
    expect(c.read(`${FMI}/products/r/r-variants.json`)).toBeUndefined();
    expect((await c.post("/api/refactor/apply", { planId: "nope" })).status).toBe(404);
    expect((await c.post("/api/refactor/apply", {})).status).toBe(400);
  });

  it("stale plan: the same files would now be changed differently", async () => {
    const c = await setup();
    await analysed(c);
    const keep = `${FMI}/layers/isobands/t.json`;
    const copy = `${FMI}/layers/isobands/t-copy.json`;
    const p = (await c.post("/api/refactor/preview", { kind: "consolidate", args: { files: [copy, keep], keep } })).body as RefactorPreviewDto;
    expect(p.proof.ok).toBe(true);
    expect(p.diff.map((d) => d.file)).toEqual([copy]);
    // a new product starts using the copy: the base hashes still match, the plan does not
    const user = `${FMI}/products/uses-copy.json`;
    fs.writeFileSync(path.join(c.fx.conf, user), pretty({ title: "U", views: [{ layers: ["json:isobands/t-copy.json"] }] }));
    c.state.noteWritten([user]);
    const r = await c.post("/api/refactor/apply", { planId: p.planId });
    expect(r.status).toBe(409);
    expect(r.body).toMatchObject({ error: "stale" });
    expect(c.read(copy)).toBeDefined();
  });

  it("preview with a stale index waits for the analysis; apply after it", async () => {
    const c = await setup({ watch: true });
    await analysed(c);
    // a change just before the preview: the preview waits for the new probe index
    const gen = c.state.generation();
    c.state.noteWritten([C]);
    expect(c.state.probes.current()).toBeUndefined();
    const p = await c.post("/api/refactor/preview", { kind: "use-include", args: { product: A, path: ["views", 0, "layers", 1], include: MAP } });
    expect(p.status).toBe(200);
    expect(c.state.generation()).toBe(gen + 1);
    expect(c.events.some((e) => e.type === "analysis" && e.what === "probes" && e.generation === gen + 1)).toBe(true);
    // another change before the apply: apply waits too
    c.state.noteWritten([B]);
    const r = await c.post("/api/refactor/apply", { planId: p.body.planId });
    expect(r.status).toBe(200);
    expect(c.read(A)).toContain("json:map.json");
  });

  it("503 while the analysis cannot finish in time", async () => {
    let gate: Promise<void> = Promise.resolve();
    let release!: () => void;
    const c = await setup({ pause: () => gate, refactor: { analysisWaitMs: 100 } });
    await analysed(c);
    gate = new Promise<void>((r) => (release = r));
    c.state.noteWritten([C]);
    const p = await c.post("/api/refactor/preview", { kind: "use-include", args: { product: A, path: ["views", 0, "layers", 1], include: MAP } });
    expect(p.status).toBe(503);
    expect(p.body.error).toBe("analysis-updating");
    gate = Promise.resolve();
    release();
  });

  it("failed analysis answers 500 with its reason; the next request tries again", async () => {
    let fail = false;
    const c = await setup({
      pause: async () => {
        if (fail) throw new Error("disk on fire");
      },
    });
    await analysed(c);
    fail = true;
    c.state.noteWritten([C]);
    const req = { kind: "use-include", args: { product: A, path: ["views", 0, "layers", 1], include: MAP } };
    const p = await c.post("/api/refactor/preview", req);
    expect(p.status).toBe(500);
    expect(p.body).toMatchObject({ error: "analysis-failed" });
    expect(p.body.reason).toContain("disk on fire");
    fail = false;
    const again = await c.post("/api/refactor/preview", req);
    expect(again.status).toBe(200);
    expect(again.body.proof.ok).toBe(true);
  });

  it("preview refuses a create in a missing or symlinked directory", async () => {
    const c = await setup();
    await analysed(c);
    const occurrences = [A, B].map((file) => ({ file, path: ["views", 0, "layers", 1] }));
    const missing = await c.post("/api/refactor/preview", { kind: "extract-include", args: { occurrences, newFile: `${FMI}/layers/nodir/x.json` } });
    expect(missing.status).toBe(422);
    expect(missing.body.reason).toMatch(/directory/);
    fs.symlinkSync(path.join(c.fx.conf, `${FMI}/layers/isobands`), path.join(c.fx.conf, `${FMI}/layers/linked`));
    c.state.noteWritten([`${FMI}/layers/linked`]);
    const linked = await c.post("/api/refactor/preview", { kind: "extract-include", args: { occurrences, newFile: `${FMI}/layers/linked/x.json` } });
    expect(linked.status).toBe(422);
    // any symlink below the roots disables refactoring before the directory itself is looked at
    expect(linked.body.reason).toMatch(/^Refactoring is disabled: the checkout contains symlinks \(wms\/customers\/fmi\/layers\/linked\)/);
  });

  it("apply refused when proof fails", async () => {
    const c = await setup();
    await analysed(c);
    const before = snapshot(c);
    // the layers differ and have no qid: the merge must add one, which changes the output
    const p = await c.post("/api/refactor/preview", { kind: "merge-variants", args: { products: [N1, N2] } });
    expect(p.status).toBe(200);
    const pv = p.body as RefactorPreviewDto;
    expect(pv.proof.ok).toBe(false);
    expect(pv.proof.differences.length).toBeGreaterThan(0);
    expect(pv.proof.differences[0].product).toMatch(/^wms\//);
    const r = await c.post("/api/refactor/apply", { planId: pv.planId });
    expect(r.status).toBe(422);
    expect(r.body.error).toBe("proof-failed");
    expect(r.body.proof.ok).toBe(false);
    expect(snapshot(c)).toEqual(before);
    expect((await c.get("/api/history")).body.undo).toEqual([]);
  });
});

describe("writer: whole-file batches", () => {
  it("delete confined", async () => {
    const fx = writeFixture();
    try {
      const co = openCheckout(confinedFs(fx.conf), fx.conf);
      const written: string[][] = [];
      const ed = new Editor(co, { written: (f) => written.push(f), log: () => {} });
      const hashOf = (rel: string) => sha256(fs.readFileSync(path.join(fx.conf, rel)));
      const del = (file: string, baseHash = "0".repeat(64)) => ed.writeFiles(() => ({ label: "x", files: [{ file, baseHash, after: undefined }] }));
      // not a .json/.css file, not below a root, a dot file
      fx.write("wms/customers/fmi/layers/a.svg", "<svg/>");
      expect((await del("wms/customers/fmi/layers/a.svg", hashOf("wms/customers/fmi/layers/a.svg"))).status).toBe(400);
      fs.writeFileSync(path.join(fx.conf, "x.json"), "{}");
      expect((await del("x.json", hashOf("x.json"))).status).toBe(400);
      expect((await del("wms/../x.json")).status).toBe(400);
      // a symlink to a file, and a file reached through a symlinked directory
      fs.symlinkSync(path.join(fx.conf, "wms/resources/shared.css"), path.join(fx.conf, "wms/customers/fmi/layers/link.css"));
      expect((await del("wms/customers/fmi/layers/link.css", hashOf("wms/resources/shared.css"))).status).toBe(403);
      fs.symlinkSync(path.join(fx.conf, "wms/resources"), path.join(fx.conf, "wms/customers/fmi/layers/res"));
      expect((await del("wms/customers/fmi/layers/res/shared.css", hashOf("wms/resources/shared.css"))).status).toBe(403);
      // a directory named like a file
      fs.mkdirSync(path.join(fx.conf, "wms/customers/fmi/layers/dir.json"));
      expect((await del("wms/customers/fmi/layers/dir.json")).status).toBe(400);
      // a wrong base hash and a missing file are conflicts
      expect((await del("wms/customers/fmi/layers/temp.css")).status).toBe(409);
      expect((await del("wms/customers/fmi/layers/gone.css")).status).toBe(409);
      expect(written).toEqual([]);
      expect(fs.existsSync(path.join(fx.conf, "wms/resources/shared.css"))).toBe(true);
      expect(fs.lstatSync(path.join(fx.conf, "wms/customers/fmi/layers/link.css")).isSymbolicLink()).toBe(true);

      // a good batch: one delete, one create, one replace; all checked before anything is written
      const css = "wms/customers/fmi/layers/temp.css";
      const cssBytes = fs.readFileSync(path.join(fx.conf, css));
      const mode = fs.statSync(path.join(fx.conf, css)).mode & 0o7777;
      const bad = await ed.writeFiles(() => ({
        label: "batch",
        files: [
          { file: css, baseHash: sha256(cssBytes), after: undefined },
          { file: "wms/customers/fmi/layers/temp.css", baseHash: sha256(cssBytes), after: undefined },
        ],
      }));
      expect(bad.status).toBe(400);
      const iso = "wms/customers/fmi/layers/isobands/t.json";
      const isoBytes = fs.readFileSync(path.join(fx.conf, iso));
      const ok = await ed.writeFiles(() => ({
        label: "batch",
        files: [
          { file: css, baseHash: sha256(cssBytes), after: undefined },
          { file: "wms/customers/fmi/layers/new.json", baseHash: "", after: new TextEncoder().encode("{}\n") },
          { file: iso, baseHash: sha256(isoBytes), after: new TextEncoder().encode("{ }\n") },
        ],
      }));
      expect(ok.status).toBe(200);
      expect(fs.existsSync(path.join(fx.conf, css))).toBe(false);
      expect(fs.readFileSync(path.join(fx.conf, iso), "utf8")).toBe("{ }\n");
      expect(written).toEqual([[css, "wms/customers/fmi/layers/new.json", iso]]);
      expect(ed.history.dto().undo[0]).toMatchObject({ label: "batch", files: [css, "wms/customers/fmi/layers/new.json", iso] });
      const undo = await ed.undo({});
      expect(undo.status).toBe(200);
      expect(fs.readFileSync(path.join(fx.conf, css))).toEqual(cssBytes);
      expect(fs.statSync(path.join(fx.conf, css)).mode & 0o7777).toBe(mode);
      expect(fs.existsSync(path.join(fx.conf, "wms/customers/fmi/layers/new.json"))).toBe(false);
      expect(fs.readFileSync(path.join(fx.conf, iso))).toEqual(isoBytes);
      // creating over an existing file is a conflict
      expect((await ed.writeFiles(() => ({ label: "c", files: [{ file: css, baseHash: "", after: new Uint8Array() }] }))).status).toBe(409);
    } finally {
      fx.cleanup();
    }
  });
});

describe("server check", () => {
  /** A fake SmartMet Server: capabilities titles and cnf answers from mutable state. */
  async function fakeServer() {
    const titles = new Map<string, string>();
    const cnf = new Map<string, unknown>();
    let capsFetches = 0;
    const up = Fastify();
    up.get("/*", async (request, reply) => {
      const q = request.query as Record<string, string>;
      if (request.url.startsWith("/wms") && q.request === "GetCapabilities") {
        capsFetches++;
        const layers = [...titles].map(([n, t]) => `<Layer><Name>${n}</Name><Title>${t}</Title><Abstract>Forecast</Abstract></Layer>`).join("");
        return reply.type("text/xml").send(`<WMS_Capabilities version="1.3.0"><Capability><Layer><Title>root</Title>${layers}</Layer></Capability></WMS_Capabilities>`);
      }
      if (request.url.startsWith("/wms") && q.request === "GetMap" && q.format === "cnf") {
        expect(q.stage).toBe("3");
        const v = cnf.get(q.layers);
        return v === undefined ? reply.code(400).type("text/xml").send("<ServiceException>no</ServiceException>") : reply.type("application/json").send(JSON.stringify(v));
      }
      return reply.code(404).send();
    });
    await up.listen({ host: "127.0.0.1", port: 0 });
    upstreams.push(up);
    const url = `http://127.0.0.1:${(up.server.address() as AddressInfo).port}`;
    const smartmet = new SmartmetManager({ mode: "external", url });
    await smartmet.start();
    return { smartmet, titles, cnf, caps: () => capsFetches };
  }

  const checkEvent = (c: Ctx, planId: string) =>
    until(async () => c.events.find((e): e is RefactorCheckEvent => e.type === "refactor-check" && e.planId === planId), 10_000);

  it("server check with fake upstream equal/different", async () => {
    const s = await fakeServer();
    for (const n of ["a", "b", "c", "n1", "n2"]) {
      const sub = n.startsWith("n") ? "n" : "r";
      s.titles.set(`fmi:${sub}:${n}`, n.toUpperCase());
      s.cnf.set(`fmi:${sub}:${n}`, { title: n.toUpperCase() });
    }
    const c = await setup({ smartmet: s.smartmet, refactor: { pollMs: 30, settleMs: 150, maxWaitMs: 2000, timeoutMs: 2000 } });
    await analysed(c);

    // equal: the server publishes the same before and after
    const p = (await c.post("/api/refactor/preview", { kind: "use-include", args: { product: A, path: ["views", 0, "layers", 1], include: MAP } })).body as RefactorPreviewDto;
    const r = await c.post("/api/refactor/apply", { planId: p.planId });
    expect(r.status).toBe(200);
    expect(r.body.serverCheck).toEqual({ status: "pending" });
    const ok = await checkEvent(c, p.planId);
    expect(ok).toMatchObject({ ok: true, differences: [], truncated: false, waited: "settled" });
    expect(ok.total).toBeGreaterThanOrEqual(1);
    expect(ok.note).toBeUndefined();
    expect(ok.checked).toBeGreaterThanOrEqual(1);
    expect(ok.error).toBeUndefined();

    // different: the server's title and output change after the apply
    await analysed(c);
    const q = (await c.post("/api/refactor/preview", { kind: "use-include", args: { product: B, path: ["views", 0, "layers", 1], include: MAP } })).body as RefactorPreviewDto;
    const r2 = await c.post("/api/refactor/apply", { planId: q.planId });
    expect(r2.body.serverCheck).toEqual({ status: "pending" });
    s.titles.set("fmi:r:b", "Changed");
    s.cnf.set("fmi:r:b", { title: "Changed" });
    const bad = await checkEvent(c, q.planId);
    expect(bad.ok).toBe(false);
    expect(bad.waited).toBe("changed");
    expect(bad.differences).toEqual([
      { layer: "fmi:r:b", what: "title", detail: '"B" → "Changed"' },
      { layer: "fmi:r:b", what: "stage4", detail: 'title: "B" → "Changed"' },
    ]);
  });

  it("server check of a merge into variants", async () => {
    const s = await fakeServer();
    for (const n of ["a", "b", "c"]) {
      s.titles.set(`fmi:r:${n}`, n.toUpperCase());
      s.cnf.set(`fmi:r:${n}`, { title: n.toUpperCase() });
    }
    const c = await setup({ smartmet: s.smartmet, refactor: { pollMs: 30, settleMs: 150, maxWaitMs: 2000, timeoutMs: 2000, maxCnfLayers: 2 } });
    await analysed(c);
    const p = (await c.post("/api/refactor/preview", { kind: "merge-variants", args: { products: [A, B, C] } })).body as RefactorPreviewDto;
    expect(p.proof.ok).toBe(true);
    const r = await c.post("/api/refactor/apply", { planId: p.planId });
    expect(r.body.serverCheck).toEqual({ status: "pending" });
    // the layers now come from the new file's variants: same names, same output
    const e = await checkEvent(c, p.planId);
    expect(e).toMatchObject({ ok: true, differences: [], total: 3, truncated: true, checked: 2 });
  });

  it("server check notes another change during the check, and skips a failed proof", async () => {
    const s = await fakeServer();
    for (const n of ["a", "b", "c", "n1", "n2"]) {
      const sub = n.startsWith("n") ? "n" : "r";
      s.titles.set(`fmi:${sub}:${n}`, n.toUpperCase());
      s.cnf.set(`fmi:${sub}:${n}`, { title: n.toUpperCase() });
    }
    const c = await setup({ smartmet: s.smartmet, refactor: { pollMs: 30, settleMs: 300, maxWaitMs: 2000, timeoutMs: 2000 } });
    await analysed(c);
    const p = (await c.post("/api/refactor/preview", { kind: "use-include", args: { product: A, path: ["views", 0, "layers", 1], include: MAP } })).body as RefactorPreviewDto;
    expect((await c.post("/api/refactor/apply", { planId: p.planId })).body.serverCheck).toEqual({ status: "pending" });
    c.state.noteWritten([C]);
    expect((await checkEvent(c, p.planId)).note).toMatch(/changed during the check/);

    const caps = s.caps();
    const f = (await c.post("/api/refactor/preview", { kind: "merge-variants", args: { products: [N1, N2] } })).body as RefactorPreviewDto;
    expect(f.proof.ok).toBe(false);
    const r = await c.post("/api/refactor/apply", { planId: f.planId });
    expect(r.status).toBe(422);
    expect(s.caps()).toBe(caps); // no snapshot for an apply that is refused anyway
  });

  it("server check is skipped when the server cannot be read", async () => {
    const s = await fakeServer();
    const c = await setup({ smartmet: s.smartmet, refactor: { pollMs: 30, settleMs: 100, timeoutMs: 2000 } });
    await analysed(c);
    await upstreams[0].close();
    const p = (await c.post("/api/refactor/preview", { kind: "use-include", args: { product: A, path: ["views", 0, "layers", 1], include: MAP } })).body as RefactorPreviewDto;
    const r = await c.post("/api/refactor/apply", { planId: p.planId });
    expect(r.status).toBe(200);
    expect(r.body.serverCheck.status).toBe("skipped");
    expect(r.body.serverCheck.reason).toMatch(/could not be read/);
  });

  it("capabilities carry titles and abstracts", () => {
    const caps = parseCapabilities("<WMS_Capabilities><Capability><Layer><Title>root</Title><Layer><Name>a</Name><Title>T &amp; t</Title><Abstract>Ab</Abstract></Layer></Layer></Capability></WMS_Capabilities>");
    expect(caps.get("a")).toMatchObject({ title: "T & t", abstract: "Ab" });
  });
});

// The final review's two proof gaps: symlinks below the roots, and --no-watch.
describe("refactoring refused or re-analysed where the proof cannot see", () => {
  const P = (inc: string) =>
    pretty({ title: "T", abstract: "A", projection: { crs: "EPSG:3067", xsize: 10, ysize: 10, bbox: [0, 0, 1, 1] }, views: [{ layers: [{ layer_type: "map", map: `json:${inc}` }] }] });
  const L = "wms/customers/a/layers";
  const consolidate = { kind: "consolidate", args: { files: [`${L}/m1.json`, `${L}/m2.json`], keep: `${L}/m2.json` } };
  const write = (c: Ctx) => {
    c.fx.write("wms/customers/a/products/p.json", P("m1.json"));
    c.fx.write(`${L}/m1.json`, '{ "lines": true }\n');
    c.fx.write(`${L}/m2.json`, '{ "lines": true }\n');
  };

  it("a checkout with symlinks below the roots: preview and apply refused, the report says so", async () => {
    const c = await setup();
    write(c);
    c.state.noteWritten(["wms/customers/a/products/p.json", `${L}/m1.json`, `${L}/m2.json`]);
    await analysed(c);
    const before = await c.post("/api/refactor/preview", consolidate);
    expect(before.status).toBe(200);
    expect(before.body.proof.ok).toBe(true);
    // the repro: customer b publishes a's layers through a directory symlink; the proof alone would pass
    c.fx.write("wms/customers/b/products/q.json", P("m1.json"));
    fs.symlinkSync("../a/layers", path.join(c.fx.conf, "wms/customers/b/layers"));
    c.state.noteWritten(["wms/customers/b/products/q.json", "wms/customers/b/layers"]);
    const p = await c.post("/api/refactor/preview", consolidate);
    expect(p.status).toBe(422);
    expect(p.body).toEqual({
      error: "refused",
      reason: "Refactoring is disabled: the checkout contains symlinks (wms/customers/b/layers), which the equivalence proof does not model.",
    });
    const a = await c.post("/api/refactor/apply", { planId: before.body.planId });
    expect(a.status).toBe(422);
    expect(a.body.reason).toMatch(/^Refactoring is disabled/);
    expect(c.read(`${L}/m1.json`)).toBeDefined();
    const report = await analysed(c);
    expect(report.refactorDisabled).toMatch(/wms\/customers\/b\/layers/);
    const s = await c.get(`/api/suggestions?product=${encodeURIComponent(A)}`);
    expect(s.body.refactorDisabled).toBe(report.refactorDisabled);
  });

  it("without a watcher, preview and apply use a probe index made after the request", async () => {
    const c = await setup({ watch: false });
    write(c);
    c.state.noteWritten(["wms/customers/a/products/p.json", `${L}/m1.json`, `${L}/m2.json`]);
    await analysed(c);
    const first = await c.post("/api/refactor/preview", consolidate);
    expect(first.status).toBe(200);
    expect(first.body.proof).toMatchObject({ ok: true, checked: 1 });
    // another tool adds a product reading the file about to be deleted; nothing reports it
    c.fx.write("wms/customers/a/products/q.json", P("m1.json"));
    const second = await c.post("/api/refactor/preview", consolidate);
    expect(second.status).toBe(200);
    expect(second.body.proof).toMatchObject({ ok: true, checked: 2 });
    expect(second.body.diff.map((d: { file: string }) => d.file)).toContain("wms/customers/a/products/q.json");
    // the plan previewed before the change would now make different changes
    const stale = await c.post("/api/refactor/apply", { planId: first.body.planId });
    expect(stale.status).toBe(409);
    expect(stale.body.error).toBe("stale");
    const ok = await c.post("/api/refactor/apply", { planId: second.body.planId });
    expect(ok.status).toBe(200);
    expect(c.read("wms/customers/a/products/q.json")).toContain("json:m2.json");
    expect(c.read(`${L}/m1.json`)).toBeUndefined();
  });

  it("with a watcher, preview does not re-analyse an unchanged checkout", async () => {
    const c = await setup({ watch: true });
    await analysed(c);
    const req = { kind: "use-include", args: { product: A, path: ["views", 0, "layers", 1], include: MAP } };
    expect((await c.post("/api/refactor/preview", req)).status).toBe(200);
    const pr = c.state.probes.current();
    expect(pr).toBeDefined();
    expect((await c.post("/api/refactor/preview", req)).status).toBe(200);
    expect(c.state.probes.current()).toBe(pr);
  });
});
