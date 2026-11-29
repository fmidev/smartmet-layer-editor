import type { FastifyInstance } from "fastify";
import { createHash } from "node:crypto";
import * as fs from "node:fs";
import type { AddressInfo } from "node:net";
import * as path from "node:path";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { openCheckout } from "@smartmet-layer-editor/core";
import { createApp } from "../src/app.js";
import { confinedFs } from "../src/confine.js";
import type { EditResponse, EventDto, FileDto, HistoryDto, ProductDto, StatusDto } from "../src/dto.js";
import { newToken } from "../src/security.js";
import type { CheckoutState } from "../src/state.js";
import { Editor } from "../src/write.js";
import { CSS, ISOBANDS, writeFixture } from "./fixture.js";

const token = newToken();
let fx: ReturnType<typeof writeFixture>;
let app: FastifyInstance;
let state: CheckoutState;
let port: number;
let base: string;
const events: EventDto[] = [];
const bodies: string[] = [];

const T = "wms/customers/fmi/layers/isobands/t.json";
const T_COPY = "wms/customers/fmi/layers/isobands/t-copy.json";
const TEMP_CSS = "wms/customers/fmi/layers/temp.css";
const PRODUCT = "wms/customers/fmi/products/temperature.json";
const PRIVATE = "wms/customers/fmi/layers/isobands/t-temperature.json";

const sha = (b: Uint8Array | string) => createHash("sha256").update(b).digest("hex");
const abs = (rel: string) => path.join(fx.conf, rel);
const read = (rel: string) => fs.readFileSync(abs(rel), "utf8");
const hashOf = (rel: string) => sha(fs.readFileSync(abs(rel)));
const q = encodeURIComponent;

async function call(
  method: string,
  p: string,
  body?: unknown,
  headers: Record<string, string> = {},
): Promise<{ status: number; body: any }> {
  const h: Record<string, string> = { authorization: `Bearer ${token}`, ...headers };
  if (body !== undefined && h["content-type"] === undefined) h["content-type"] = "application/json";
  const r = await fetch(`${base}${p}`, { method, headers: h, ...(body !== undefined ? { body: typeof body === "string" ? body : JSON.stringify(body) } : {}) });
  const text = await r.text();
  bodies.push(text);
  let parsed: any;
  try {
    parsed = JSON.parse(text);
  } catch {
    parsed = undefined;
  }
  return { status: r.status, body: parsed };
}
const post = (p: string, body: unknown = {}, headers?: Record<string, string>) => call("POST", p, body, headers);
const get = (p: string) => call("GET", p);

async function waitReady() {
  for (let i = 0; i < 400; i++) {
    const s = (await get("/api/status")).body as StatusDto;
    if (s.index.state === "ready") return;
    await new Promise((r) => setTimeout(r, 25));
  }
  throw new Error("index not ready");
}

/** Every file below the checkout with its bytes' hash, for "nothing written" checks. */
function snapshot(): Record<string, string> {
  const out: Record<string, string> = {};
  const walk = (dir: string) => {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      const p = path.join(dir, e.name);
      if (e.isSymbolicLink()) out[path.relative(fx.conf, p)] = `-> ${fs.readlinkSync(p)}`;
      else if (e.isDirectory()) walk(p);
      else out[path.relative(fx.conf, p)] = sha(fs.readFileSync(p));
    }
  };
  walk(fx.conf);
  return out;
}

/** Undoes everything so each test starts from the fixture. */
async function undoAll() {
  for (;;) {
    const h = (await get("/api/history")).body as HistoryDto;
    if (h.undo.length === 0) return;
    const r = await post("/api/undo");
    if (r.status !== 200) throw new Error(`undo failed: ${JSON.stringify(r.body)}`);
  }
}

beforeAll(async () => {
  fx = writeFixture();
  ({ app, state } = await createApp({ conf: fx.conf, token, port: () => port, watch: false, log: () => {} }));
  state.subscribe((e) => events.push(e));
  await app.listen({ host: "127.0.0.1", port: 0 });
  port = (app.server.address() as AddressInfo).port;
  base = `http://127.0.0.1:${port}`;
  await waitReady();
});

afterAll(async () => {
  await app?.close();
  fx?.cleanup();
});

beforeEach(async () => {
  await undoAll();
});

