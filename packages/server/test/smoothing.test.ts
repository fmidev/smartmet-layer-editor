import type { FastifyInstance } from "fastify";
import * as fs from "node:fs";
import type { AddressInfo } from "node:net";
import * as path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { applyJsonEdits, smoothingEdits } from "@smartmet-layer-editor/core";
import { createApp } from "../src/app.js";
import type { SmoothingDto, StatusDto } from "../src/dto.js";
import { newToken } from "../src/security.js";
import { writeFixture } from "./fixture.js";

const token = newToken();
let fx: ReturnType<typeof writeFixture>;
let app: FastifyInstance;
let port: number;
let base: string;

const C = "wms/customers/fmi";
const LAYER = `${C}/layers/smooth.json`;
const P = `${C}/products/smoothprod.json`;
const P2 = `${C}/products/smoothprod2.json`;
const G = `${C}/products/smoothgrid.json`;
const D = "dali/customers/fmi/products/smoothdali.json";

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
const q = encodeURIComponent;
const smoothing = (product: string, layer: (string | number)[]) => call("GET", `/api/smoothing?product=${q(product)}&layer=${q(JSON.stringify(layer))}`);
const read = (rel: string) => fs.readFileSync(path.join(fx.conf, rel), "utf8");

beforeAll(async () => {
  fx = writeFixture();
  fx.write(LAYER, JSON.stringify({ layer_type: "isoband", parameter: "Temperature", filter: { type: "gaussian", radius: 10 } }, null, 2) + "\n");
  fx.write(P, JSON.stringify({ title: "S", views: [{ layers: ["json:smooth.json", { layer_type: "isoline", subdivide: 1 }] }] }, null, 2) + "\n");
  fx.write(P2, JSON.stringify({ title: "S2", views: [{ layers: ["json:smooth.json"] }] }, null, 2) + "\n");
  fx.write(G, JSON.stringify({ title: "G", source: "grid", views: [{ layers: [{ layer_type: "isoband", smoother: { size: 2, degree: 2 } }] }] }, null, 2) + "\n");
  fx.write(D, JSON.stringify({ title: "D", views: [{ layers: [{ layer_type: "isoband", smoother: { method: "box" } }] }] }, null, 2) + "\n");
  ({ app } = await createApp({ conf: fx.conf, token, port: () => port, watch: false, log: () => {} }));
  await app.listen({ host: "127.0.0.1", port: 0 });
  port = (app.server.address() as AddressInfo).port;
  base = `http://127.0.0.1:${port}`;
  for (let i = 0; i < 400; i++) {
    if (((await call("GET", "/api/status")).body as StatusDto).index.state === "ready") break;
    await new Promise((r) => setTimeout(r, 25));
  }
});

afterAll(async () => {
  await app?.close();
  fx?.cleanup();
});

describe("GET /api/smoothing", () => {
  it("lists the stages with where they are written and where an edit would write", async () => {
    const r = await smoothing(P, ["views", 0, "layers", 0]);
    expect(r.status).toBe(200);
    const d = r.body as SmoothingDto;
    expect(d.layerType).toBe("isoband");
    expect(d.settings.map((s) => s.setting)).toEqual(["smoother", "sampling", "subdivide", "subdivide_min_cell_pixels", "filter"]);
    const filter = d.settings.find((s) => s.setting === "filter")!;
    expect(filter.value).toEqual({ type: "gaussian", radius: 10 });
    expect(filter.source?.file).toBe(LAYER);
    expect(filter.target).toMatchObject({ file: LAYER, path: ["filter"], exists: true });
    // a missing setting is added to the layer object, in the included file
    expect(d.settings.find((s) => s.setting === "smoother")!.target).toMatchObject({ file: LAYER, path: ["smoother"], exists: false });
    expect(d.hashes[LAYER]).toMatch(/^[0-9a-f]{64}$/);
    expect(d.usedBy?.[LAYER]?.map((e) => e.file).sort()).toEqual([P, P2]);
  });

  it("reports the smoothing rules and the schema checks of these settings only", async () => {
    const d = (await smoothing(P, ["views", 0, "layers", 1])).body as SmoothingDto;
    expect(d.issues.map((i) => i.code)).toEqual(["smoothing-no-effect"]);
    expect(d.settings.find((s) => s.setting === "subdivide")!.target).toMatchObject({ file: P, path: ["views", 0, "layers", 1, "subdivide"], exists: true });
    const g = (await smoothing(G, ["views", 0, "layers", 0])).body as SmoothingDto;
    expect(g.source).toBe("grid");
    expect(g.issues.map((i) => i.code)).toEqual(["smoothing-grid"]);
    const dali = (await smoothing(D, ["views", 0, "layers", 0])).body as SmoothingDto;
    expect(dali.issues.map((i) => i.code)).toEqual(["smoothing-no-effect"]);
  });

  it("the targets give edits that the edit endpoint writes", async () => {
    const d = (await smoothing(P, ["views", 0, "layers", 0])).body as SmoothingDto;
    const t = d.settings.find((s) => s.setting === "smoother")!.target!;
    const edits = smoothingEdits({ ok: true, ...t }, { method: "box", radius: 2 });
    const before = read(LAYER);
    expect(applyJsonEdits(before, edits).ok).toBe(true);
    const w = await call("POST", "/api/edit", { edits: [{ file: t.file, baseHash: d.hashes[t.file], json: edits }] });
    expect(w.status).toBe(200);
    expect(JSON.parse(read(LAYER)).smoother).toEqual({ method: "box", radius: 2 });
    expect((await call("POST", "/api/undo", {})).status).toBe(200);
    expect(read(LAYER)).toBe(before);
  });

  it("refuses other layers and bad parameters", async () => {
    expect((await smoothing(P, ["views", 0])).status).toBe(404);
    expect((await smoothing("wms/customers/fmi/products/nope.json", ["views", 0, "layers", 0])).status).toBe(404);
    expect((await call("GET", `/api/smoothing?product=${q(P)}&layer=notjson`)).status).toBe(400);
  });
});
