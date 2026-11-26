import type { FastifyInstance } from "fastify";
import { createHash } from "node:crypto";
import * as fs from "node:fs";
import type { AddressInfo } from "node:net";
import * as path from "node:path";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { createApp } from "../src/app.js";
import type { HistoryDto, ScaleDto, StatusDto, StylesDto } from "../src/dto.js";
import { newToken } from "../src/security.js";
import { writeFixture } from "./fixture.js";

const token = newToken();
let fx: ReturnType<typeof writeFixture>;
let app: FastifyInstance;
let port: number;
let base: string;

const L = "wms/customers/fmi/layers/isobands/scale.json";
const CSSF = "wms/customers/fmi/layers/isobands/scale.css";
const P = "wms/customers/fmi/products/scaleprod.json";
const P2 = "wms/customers/fmi/products/scaleprod2.json";
const S = "wms/customers/fmi/products/styled.json";
const V = "wms/customers/fmi/products/scalevar.json";

const LAYER = JSON.stringify({
  layer_type: "isoband",
  qid: "t",
  css: "isobands/scale.css",
  isobands: [
    { lolimit: 0, hilimit: 10, qid: "T_0_10", attributes: { class: "T_0_10" } },
    { lolimit: 10, hilimit: 20, qid: "T_10_20", attributes: { class: "T_10_20" } },
  ],
}, null, 2) + "\n";
const CSS = ".T_0_10 { fill: #0000ff; }\n.T_10_20 { fill: #ff0000; }\n.T_20_30 { fill: #00ff00; }\n";

const sha = (b: Uint8Array | string) => createHash("sha256").update(b).digest("hex");
const abs = (rel: string) => path.join(fx.conf, rel);
const read = (rel: string) => fs.readFileSync(abs(rel), "utf8");
const q = encodeURIComponent;

async function call(method: string, p: string, body?: unknown): Promise<{ status: number; body: any }> {
  const h: Record<string, string> = { authorization: `Bearer ${token}` };
  if (body !== undefined) h["content-type"] = "application/json";
  const r = await fetch(`${base}${p}`, { method, headers: h, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) });
  const text = await r.text();
  let parsed: any;
  try {
    parsed = JSON.parse(text);
  } catch {
    parsed = undefined;
  }
  return { status: r.status, body: parsed };
}
const get = (p: string) => call("GET", p);
const post = (p: string, body: unknown) => call("POST", p, body);
const layerTarget = { product: P, layer: ["views", 0, "layers", 0] };
const scaleOf = async (t = `product=${q(P)}&layer=${q(JSON.stringify(layerTarget.layer))}`) => (await get(`/api/scale?${t}`)).body as ScaleDto;