describe("write api", () => {
  it("file and product carry hashes and the product's exact text", async () => {
    const f = (await get(`/api/file?file=${q(T)}`)).body as FileDto;
    expect(f.hash).toBe(sha(ISOBANDS));
    const p = (await get(`/api/product?file=${q(PRODUCT)}`)).body as ProductDto;
    expect(p.text).toBe(read(PRODUCT));
    expect(p.hash).toBe(hashOf(PRODUCT));
    const latin = (await get(`/api/file?file=${q("wms/customers/fmi/products/latin1.json")}`)).body as FileDto;
    expect(latin.hash).toBe(hashOf("wms/customers/fmi/products/latin1.json"));
    const lp = (await get(`/api/product?file=${q("wms/customers/fmi/products/latin1.json")}`)).body as ProductDto;
    expect(lp.text).toBeUndefined();
    expect(lp.hash).toBe(hashOf("wms/customers/fmi/products/latin1.json"));
    fx.write("wms/resources/huge.svg", "<svg>" + " ".repeat(2 * 1024 * 1024) + "</svg>\n");
    const big = (await get(`/api/file?file=${q("wms/resources/huge.svg")}`)).body as FileDto;
    expect(big.tooLarge).toBe(true);
    expect(big.hash).toBe(hashOf("wms/resources/huge.svg"));
    fs.rmSync(abs("wms/resources/huge.svg"));
  });

  it("edit json", async () => {
    const before = snapshot();
    const r = await post("/api/edit", { edits: [{ file: T, baseHash: sha(ISOBANDS), json: [{ op: "set", path: ["parameter"], value: "Pressure" }] }] });
    expect(r.status).toBe(200);
    const expected = ISOBANDS.replace('"Temperature"', '"Pressure"');
    expect(read(T)).toBe(expected);
    const res = r.body as EditResponse;
    expect(res.files).toEqual([{ file: T, hash: sha(expected) }]);
    expect(typeof res.undoId).toBe("string");
    expect(res.undoId).not.toBe("");
    const after = snapshot();
    delete before[T];
    delete after[T];
    expect(after).toEqual(before);
  });

  it("an edit with create writes a new file, undone by removing it", async () => {
    const NEW = T.replace(/[^/]+\.json$/, "created-settings.json");
    expect(fs.existsSync(abs(NEW))).toBe(false);
    const r = await post("/api/edit", { edits: [{ file: NEW, baseHash: "", create: "{\n}\n", json: [{ op: "set", path: ["switches"], value: { snow_season: { value: "on" } } }] }], label: "Create settings" });
    expect(r.status).toBe(200);
    expect(JSON.parse(read(NEW))).toEqual({ switches: { snow_season: { value: "on" } } });
    expect((await post("/api/edit", { edits: [{ file: NEW, baseHash: "", create: "{}", json: [] }] })).status).toBe(409);
    expect((await post("/api/undo")).status).toBe(200);
    expect(fs.existsSync(abs(NEW))).toBe(false);
  });

  it("create is refused with a hash, and for a file that exists", async () => {
    expect((await post("/api/edit", { edits: [{ file: T, baseHash: sha(ISOBANDS), create: "{}", json: [] }] })).status).toBe(400);
    expect((await post("/api/edit", { edits: [{ file: TEMP_CSS, baseHash: "", create: "", css: [] }] })).status).toBe(409);
  });

  it("create writes a new stylesheet too", async () => {
    const NEW = TEMP_CSS.replace(/[^/]+\.css$/, "created.css");
    const r = await post("/api/edit", { edits: [{ file: NEW, baseHash: "", create: ".gridline { stroke: #808080; }\n", css: [] }], label: "Create a stylesheet" });
    expect(r.status).toBe(200);
    expect(read(NEW)).toBe(".gridline { stroke: #808080; }\n");
    expect((await post("/api/undo")).status).toBe(200);
    expect(fs.existsSync(abs(NEW))).toBe(false);
  });

  it("create writes a new SVG filter of a filters/ directory as it is; nowhere else, and never with edits", async () => {
    fx.write("wms/resources/filters/halo", "<filter id=\"halo\"/>");
    const NEW = "wms/resources/filters/glow.svg";
    const text = '<filter id="glow"><feGaussianBlur stdDeviation="$(sdev=3)"/></filter>\n';
    const r = await post("/api/edit", { edits: [{ file: NEW, baseHash: "", create: text }], label: "Add the glow effect" });
    expect(r.status).toBe(200);
    expect(read(NEW)).toBe(text);
    expect((await post("/api/undo")).status).toBe(200);
    expect(fs.existsSync(abs(NEW))).toBe(false);
    for (const bad of [{ file: "wms/customers/fmi/layers/glow.svg", baseHash: "", create: text }, { file: NEW, baseHash: "", create: text, css: [] },
      { file: "wms/resources/filters/glow", baseHash: "", create: text }, { file: NEW, baseHash: "", create: "<script/>" }])
      expect((await post("/api/edit", { edits: [bad] })).status).toBe(400);
  });

  it("preview: the files before and after, nothing written and nothing in the history", async () => {
    const r = await post("/api/edit/preview", { edits: [{ file: T, baseHash: sha(ISOBANDS), json: [{ op: "set", path: ["parameter"], value: "Pressure" }] }] });
    expect(r.status).toBe(200);
    const files = (r.body as { files: { file: string; before?: string; after: string }[] }).files;
    expect(files).toHaveLength(1);
    expect(files[0]!.file).toBe(T);
    expect(files[0]!.before).toBe(ISOBANDS);
    expect(files[0]!.after).toContain('"Pressure"');
    expect(read(T)).toBe(ISOBANDS);
    expect(((await get("/api/history")).body as HistoryDto).undo).toEqual([]);
    // the same conflicts as an edit
    expect((await post("/api/edit/preview", { edits: [{ file: T, baseHash: "0".repeat(64), json: [] }] })).status).toBe(409);
  });

  it("edit css", async () => {
    const r = await post("/api/edit", { edits: [{ file: TEMP_CSS, baseHash: sha(CSS), css: [{ op: "setDecl", className: "cold", prop: "fill", value: "#0000aa" }] }] });
    expect(r.status).toBe(200);
    expect(read(TEMP_CSS)).toBe(CSS.replace("#0000ff", "#0000aa"));
    expect(r.body.files).toEqual([{ file: TEMP_CSS, hash: hashOf(TEMP_CSS) }]);
  });

  it("an edit that changes nothing writes nothing", async () => {
    const st = fs.statSync(abs(T));
    const r = await post("/api/edit", { edits: [{ file: T, baseHash: sha(ISOBANDS), json: [{ op: "set", path: ["parameter"], value: "Temperature" }] }] });
    expect(r.status).toBe(200);
    expect(r.body).toEqual({ files: [{ file: T, hash: sha(ISOBANDS) }], undoId: "" });
    expect(fs.statSync(abs(T)).ino).toBe(st.ino);
    expect(((await get("/api/history")).body as HistoryDto).undo).toEqual([]);
  });

  it("conflict", async () => {
    const changed = ISOBANDS.replace("isoband", "isoline");
    fx.write(T, changed);
    try {
      const r = await post("/api/edit", { edits: [{ file: T, baseHash: sha(ISOBANDS), json: [{ op: "set", path: ["parameter"], value: "P" }] }] });
      expect(r.status).toBe(409);
      expect(r.body).toEqual({ error: "conflict", file: T, currentHash: sha(changed), currentText: changed });
      expect(read(T)).toBe(changed);
    } finally {
      fx.write(T, ISOBANDS);
    }
  });

  it("refused edit leaves file unchanged", async () => {
    const dup = '{\n  "a": 1,\n  "a": 2\n}\n';
    const rel = "wms/customers/fmi/layers/dup.json";
    fx.write(rel, dup);
    try {
      const r = await post("/api/edit", { edits: [{ file: rel, baseHash: sha(dup), json: [{ op: "set", path: ["a"], value: 3 }] }] });
      expect(r.status).toBe(422);
      expect(r.body).toMatchObject({ error: "refused", file: rel });
      expect(r.body.reason).toMatch(/duplicate key/);
      expect(read(rel)).toBe(dup);
      // Not valid UTF-8: refused too.
      const latin = "wms/customers/fmi/products/latin1.json";
      const l = await post("/api/edit", { edits: [{ file: latin, baseHash: hashOf(latin), json: [{ op: "set", path: ["t"], value: "a" }] }] });
      expect(l.status).toBe(422);
      expect(l.body).toMatchObject({ error: "refused", file: latin });
    } finally {
      fs.rmSync(abs(rel));
    }
  });

  it("batch is all-or-nothing on check failure", async () => {
    const before = snapshot();
    const ok = { file: T, baseHash: sha(ISOBANDS), json: [{ op: "set", path: ["parameter"], value: "P" }] };
    const conflict = { file: TEMP_CSS, baseHash: sha("other"), css: [{ op: "removeRule", className: "warm" }] };
    expect((await post("/api/edit", { edits: [ok, conflict] })).status).toBe(409);
    const refused = { file: TEMP_CSS, baseHash: sha(CSS), css: [{ op: "removeRule", className: "nosuch" }] };
    expect((await post("/api/edit", { edits: [ok, refused] })).status).toBe(422);
    const copyExists = { from: T, to: T_COPY };
    expect((await post("/api/edit", { copies: [copyExists], edits: [ok] })).status).toBe(409);
    expect(snapshot()).toEqual(before);
  });

  it("rejects bad requests", async () => {
    const before = snapshot();
    const set = [{ op: "set", path: ["parameter"], value: "P" }];
    const bad = [
      {},
      { edits: "x" },
      { edits: [{ file: T, baseHash: sha(ISOBANDS) }] },
      { edits: [{ file: T, baseHash: sha(ISOBANDS), json: set, css: [] }] },
      { edits: [{ file: T, baseHash: "nothex", json: set }] },
      { edits: [{ file: T, baseHash: sha(ISOBANDS), json: [{ op: "move", path: [] }] }] },
      { edits: [{ file: T, baseHash: sha(ISOBANDS), json: [{ op: "set", path: [{}], value: 1 }] }] },
      { edits: [{ file: T, baseHash: sha(ISOBANDS), json: [{ op: "set", path: ["a"], value: 1, extra: 1 }] }] },
      { edits: [{ file: T, baseHash: sha(ISOBANDS), css: [{ op: "setDecl", className: "a", prop: "fill" }] }] },
      { edits: [{ file: TEMP_CSS, baseHash: sha(CSS), json: set }] },
      { edits: [{ file: T, baseHash: sha(ISOBANDS), json: set }, { file: T, baseHash: sha(ISOBANDS), json: set }] },
      { edits: [], label: 5 },
      { edits: [], copies: [{ from: T }] },
    ];
    for (const b of bad) expect((await post("/api/edit", b)).status, JSON.stringify(b)).toBe(400);
    expect((await post("/api/edit", "{not json")).status).toBe(400);
    expect(snapshot()).toEqual(before);
  });

  it("rejects paths", async () => {
    const outside = path.join(fx.tmp, "outside.json");
    fs.writeFileSync(outside, "{}\n");
    fs.symlinkSync(outside, abs("wms/customers/fmi/layers/link.json"));
    fs.mkdirSync(path.join(fx.tmp, "outdir"));
    fs.writeFileSync(path.join(fx.tmp, "outdir/x.json"), "{}\n");
    fs.symlinkSync(path.join(fx.tmp, "outdir"), abs("wms/customers/fmi/layers/linkdir"));
    fs.symlinkSync(abs("wms/customers/fmi/layers/isobands"), abs("wms/customers/fmi/layers/innerlink"));
    fx.write("wms/customers/fmi/.git/x.json", "{}\n");
    fx.write("wms/resources/small.svg", "<svg/>\n");
    fs.mkdirSync(abs("wms/customers/fmi/layers/dir.json"));
    fs.writeFileSync(abs("package.json"), "{}\n");
    const emptyHash = sha("{}\n");
    try {
      const before = snapshot();
      const outsideBefore = fs.readFileSync(outside, "utf8");
      const targets: [string, string][] = [
        ["../outside.json", emptyHash],
        ["wms/../../outside.json", emptyHash],
        ["/etc/passwd", emptyHash],
        [`${fx.conf}/wms/customers/fmi/layers/isobands/t.json`, sha(ISOBANDS)],
        ["wms/customers/fmi/layers/link.json", emptyHash],
        ["wms/customers/fmi/layers/linkdir/x.json", emptyHash],
        ["wms/customers/fmi/layers/innerlink/t.json", sha(ISOBANDS)],
        ["wms/customers/fmi/.git/x.json", emptyHash],
        [".git/config", emptyHash],
        ["wms/resources/small.svg", sha("<svg/>\n")],
        ["wms/customers/fmi/layers/dir.json", emptyHash],
        ["package.json", emptyHash],
      ];
      for (const [file, baseHash] of targets) {
        const r = await post("/api/edit", { edits: [{ file, baseHash, json: [{ op: "set", path: ["x"], value: 1 }] }] });
        expect([400, 403], file).toContain(r.status);
        expect(JSON.stringify(r.body)).not.toContain(fx.tmp);
      }
      const copies: [string, string][] = [
        [T, "../outside2.json"],
        [T, "wms/customers/fmi/layers/linkdir/new.json"],
        [T, "wms/customers/fmi/layers/innerlink/new.json"],
        [T, "wms/customers/fmi/.git/new.json"],
        [T, "wms/customers/fmi/layers/new.svg"],
        [T, "wms/customers/fmi/layers/.hidden.json"],
        [T, "wms/customers/fmi/nodir/new.json"],
        [T, "package2.json"],
        ["wms/customers/fmi/layers/link.json", "wms/customers/fmi/layers/new.json"],
        ["package.json", "wms/customers/fmi/layers/new.json"],
        ["wms/resources/small.svg", "wms/customers/fmi/layers/new.json"],
      ];
      for (const [from, to] of copies) {
        const r = await post("/api/edit", { copies: [{ from, to }], edits: [] });
        expect([400, 403, 404], `${from} -> ${to}`).toContain(r.status);
        expect(JSON.stringify(r.body)).not.toContain(fx.tmp);
      }
      expect(snapshot()).toEqual(before);
      expect(fs.readFileSync(outside, "utf8")).toBe(outsideBefore);
      expect(fs.readdirSync(fx.tmp).sort()).toEqual(["conf", "outdir", "outside.json"]);
      expect(fs.readdirSync(path.join(fx.tmp, "outdir"))).toEqual(["x.json"]);
    } finally {
      for (const l of ["link.json", "linkdir", "innerlink"]) fs.unlinkSync(abs(`wms/customers/fmi/layers/${l}`));
      fs.rmSync(abs("wms/customers/fmi/.git"), { recursive: true });
      fs.rmdirSync(abs("wms/customers/fmi/layers/dir.json"));
      fs.rmSync(abs("package.json"));
    }
  });

  it("rejects symlinked copy targets and .git in any case", async () => {
    const outside = path.join(fx.tmp, "outside-target.json");
    fs.writeFileSync(outside, "{}\n");
    const dangling = "wms/customers/fmi/layers/dangling.json";
    const toOutside = "wms/customers/fmi/layers/to-outside.json";
    fs.symlinkSync(path.join(fx.tmp, "nowhere.json"), abs(dangling));
    fs.symlinkSync(outside, abs(toOutside));
    fx.write("wms/customers/fmi/.GIT/x.json", "{}\n");
    try {
      const before = snapshot();
      for (const to of [dangling, toOutside]) {
        const r = await post("/api/edit", { copies: [{ from: T, to }], edits: [] });
        expect(r.status, to).toBe(403);
      }
      expect(fs.existsSync(path.join(fx.tmp, "nowhere.json"))).toBe(false);
      expect(fs.readFileSync(outside, "utf8")).toBe("{}\n");
      const g = "wms/customers/fmi/.GIT/x.json";
      expect((await post("/api/edit", { edits: [{ file: g, baseHash: sha("{}\n"), json: [{ op: "set", path: ["x"], value: 1 }] }] })).status).toBe(403);
      expect((await post("/api/edit", { copies: [{ from: T, to: "wms/customers/fmi/.Git/new.json" }], edits: [] })).status).toBe(403);
      expect((await post("/api/edit", { copies: [{ from: g, to: "wms/customers/fmi/layers/new.json" }], edits: [] })).status).toBe(403);
      expect(snapshot()).toEqual(before);
    } finally {
      fs.unlinkSync(abs(dangling));
      fs.unlinkSync(abs(toOutside));
      fs.rmSync(abs("wms/customers/fmi/.GIT"), { recursive: true });
      fs.rmSync(outside);
    }
  });

  it("concurrent edits with the same base: one wins, one conflicts", async () => {
    const edit = (value: string) => post("/api/edit", { edits: [{ file: T, baseHash: sha(ISOBANDS), json: [{ op: "set", path: ["parameter"], value }] }] });
    const rs = await Promise.all([edit("A"), edit("B")]);
    expect(rs.map((r) => r.status).sort()).toEqual([200, 409]);
    const winner = rs.findIndex((r) => r.status === 200);
    expect(read(T)).toBe(ISOBANDS.replace('"Temperature"', winner === 0 ? '"A"' : '"B"'));
    expect(rs[1 - winner].body).toMatchObject({ error: "conflict", file: T, currentHash: hashOf(T) });
  });

  it("415 without json content type", async () => {
    const body = JSON.stringify({ edits: [{ file: T, baseHash: sha(ISOBANDS), json: [{ op: "set", path: ["parameter"], value: "P" }] }] });
    expect((await post("/api/edit", body, { "content-type": "text/plain" })).status).toBe(415);
    expect((await post("/api/edit", body, { "content-type": "application/x-www-form-urlencoded" })).status).toBe(415);
    const r = await fetch(`${base}/api/edit`, { method: "POST", headers: { authorization: `Bearer ${token}` }, body: new Blob([body]) });
    expect(r.status).toBe(415);
    expect(read(T)).toBe(ISOBANDS);
  });

  it("token required, cross-site rejected", async () => {
    const body = JSON.stringify({ edits: [{ file: T, baseHash: sha(ISOBANDS), json: [{ op: "set", path: ["parameter"], value: "P" }] }] });
    const noToken = await fetch(`${base}/api/edit`, { method: "POST", headers: { "content-type": "application/json" }, body });
    expect(noToken.status).toBe(401);
    expect((await post("/api/edit", body, { "sec-fetch-site": "cross-site" })).status).toBe(403);
    expect((await post("/api/edit", body, { origin: "http://evil.example" })).status).toBe(403);
    expect((await post("/api/undo", {}, { authorization: "Bearer wrong" })).status).toBe(401);
    expect(read(T)).toBe(ISOBANDS);
  });

  it("atomic write keeps mode", async () => {
    fs.chmodSync(abs(T), 0o640);
    try {
      const r = await post("/api/edit", { edits: [{ file: T, baseHash: sha(ISOBANDS), json: [{ op: "set", path: ["parameter"], value: "P" }] }] });
      expect(r.status).toBe(200);
      expect(fs.statSync(abs(T)).mode & 0o7777).toBe(0o640);
      expect(fs.readdirSync(path.dirname(abs(T))).filter((n) => n.startsWith("."))).toEqual([]);
      expect((await post("/api/undo")).status).toBe(200);
      expect(fs.statSync(abs(T)).mode & 0o7777).toBe(0o640);
    } finally {
      fs.chmodSync(abs(T), 0o644);
    }
  });

  it("mtime bumped within same second", async () => {
    // The previous mtime at the end of the current second: a write now lands in the same second.
    const prev = Math.floor(Date.now() / 1000) * 1000 + 999;
    fs.utimesSync(abs(T), new Date(prev), new Date(prev));
    const r = await post("/api/edit", { edits: [{ file: T, baseHash: sha(ISOBANDS), json: [{ op: "set", path: ["parameter"], value: "P" }] }] });
    expect(r.status).toBe(200);
    const now = fs.statSync(abs(T)).mtimeMs;
    expect(Math.floor(now / 1000)).toBeGreaterThan(Math.floor(prev / 1000));
  });

  it("copy for private include", async () => {
    const productBefore = read(PRODUCT);
    const repoint = { file: PRODUCT, baseHash: sha(productBefore), json: [{ op: "set", path: ["views", 0, "layers", 0], value: "json:isobands/t-temperature.json" }] };
    const r = await post("/api/edit", { label: "Private copy", copies: [{ from: T, to: PRIVATE }], edits: [repoint] });
    expect(r.status).toBe(200);
    expect(read(PRIVATE)).toBe(ISOBANDS);
    expect(fs.statSync(abs(PRIVATE)).mode & 0o7777).toBe(fs.statSync(abs(T)).mode & 0o7777);
    expect(read(PRODUCT)).toBe(productBefore.replace("json:isobands/t.json", "json:isobands/t-temperature.json"));
    expect(r.body.files).toEqual([
      { file: PRIVATE, hash: sha(ISOBANDS) },
      { file: PRODUCT, hash: hashOf(PRODUCT) },
    ]);
    // The copy exists now: a second copy is a conflict.
    const again = await post("/api/edit", { copies: [{ from: T, to: PRIVATE }], edits: [] });
    expect(again.status).toBe(409);
    expect(again.body).toMatchObject({ error: "conflict", file: PRIVATE, currentHash: sha(ISOBANDS) });

    const h = (await get("/api/history")).body as HistoryDto;
    expect(h.undo[0]).toEqual({ id: r.body.undoId, label: "Private copy", files: [PRIVATE, PRODUCT] });

    const u = await post("/api/undo");
    expect(u.status).toBe(200);
    expect(fs.existsSync(abs(PRIVATE))).toBe(false);
    expect(read(PRODUCT)).toBe(productBefore);
  });

  it("a copy can be edited in the same batch", async () => {
    const r = await post("/api/edit", {
      copies: [{ from: T, to: PRIVATE }],
      edits: [{ file: PRIVATE, baseHash: sha(ISOBANDS), json: [{ op: "set", path: ["parameter"], value: "P" }] }],
    });
    expect(r.status).toBe(200);
    expect(read(PRIVATE)).toBe(ISOBANDS.replace('"Temperature"', '"P"'));
    expect(read(T)).toBe(ISOBANDS);
    expect(r.body.files).toEqual([{ file: PRIVATE, hash: hashOf(PRIVATE) }]);
    expect((await post("/api/undo")).status).toBe(200);
    expect(fs.existsSync(abs(PRIVATE))).toBe(false);
  });

  it("UI private-copy batch: copy, my edit on the copy, product repoint", async () => {
    const productBefore = read(PRODUCT);
    const r = await post("/api/edit", {
      label: `Private copy ${PRIVATE} for ${PRODUCT}`,
      copies: [{ from: T, to: PRIVATE }],
      edits: [
        { file: PRIVATE, baseHash: sha(ISOBANDS), json: [{ op: "set", path: ["parameter"], value: "P" }] },
        { file: PRODUCT, baseHash: sha(productBefore), json: [{ op: "set", path: ["views", 0, "layers", 0], value: "json:isobands/t-temperature.json" }] },
      ],
    });
    expect(r.status).toBe(200);
    expect(read(PRIVATE)).toBe(ISOBANDS.replace('"Temperature"', '"P"'));
    expect(read(T)).toBe(ISOBANDS);
    expect(read(PRODUCT)).toBe(productBefore.replace("json:isobands/t.json", "json:isobands/t-temperature.json"));
    expect(r.body.files).toEqual([{ file: PRIVATE, hash: hashOf(PRIVATE) }, { file: PRODUCT, hash: hashOf(PRODUCT) }]);
    expect((await post("/api/undo")).status).toBe(200);
    expect(fs.existsSync(abs(PRIVATE))).toBe(false);
    expect(read(PRODUCT)).toBe(productBefore);
  });

  it("undo/redo round trip byte-identical", async () => {
    const e1 = await post("/api/edit", { label: "one", edits: [{ file: T, baseHash: sha(ISOBANDS), json: [{ op: "set", path: ["parameter"], value: "P" }] }] });
    const after1 = read(T);
    const e2 = await post("/api/edit", { label: "two", edits: [{ file: T, baseHash: sha(after1), json: [{ op: "remove", path: ["css"] }] }, { file: TEMP_CSS, baseHash: sha(CSS), css: [{ op: "removeRule", className: "warm" }] }] });
    expect(e2.status).toBe(200);
    const after2 = read(T);
    const cssAfter2 = read(TEMP_CSS);
    let h = (await get("/api/history")).body as HistoryDto;
    expect(h.undo.map((x) => x.label)).toEqual(["two", "one"]);
    expect(h.undo.map((x) => x.id)).toEqual([e2.body.undoId, e1.body.undoId]);
    expect(h.redo).toEqual([]);

    const u2 = await post("/api/undo");
    expect(u2.status).toBe(200);
    expect(u2.body).toEqual({ files: [{ file: T, hash: sha(after1) }, { file: TEMP_CSS, hash: sha(CSS) }], undoId: e2.body.undoId });
    expect(read(TEMP_CSS)).toBe(CSS);
    expect((await post("/api/undo")).status).toBe(200);
    expect(read(T)).toBe(ISOBANDS);
    expect((await post("/api/undo")).status).toBe(409);
    h = (await get("/api/history")).body as HistoryDto;
    expect(h.undo).toEqual([]);
    expect(h.redo.map((x) => x.label)).toEqual(["one", "two"]);

    expect((await post("/api/redo")).status).toBe(200);
    expect(read(T)).toBe(after1);
    const r2 = await post("/api/redo");
    expect(r2.status).toBe(200);
    expect(read(T)).toBe(after2);
    expect(read(TEMP_CSS)).toBe(cssAfter2);
    expect((await post("/api/redo")).status).toBe(409);

    // A new edit clears the redo stack.
    expect((await post("/api/undo")).status).toBe(200);
    expect(((await get("/api/history")).body as HistoryDto).redo).toHaveLength(1);
    await post("/api/edit", { edits: [{ file: TEMP_CSS, baseHash: sha(CSS), css: [{ op: "removeRule", className: "cold" }] }] });
    expect(((await get("/api/history")).body as HistoryDto).redo).toEqual([]);
  });

  it("undo with a stale id is refused", async () => {
    const e1 = await post("/api/edit", { edits: [{ file: T, baseHash: sha(ISOBANDS), json: [{ op: "set", path: ["parameter"], value: "P" }] }] });
    expect((await post("/api/undo", { id: "nope" })).status).toBe(409);
    expect((await post("/api/undo", { id: 5 })).status).toBe(400);
    expect((await post("/api/undo", { id: e1.body.undoId })).status).toBe(200);
  });

  it("undo refuses after external change", async () => {
    await post("/api/edit", { edits: [{ file: T, baseHash: sha(ISOBANDS), json: [{ op: "set", path: ["parameter"], value: "P" }] }] });
    const external = read(T).replace('"P"', '"Q"');
    fx.write(T, external);
    const u = await post("/api/undo");
    expect(u.status).toBe(409);
    expect(u.body).toMatchObject({ error: "conflict", file: T, currentHash: sha(external) });
    expect(read(T)).toBe(external);
    // Put it back so the undo applies (beforeEach undoes everything).
    fx.write(T, external.replace('"Q"', '"P"'));

    // A created copy changed externally is not deleted.
    const c = await post("/api/edit", { copies: [{ from: T_COPY, to: PRIVATE }], edits: [] });
    expect(c.status).toBe(200);
    fx.write(PRIVATE, "{}\n");
    expect((await post("/api/undo")).status).toBe(409);
    expect(read(PRIVATE)).toBe("{}\n");
    fx.write(PRIVATE, ISOBANDS);
  });

  it("index and product views reflect the write", async () => {
    const productBefore = read(PRODUCT);
    events.length = 0;
    const r = await post("/api/edit", {
      copies: [{ from: T, to: PRIVATE }],
      edits: [{ file: PRODUCT, baseHash: sha(productBefore), json: [{ op: "set", path: ["views", 0, "layers", 0], value: "json:isobands/t-temperature.json" }] }],
    });
    expect(r.status).toBe(200);
    // An index rebuild has started at once, and a `changed` event went out.
    expect(events.some((e) => e.type === "changed" && e.files.includes(PRODUCT) && e.files.includes(PRIVATE))).toBe(true);
    const p = (await get(`/api/product?file=${q(PRODUCT)}`)).body as ProductDto;
    expect(p.text).toBe(read(PRODUCT));
    expect(p.hash).toBe(hashOf(PRODUCT));
    expect(p.layers[0].outline[0].children[0].source.file).toBe(PRIVATE);
    await waitReady();
    const f = (await get(`/api/file?file=${q(PRIVATE)}`)).body as FileDto;
    expect(f.usedBy!.map((x) => x.file)).toEqual([PRODUCT]);
    const t = (await get(`/api/file?file=${q(T)}`)).body as FileDto;
    expect(t.usedBy).toEqual([]);
  });

  it("history is capped at 200 entries", async () => {
    let text = CSS;
    for (let i = 0; i < 205; i++) {
      const r = await post("/api/edit", { edits: [{ file: TEMP_CSS, baseHash: sha(text), css: [{ op: "setDecl", className: "cold", prop: "opacity", value: String(i) }] }] });
      expect(r.status).toBe(200);
      text = read(TEMP_CSS);
    }
    const h = (await get("/api/history")).body as HistoryDto;
    expect(h.undo).toHaveLength(200);
    // The oldest entries are gone: undo stops 5 edits short of the original.
    await undoAll();
    expect(read(TEMP_CSS)).toContain("opacity: 4");
    fx.write(TEMP_CSS, CSS);
  });

  it("no absolute paths leak", () => {
    expect(bodies.length).toBeGreaterThan(20);
    for (const text of bodies) {
      let v: any;
      try {
        v = JSON.parse(text);
      } catch {
        v = text;
      }
      if (v && typeof v === "object" && "checkout" in v) delete v.checkout;
      expect(JSON.stringify(v).includes(fx.tmp)).toBe(false);
    }
  });
});

describe("undo/redo after a partial write failure", () => {
  let fx2: ReturnType<typeof writeFixture>;
  let failOn: string | undefined;
  let editor: Editor;
  const rd = (rel: string) => fs.readFileSync(path.join(fx2.conf, rel), "utf8");

  beforeAll(() => {
    fx2 = writeFixture();
    const co = openCheckout(confinedFs(fx2.conf), fx2.conf);
    editor = new Editor(co, {
      written: () => {},
      log: () => {},
      beforeStep: (file) => {
        if (file === failOn) {
          failOn = undefined;
          throw new Error("simulated I/O error");
        }
      },
    });
  });
  afterAll(() => fx2?.cleanup());

  it("a retry completes the step, skipping files already done", async () => {
    const e = await editor.edit({
      edits: [
        { file: T, baseHash: sha(ISOBANDS), json: [{ op: "set", path: ["parameter"], value: "P" }] },
        { file: TEMP_CSS, baseHash: sha(CSS), css: [{ op: "removeRule", className: "warm" }] },
      ],
    });
    expect(e.status).toBe(200);
    const tAfter = rd(T);
    const cssAfter = rd(TEMP_CSS);

    failOn = TEMP_CSS;
    const u1 = await editor.undo({});
    expect(u1).toEqual({ status: 500, body: { error: "write-failed", file: TEMP_CSS, written: [T] } });
    expect(rd(T)).toBe(ISOBANDS);
    expect(rd(TEMP_CSS)).toBe(cssAfter);
    const u2 = await editor.undo({});
    expect(u2.status).toBe(200);
    expect(rd(TEMP_CSS)).toBe(CSS);
    expect(editor.history.dto().undo).toEqual([]);
    expect(editor.history.dto().redo).toHaveLength(1);

    failOn = TEMP_CSS;
    expect((await editor.redo({})).status).toBe(500);
    expect(rd(T)).toBe(tAfter);
    expect(rd(TEMP_CSS)).toBe(CSS);
    const r2 = await editor.redo({});
    expect(r2.status).toBe(200);
    expect(r2.body).toEqual({ files: [{ file: T, hash: sha(tAfter) }, { file: TEMP_CSS, hash: sha(cssAfter) }], undoId: (e.body as EditResponse).undoId });
    expect(rd(TEMP_CSS)).toBe(cssAfter);
  });

  it("a created copy is skipped when already gone", async () => {
    const c = await editor.edit({ copies: [{ from: T_COPY, to: PRIVATE }], edits: [] });
    expect(c.status).toBe(200);
    fs.rmSync(path.join(fx2.conf, PRIVATE));
    expect((await editor.undo({})).status).toBe(200);
    expect(fs.existsSync(path.join(fx2.conf, PRIVATE))).toBe(false);
  });
});