beforeAll(async () => {
  fx = writeFixture();
  fx.write(L, LAYER);
  fx.write(CSSF, CSS);
  fx.write(P, JSON.stringify({ title: "S", views: [{ layers: ["json:isobands/scale.json"] }] }, null, 2) + "\n");
  // another product: its own isoband layer uses class T_20_30 of the same CSS file
  fx.write(P2, JSON.stringify({ title: "S2", views: [{ layers: [{ layer_type: "isoband", css: "isobands/scale.css",
    isobands: [{ lolimit: 20, hilimit: 30, attributes: { class: "T_20_30" } }] }] }] }, null, 2) + "\n");
  fx.write(S, JSON.stringify({ title: "St", views: [{ layers: [{ qid: "a", layer_type: "isoband" }] }],
    styles: [{ name: "s1", layers: [{ qid: "a", css: "x.css" }, { qid: "nope", css: "y.css" }] }] }, null, 2) + "\n");
  fx.write(V, JSON.stringify({ title: "V", views: [{ layers: [{ qid: "iso", layer_type: "isoline", isolines: { startvalue: 0, endvalue: 10, interval: 1 } }] }],
    variants: [{ name: "fmi:v1", title: "V1" }, { name: "fmi:v2", title: "V2", "iso.isolines": [{ value: 5 }] }] }, null, 2) + "\n");
  const C = "wms/customers/fmi";
  const bands = (pre: string) => JSON.stringify([0, 10].map((lo) => ({ lolimit: lo, hilimit: lo + 10, qid: `${pre}_${lo}_${lo + 10}`, attributes: { class: `${pre}_${lo}_${lo + 10}` } })), null, 2) + "\n";
  const rules = (pre: string) => `.${pre}_0_10 { fill: #000; }\n.${pre}_10_20 { fill: #fff; }\n`;
  const prod = (css: string, b: string, extra = {}) => JSON.stringify({ title: "x", views: [{ layers: [{ layer_type: "isoband", css, isobands: `json:${b}`, ...extra }] }] }, null, 2) + "\n";
  // B2 is used by two products with the same CSS; B3 by two products with different CSS files
  fx.write(`${C}/layers/b2.json`, bands("A"));
  fx.write(`${C}/layers/c2.css`, rules("A"));
  fx.write(`${C}/products/p4.json`, prod("c2.css", "b2.json"));
  fx.write(`${C}/products/p5.json`, prod("c2.css", "b2.json"));
  fx.write(`${C}/layers/b3.json`, bands("Q"));
  fx.write(`${C}/layers/c3.css`, rules("Q"));
  fx.write(`${C}/layers/c4.css`, rules("Q"));
  fx.write(`${C}/products/p6.json`, prod("c3.css", "b3.json"));
  fx.write(`${C}/products/p7.json`, prod("c4.css", "b3.json"));
  // autoclass bands on the shared CSS (P2 uses T_20_30); a point band; isolines with widths
  fx.write(`${C}/products/p8.json`, JSON.stringify({ title: "a", views: [{ layers: [{ layer_type: "isoband", css: "isobands/scale.css", autoclass: "T_{}_{}",
    isobands: [{ lolimit: 30, hilimit: 40 }, { value: 45 }] }] }] }, null, 2) + "\n");
  fx.write(`${C}/layers/w.css`, ".w1 { stroke: #000; stroke-width: 2; }\n");
  fx.write(`${C}/products/p9.json`, JSON.stringify({ title: "w", views: [{ layers: [{ layer_type: "isoline", css: "w.css",
    isolines: [{ value: 0, attributes: { class: "w1" } }, { value: 5, attributes: { "stroke-width": "1" } }] }] }] }, null, 2) + "\n");
  // the second layer's bands are copied by ref: from the first's; the third copies a single band
  fx.write(`${C}/products/p10.json`, JSON.stringify({ title: "r", views: [{ layers: [
    { layer_type: "isoband", isobands: [{ lolimit: 0, hilimit: 1 }, { lolimit: 1, hilimit: 2 }] },
    { layer_type: "isoband", isobands: "ref:views[0].layers[0].isobands" },
    { layer_type: "isoband", isobands: [{ lolimit: 5, hilimit: 6 }, "ref:views[0].layers[0].isobands[1]"] },
  ] }] }, null, 2) + "\n");
  ({ app } = await createApp({ conf: fx.conf, token, port: () => port, watch: false, log: () => {} }));
  await app.listen({ host: "127.0.0.1", port: 0 });
  port = (app.server.address() as AddressInfo).port;
  base = `http://127.0.0.1:${port}`;
  for (let i = 0; i < 400; i++) {
    if (((await get("/api/status")).body as StatusDto).index.state === "ready") break;
    await new Promise((r) => setTimeout(r, 25));
  }
});

afterAll(async () => {
  await app?.close();
  fx?.cleanup();
});

beforeEach(async () => {
  for (;;) {
    const h = (await get("/api/history")).body as HistoryDto;
    if (h.undo.length === 0) return;
    if ((await post("/api/undo", {})).status !== 200) throw new Error("undo failed");
  }
});

describe("scale api", () => {
  it("scale route returns bands", async () => {
    const s = await scaleOf();
    expect(s.kind).toBe("isoband");
    expect(s.bands).toHaveLength(2);
    expect(s.bands[0]).toMatchObject({ lo: 0, hi: 10, qid: "T_0_10", className: "T_0_10", colourSource: "css",
      fill: { kind: "rgba", hex: "#0000ff", alpha: 1 }, source: { file: L, line: 6 }, path: ["isobands", 0], hasAttributes: true });
    expect(s.cssFile).toBe(CSSF);
    expect(s.pattern).toEqual({ qid: "T_{}_{}", className: "T_{}_{}" });
    expect(Object.keys(s.hashes).sort()).toEqual([CSSF, L, P].sort());
    expect(s.hashes[L]).toBe(sha(read(L)));
    expect(s.usedBy?.[CSSF].map((p) => p.file).sort()).toEqual([P, P2, "wms/customers/fmi/products/p8.json"].sort());
    expect(s.issues.some((i) => i.code === "scale-css-unused")).toBe(true);
    expect(s.product).toBe(P);

    // the layer file itself: CSS context from the products using it
    const f = (await get(`/api/scale?file=${q(L)}`)).body as ScaleDto;
    expect(f.bands).toHaveLength(2);
    expect(f.contexts).toEqual([{ product: P, name: "scaleprod", cssFile: CSSF }]);
    expect((await get(`/api/scale?file=${q(CSSF)}`)).status).toBe(404);
    expect((await get(`/api/scale?product=${q(P)}&layer=${q("[\"views\",0]")}`)).status).toBe(404);
    expect((await get(`/api/scale?product=${q(P)}&layer=nope`)).status).toBe(400);
  });

  it("split runs on the server and writes one undoable batch", async () => {
    const s = await scaleOf();
    const before = read(L);
    const r = await post("/api/scale/op", { target: layerTarget, op: "split", args: { index: 0, at: 5 }, baseHashes: s.hashes, label: "Split" });
    expect(r.status).toBe(200);
    expect(r.body.files.map((f: { file: string }) => f.file)).toContain(L);
    const after = (await scaleOf()).bands.map((b) => [b.lo, b.hi, b.qid]);
    expect(after).toEqual([[0, 5, "T_0_5"], [5, 10, "T_5_10"], [10, 20, "T_10_20"]]);
    expect(read(CSSF)).toContain(".T_0_5");
    const h = (await get("/api/history")).body as HistoryDto;
    expect(h.undo[0]).toMatchObject({ label: "Split" });
    expect(h.undo[0].files.sort()).toEqual([CSSF, L].sort());
    expect((await post("/api/undo", {})).status).toBe(200);
    expect(read(L)).toBe(before);
  });

  it("densify splits every band into equal parts and colours them towards the next band, as one batch", async () => {
    const s = await scaleOf();
    const before = read(L), beforeCss = read(CSSF);
    const r = await post("/api/scale/op", { target: layerTarget, op: "densify", args: { parts: 2 }, baseHashes: s.hashes, label: "Densify" });
    expect(r.status).toBe(200);
    const after = await scaleOf();
    expect(after.bands.map((b) => [b.lo, b.hi, b.qid])).toEqual([[0, 5, "T_0_5"], [5, 10, "T_5_10"], [10, 15, "T_10_15"], [15, 20, "T_15_20"]]);
    // the first piece keeps the band's colour; the second goes towards the next band's
    expect(after.bands[0]!.fill?.hex).toBe("#0000ff");
    expect(after.bands[2]!.fill?.hex).toBe("#ff0000");
    expect(after.bands[1]!.fill?.hex).not.toBe("#0000ff");
    // the last band has no next colour: its pieces keep it
    expect(after.bands[3]!.fill?.hex).toBe("#ff0000");
    const h = (await get("/api/history")).body as HistoryDto;
    expect(h.undo[0]).toMatchObject({ label: "Densify" });
    expect((await post("/api/undo", {})).status).toBe(200);
    expect(read(L)).toBe(before);
    expect(read(CSSF)).toBe(beforeCss);
    expect((await post("/api/scale/op", { target: layerTarget, op: "densify", args: { parts: 7 }, baseHashes: s.hashes })).status).toBe(400);
  });

  it("usage: the scales the customer's products use for the parameter", async () => {
    const r = await get(`/api/scale/usage?product=${q(P)}&layer=${q(JSON.stringify(layerTarget.layer))}`);
    expect(r.status).toBe(200);
    // the fixture's layer has no parameter
    expect(r.body).toEqual({ scales: [] });
    // three products with Temperature: two use one include, one has its own bands
    const TI = "wms/customers/fmi/layers/isobands/temp.json";
    const U = ["u1", "u2", "u3"].map((n) => `wms/customers/fmi/products/${n}.json`);
    fx.write(TI, JSON.stringify([{ lolimit: 0, hilimit: 5, attributes: { fill: "#ff0000" } }]));
    const prod = (iso: unknown) => JSON.stringify({ title: "U", views: [{ layers: [{ layer_type: "isoband", parameter: "Temperature", isobands: iso }] }] });
    fx.write(U[0]!, prod("json:isobands/temp.json"));
    fx.write(U[1]!, prod("json:isobands/temp.json"));
    fx.write(U[2]!, prod([{ lolimit: 0, hilimit: 10, attributes: { fill: "#00ff00" } }]));
    try {
      const u = await get(`/api/scale/usage?product=${q(U[2]!)}&layer=${q(JSON.stringify(["views", 0, "layers", 0]))}`);
      expect(u.status).toBe(200);
      expect(u.body.parameter).toBe("Temperature");
      expect(u.body.scales.map((x: { label: string; count: number; current?: true }) => [x.label, x.count, x.current ?? false]))
        .toEqual([[TI, 2, false], ["written in u3", 1, true]]);
      expect(u.body.scales[0].source).toEqual({ product: U[0], layer: ["views", 0, "layers", 0] });
    } finally {
      for (const f of [TI, ...U]) fs.rmSync(abs(f));
    }
  });

  it("palette edits the CSS rules", async () => {
    const s = await scaleOf();
    const r = await post("/api/scale/op", { target: layerTarget, op: "palette", args: { stops: ["#000000", "#ffffff"] }, baseHashes: s.hashes });
    expect(r.status).toBe(200);
    expect(read(CSSF)).toBe(".T_0_10 { fill: #000000; }\n.T_10_20 { fill: #ffffff; }\n.T_20_30 { fill: #00ff00; }\n");
  });

  it("refuses a changed file (409), a refused op (422) and bad requests (400)", async () => {
    const s = await scaleOf();
    const stale = { ...s.hashes, [L]: "0".repeat(64) };
    const c = await post("/api/scale/op", { target: layerTarget, op: "merge", args: { index: 0 }, baseHashes: stale });
    expect(c.status).toBe(409);
    expect(c.body).toMatchObject({ error: "conflict", file: L });
    // a touched file missing from baseHashes is a conflict too
    const { [CSSF]: _css, ...noCss } = s.hashes;
    expect((await post("/api/scale/op", { target: layerTarget, op: "palette", args: { stops: ["#000", "#fff"] }, baseHashes: noCss })).status).toBe(409);
    const refused = await post("/api/scale/op", { target: layerTarget, op: "split", args: { index: 0, at: 50 }, baseHashes: s.hashes });
    expect(refused.status).toBe(422);
    expect(refused.body).toMatchObject({ error: "refused", file: P });
    expect(refused.body.reason).toMatch(/not inside the band/);
    expect((await post("/api/scale/op", { target: layerTarget, op: "zap", args: {}, baseHashes: s.hashes })).status).toBe(400);
    expect((await post("/api/scale/op", { target: layerTarget, op: "split", args: { index: -1, at: 5 }, baseHashes: s.hashes })).status).toBe(400);
    expect(((await get("/api/history")).body as HistoryDto).undo).toHaveLength(0);
  });

  it("regenerate refuses renaming a class another product's scale uses", async () => {
    // rename T_{}_{} → X_{}_{} would move .T_0_10 / .T_10_20 only; the other product uses T_20_30: allowed
    const s = await scaleOf();
    const ok = await post("/api/scale/op", { target: layerTarget, op: "regenerate", args: { pattern: { qid: "X_{}_{}", className: "X_{}_{}" } }, baseHashes: s.hashes });
    expect(ok.status).toBe(200);
    expect(read(CSSF)).toContain(".X_0_10");
    expect(read(CSSF)).toContain(".T_20_30");
    await post("/api/undo", {});
    fx.write(L, LAYER.replace(/"T_10_20"\n/g, '"T_20_30"\n')); // band 2 now uses the other product's class
    const s3 = await scaleOf();
    const r = await post("/api/scale/op", { target: layerTarget, op: "regenerate", args: { pattern: { qid: "Y_{}_{}", className: "Y_{}_{}" } }, baseHashes: s3.hashes });
    expect(r.status).toBe(422);
    expect(r.body.reason).toMatch(/T_20_30/);
    fx.write(L, LAYER);
  });

  it("generator edits and variant-substituted scales are refused", async () => {
    const t = { product: V, layer: ["views", 0, "layers", 0] };
    const base = (await get(`/api/scale?product=${q(V)}&layer=${q(JSON.stringify(t.layer))}&variant=0`)).body as ScaleDto;
    expect(base.kind).toBe("isoline-generator");
    expect(base.generator).toEqual({ startvalue: 0, endvalue: 10, interval: 1 });
    expect(base.readOnly).toBeUndefined();
    const r = await post("/api/scale/op", { target: { ...t, variant: 0 }, op: "generator", args: { key: "interval", value: 2 }, baseHashes: base.hashes });
    expect(r.status).toBe(200);
    expect(JSON.parse(read(V)).views[0].layers[0].isolines.interval).toBe(2);
    const v2 = (await get(`/api/scale?product=${q(V)}&layer=${q(JSON.stringify(t.layer))}&variant=1`)).body as ScaleDto;
    expect(v2.kind).toBe("isoline");
    expect(v2.readOnly).toMatch(/variant/);
    const refused = await post("/api/scale/op", { target: { ...t, variant: 1 }, op: "insert", args: { index: 0, value: 1 }, baseHashes: v2.hashes });
    expect(refused.status).toBe(422);
  });

  it("styles route lists overrides with their base layers and unmatched qids", async () => {
    const r = (await get(`/api/styles?product=${q(S)}`)).body as StylesDto;
    expect(r.styles).toHaveLength(1);
    const [a, nope] = r.styles[0].overrides;
    expect(a).toMatchObject({ qid: "a", path: ["styles", 0, "layers", 0], value: { qid: "a", css: "x.css" }, source: { file: S },
      base: { path: ["views", 0, "layers", 0], layerType: "isoband", qid: "a", source: { file: S } } });
    expect(a.source?.line).toBeGreaterThan(1);
    expect(nope).toMatchObject({ qid: "nope", issue: "style-qid-unmatched" });
    expect(nope.base).toBeUndefined();
    expect((await get(`/api/styles?product=${q("wms/customers/fmi/products/none.json")}`)).status).toBe(404);
  });

  const C = "wms/customers/fmi";
  const L0 = ["views", 0, "layers", 0];
  const scaleIn = async (p: string) => (await get(`/api/scale?product=${q(p)}&layer=${q(JSON.stringify(L0))}`)).body as ScaleDto;
  const opIn = async (p: string, op: string, args: unknown) => post("/api/scale/op", { target: { product: p, layer: L0 }, op, args, baseHashes: (await scaleIn(p)).hashes });

  it("point bands are flagged with their value", async () => {
    const s = await scaleIn(`${C}/products/p8.json`);
    expect(s.bands[0].point).toBeUndefined();
    expect(s.bands[1]).toMatchObject({ point: true, value: 45, lo: 45, hi: 45 });
  });

  it("a bands file shared with the same CSS renames; with another CSS it is refused", async () => {
    const ok = await opIn(`${C}/products/p4.json`, "regenerate", { pattern: { qid: "B_{}_{}", className: "B_{}_{}" } });
    expect(ok.status).toBe(200);
    expect(read(`${C}/layers/c2.css`)).toContain(".B_0_10");
    await post("/api/undo", {});
    const no = await opIn(`${C}/products/p6.json`, "regenerate", { pattern: { qid: "B_{}_{}", className: "B_{}_{}" } });
    expect(no.status).toBe(422);
    expect(no.body.reason).toMatch(/Q_0_10|Q_10_20/);
  });

  it("shift is refused when an autoclass would move onto a class another product uses", async () => {
    const r = await opIn(`${C}/products/p8.json`, "shift", { delta: -10, from: 0, to: 1 });
    expect(r.status).toBe(422);
    expect(r.body.reason).toMatch(/T_20_30/);
  });

  it("bands copied by ref: say where the original is", async () => {
    const R = "wms/customers/fmi/products/p10.json";
    const at = (i: number) => scaleOf(`product=${q(R)}&layer=${q(JSON.stringify(["views", 0, "layers", i]))}`);
    const own = await at(0);
    expect(own.copiedFrom).toBeUndefined();
    expect(own.bands.every((b) => b.source.via === undefined)).toBe(true);
    const copied = await at(1);
    expect(copied.copiedFrom).toMatchObject({ file: R, via: "ref" });
    expect(copied.copiedFrom!.line).toBe(own.bands[0].source.line! - 1);
    // the edit lands on the original
    expect(copied.bands[0].source.file).toBe(R);
    const single = await at(2);
    expect(single.copiedFrom).toBeUndefined();
    expect(single.bands.map((b) => b.source.via)).toEqual([undefined, "ref"]);
  });

  it("stroke widths are reported and written where they live", async () => {
    const P9 = `${C}/products/p9.json`;
    const s = await scaleIn(P9);
    expect(s.bands.map((b) => [b.strokeWidth, b.strokeWidthSource])).toEqual([["2", "css"], ["1", "inline"]]);
    expect((await opIn(P9, "strokeWidth", { index: 0, value: "3" })).status).toBe(200);
    expect(read(`${C}/layers/w.css`)).toBe(".w1 { stroke: #000; stroke-width: 3; }\n");
    expect((await opIn(P9, "strokeWidth", { index: 1, value: "0.5" })).status).toBe(200);
    expect(JSON.parse(read(P9)).views[0].layers[0].isolines[1].attributes["stroke-width"]).toBe("0.5");
  });
});

