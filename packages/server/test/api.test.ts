import type { FastifyInstance } from "fastify";
import * as fs from "node:fs";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createApp } from "../src/app.js";
import type { DependentsDto, FileDto, IncludesDto, OutlineDto, ProblemsDto, ProductDto, SearchDto, StatusDto, TreeDto } from "../src/dto.js";
import { newToken } from "../src/security.js";
import type { CheckoutState } from "../src/state.js";
import { BROKEN, writeFixture } from "./fixture.js";

const token = newToken();
let fx: ReturnType<typeof writeFixture>;
let app: FastifyInstance;
let state: CheckoutState;
let port: number;
let base: string;
const logged: unknown[] = [];

/** Every response body of this file, for the leak test: [path, text]. */
const bodies: [string, string][] = [];

async function get(path: string, b = base): Promise<{ status: number; body: any; text: string }> {
  const r = await fetch(`${b}${path}`, { headers: { authorization: `Bearer ${token}` } });
  const text = await r.text();
  bodies.push([path, text]);
  let body: any;
  try {
    body = JSON.parse(text);
  } catch {
    body = undefined;
  }
  return { status: r.status, body, text };
}

const q = (rel: string) => encodeURIComponent(rel);

async function waitReady(b = base) {
  for (let i = 0; i < 200; i++) {
    const s = (await get("/api/status", b)).body as StatusDto;
    if (s.index.state === "ready") return s;
    await new Promise((r) => setTimeout(r, 25));
  }
  throw new Error("index not ready");
}

beforeAll(async () => {
  fx = writeFixture();
  ({ app, state } = await createApp({ conf: fx.conf, token, port: () => port, watch: false, log: (e) => logged.push(e) }));
  app.get("/api/boom", async () => {
    throw new Error(`ENOENT: no such file or directory, open '${fx.conf}/wms/x.json'`);
  });
  await app.listen({ host: "127.0.0.1", port: 0 });
  port = (app.server.address() as AddressInfo).port;
  base = `http://127.0.0.1:${port}`;
});

afterAll(async () => {
  await app?.close();
  fx?.cleanup();
});

describe("api", () => {
  it("tree lists products, layer files and resources", async () => {
    await waitReady();
    const { status, body } = await get("/api/tree");
    expect(status).toBe(200);
    const tree = body as TreeDto;
    expect(tree.checkout).toBe(fx.conf);
    expect(tree.roots.map((r) => r.root)).toEqual(["wms", "dali"]);
    const wms = tree.roots[0];
    expect(wms.resources).toEqual(["wms/resources/shared.css"]);
    expect(wms.customers.map((c) => c.name)).toEqual(["fmi"]);
    const fmi = wms.customers[0];
    expect(fmi.products.map((p) => p.file)).toEqual([
      "wms/customers/fmi/products/broken.json",
      "wms/customers/fmi/products/latin1.json",
      "wms/customers/fmi/products/temperature.json",
      "wms/customers/fmi/products/variants.json",
    ]);
    const temp = fmi.products.find((p) => p.name === "temperature")!;
    expect(temp).toEqual({ file: "wms/customers/fmi/products/temperature.json", name: "temperature", layerName: "fmi:temperature", errors: 0, warnings: 0 });
    expect(fmi.products.find((p) => p.name === "broken")!.errors).toBeGreaterThan(0);
    expect(fmi.layerFiles).toEqual([
      "wms/customers/fmi/layers/isobands/t-copy.json",
      "wms/customers/fmi/layers/isobands/t.json",
      "wms/customers/fmi/layers/temp.css",
    ]);
    expect(tree.roots[1].customers[0].products).toEqual([{ file: "dali/customers/fmi/products/d.json", name: "d", errors: 0, warnings: 0 }]);

    const s = (await get("/api/status")).body as StatusDto;
    expect(s.checkout).toBe(fx.conf);
    expect(s.roots).toEqual(["wms", "dali"]);
    expect(s.index.state).toBe("ready");
    expect(s.index.done).toBe(s.index.total);
    expect(s.index.total).toBe(5);
    expect(typeof s.index.builtAt).toBe("string");
  });

  it("product shows raw, resolved and outline with sources", async () => {
    const { status, body } = await get(`/api/product?file=${q("wms/customers/fmi/products/temperature.json")}`);
    expect(status).toBe(200);
    const p = body as ProductDto;
    expect(p.product).toMatchObject({ file: "wms/customers/fmi/products/temperature.json", name: "temperature", root: "wms", customer: "fmi", layerName: "fmi:temperature" });
    expect(p.hasVariants).toBe(false);
    expect(p.raw.sourceLines.length).toBe(p.raw.text.split("\n").length);
    expect(p.raw.text).toContain('"title": "Temperature"');
    expect(p.layers).toHaveLength(1);
    const [layer] = p.layers;
    expect(layer.name).toBe("fmi:temperature");
    expect(layer.title).toBe("Temperature");
    expect(layer.resolved!.text).toContain('"layer_type": "isoband"');
    for (const s of layer.resolved!.spans) {
      expect(s.source.file.startsWith("/")).toBe(false);
      expect(["wms/customers/fmi/products/temperature.json", "wms/customers/fmi/layers/isobands/t.json"]).toContain(s.source.file);
    }
    expect(layer.outline).toHaveLength(1);
    const view = layer.outline[0];
    expect(view.kind).toBe("view");
    expect(view.source).toEqual({ file: "wms/customers/fmi/products/temperature.json", line: 4 });
    const inc = view.children[0];
    expect(inc.kind).toBe("layer");
    expect(inc.path).toEqual(["views", 0, "layers", 0]);
    expect(inc.layerType).toBe("isoband");
    expect(inc.parameter).toBe("Temperature");
    expect(inc.source).toEqual({ file: "wms/customers/fmi/layers/isobands/t.json", line: 2, via: "include" });
    // The span covers the layer object in the resolved text.
    const [from, to] = inc.span!;
    const shown = layer.resolved!.text.slice(from, to);
    expect(shown.startsWith("{")).toBe(true);
    expect(shown).toContain('"layer_type": "isoband"');
    // Only infos: the isobands layer has no bands for temp.css's classes.
    expect(p.issues.map((i) => [i.severity, i.code, i.file])).toEqual([
      ["info", "scale-css-unused", "wms/customers/fmi/layers/temp.css"],
      ["info", "scale-css-unused", "wms/customers/fmi/layers/temp.css"],
    ]);
  });

  it("variants product lists its layers", async () => {
    const { status, body } = await get(`/api/product?file=${q("wms/customers/fmi/products/variants.json")}`);
    expect(status).toBe(200);
    const p = body as ProductDto;
    expect(p.hasVariants).toBe(true);
    expect(p.layers.map((l) => l.name)).toEqual(["fmi:v1", "fmi:v2"]);
    expect(p.layers.map((l) => l.title)).toEqual(["Variant 1", "Variant 2"]);
    expect(p.layers[0].outline[0].children[0].qid).toBe("l1");
    const dali = (await get(`/api/product?file=${q("dali/customers/fmi/products/d.json")}`)).body as ProductDto;
    expect(dali.product).toMatchObject({ root: "dali", customer: "fmi", name: "d" });
    expect(dali.product.layerName).toBeUndefined();
    expect(dali.layers).toHaveLength(1);
    expect(dali.layers[0].title).toBe("Dali");
  });

  it("broken product", async () => {
    const broken = await get(`/api/product?file=${q("wms/customers/fmi/products/broken.json")}`);
    expect(broken.status).toBe(200);
    const b = broken.body as ProductDto;
    expect(b.raw.text).toBe(BROKEN);
    expect(b.raw.sourceLines.length).toBe(BROKEN.split("\n").length);
    const syntax = b.issues.find((i) => i.code === "json-syntax");
    expect(syntax).toMatchObject({ severity: "error", file: "wms/customers/fmi/products/broken.json", line: 3 });

    const latin = await get(`/api/product?file=${q("wms/customers/fmi/products/latin1.json")}`);
    expect(latin.status).toBe(200);
    const l = latin.body as ProductDto;
    expect(l.raw).toEqual({ text: "", sourceLines: [] });
    expect(l.issues.filter((i) => i.code === "file-not-utf8")).toEqual([
      expect.objectContaining({ file: "wms/customers/fmi/products/latin1.json" }),
    ]);

    expect((await get(`/api/product?file=${q("wms/customers/fmi/products/missing.json")}`)).status).toBe(404);
    expect((await get(`/api/product?file=${q("wms/../x")}`)).status).toBe(400);
    expect((await get(`/api/product`)).status).toBe(400);
    expect((await get(`/api/product?file=${q("wms/customers/fmi/layers/isobands/t.json")}`)).status).toBe(404);
    expect((await get(`/api/product?file=${q("wms/customers/fmi/layers/temp.css")}`)).status).toBe(404);
  });

  it("file shows compact JSON, issues, usedBy and duplicates", async () => {
    await waitReady();
    const { status, body } = await get(`/api/file?file=${q("wms/customers/fmi/layers/isobands/t.json")}`);
    expect(status).toBe(200);
    const f = body as FileDto;
    expect(f.file).toBe("wms/customers/fmi/layers/isobands/t.json");
    expect(f.kind).toBe("json");
    expect(f.text).toContain('"layer_type": "isoband"');
    expect(f.compact!.text).toContain("// isobands for temperature");
    expect(f.compact!.sourceLines.length).toBe(f.compact!.text.split("\n").length);
    expect(f.issues).toEqual([]);
    expect(f.usedBy!.map((p) => p.file)).toEqual(["wms/customers/fmi/products/temperature.json"]);
    expect(f.usedBy![0]).toMatchObject({ name: "temperature", layerName: "fmi:temperature", errors: 0, warnings: 0 });
    expect(f.duplicates).toEqual(["wms/customers/fmi/layers/isobands/t-copy.json"]);

    const css = (await get(`/api/file?file=${q("wms/customers/fmi/layers/temp.css")}`)).body as FileDto;
    expect(css.kind).toBe("css");
    expect(css.compact).toBeUndefined();
    expect(css.duplicates).toEqual([]);

    const bad = (await get(`/api/file?file=${q("wms/customers/fmi/products/broken.json")}`)).body as FileDto;
    expect(bad.issues.map((i) => [i.code, i.file, i.line])).toEqual([["json-syntax", "wms/customers/fmi/products/broken.json", 3]]);

    const latin = (await get(`/api/file?file=${q("wms/customers/fmi/products/latin1.json")}`)).body as FileDto;
    expect(latin.text).toBeUndefined();
    expect(latin.issues.map((i) => [i.code, i.file])).toEqual([["file-not-utf8", "wms/customers/fmi/products/latin1.json"]]);

    expect((await get(`/api/file?file=${q("wms/customers/fmi/layers/none.json")}`)).status).toBe(404);
    expect((await get(`/api/file?file=${q("/etc/passwd")}`)).status).toBe(400);
    expect((await get(`/api/file?file=${q("wms/customers")}`)).status).toBe(404);
  });

  it("file over 2 MiB is tooLarge", async () => {
    fx.write("wms/resources/big.svg", "<svg>" + " ".repeat(2 * 1024 * 1024) + "</svg>\n");
    const f = (await get(`/api/file?file=${q("wms/resources/big.svg")}`)).body as FileDto;
    expect(f).toMatchObject({ file: "wms/resources/big.svg", kind: "svg", tooLarge: true, issues: [] });
    expect(f.text).toBeUndefined();
    fx.write("wms/resources/small.svg", "<svg/>\n");
    const s = (await get(`/api/file?file=${q("wms/resources/small.svg")}`)).body as FileDto;
    expect(s.tooLarge).toBeUndefined();
    expect(s.text).toBe("<svg/>\n");
  });

  it("search and problems", async () => {
    await waitReady();
    const s = (await get("/api/search?q=temperature&limit=5")).body as SearchDto;
    expect(s.indexing).toBe(false);
    expect(s.hits.length).toBeGreaterThan(0);
    expect(s.hits.length).toBeLessThanOrEqual(5);
    expect(s.hits.some((h) => h.file === "wms/customers/fmi/products/temperature.json")).toBe(true);
    const c = (await get("/api/search?q=fmi")).body as SearchDto;
    expect(c.hits.find((h) => h.kind === "customer")!.file).toBeUndefined();

    const p = (await get("/api/problems")).body as ProblemsDto;
    expect(p.indexing).toBe(false);
    expect(p.products.map((x) => x.file)).toEqual(["wms/customers/fmi/products/broken.json", "wms/customers/fmi/products/latin1.json"]);
    expect(p.products[0]).toMatchObject({ root: "wms", customer: "fmi", name: "broken", layerName: "fmi:broken", infos: 0 });
    expect(p.products[0].codes["json-syntax"]).toBe(1);
  });

  it("events stream", async () => {
    const ctl = new AbortController();
    const r = await fetch(`${base}/api/events?token=${token}`, { signal: ctl.signal });
    expect(r.status).toBe(200);
    expect(r.headers.get("content-type")).toMatch(/^text\/event-stream/);
    expect(r.headers.get("x-content-type-options")).toBe("nosniff");
    const reader = r.body!.getReader();
    const got = new Promise<string>((resolve) => {
      let text = "";
      const pump = (): Promise<void> =>
        reader.read().then(({ value, done }) => {
          if (done) return resolve(text);
          text += new TextDecoder().decode(value);
          if (text.includes("\n\n") && text.includes("data:")) return resolve(text);
          return pump();
        });
      pump().catch(() => resolve(text));
    });
    // A rebuild sends index events to every subscriber.
    state.rebuild();
    const text = await got;
    ctl.abort();
    const line = text.split("\n").find((l) => l.startsWith("data: "))!;
    expect(JSON.parse(line.slice("data: ".length))).toMatchObject({ type: "index", state: "building" });
    await waitReady();
  });

  it("errors do not leak their message", async () => {
    const r = await get("/api/boom");
    expect(r.status).toBe(500);
    expect(r.body).toEqual({ error: "Internal error" });
    expect(logged).toHaveLength(1);
    expect(String(logged[0])).toContain(fx.conf);
  });

  it("answers while indexing", async () => {
    let release!: () => void;
    const held = new Promise<void>((r) => (release = r));
    let p2 = 0;
    // buildCheckoutIndex pauses after every 10 products: enough products that it holds mid-build.
    for (let i = 0; i < 12; i++) fx.write(`wms/customers/many/products/p${i}.json`, '{ "title": "P" }\n');
    const { app: a2 } = await createApp({ conf: fx.conf, token, port: () => p2, watch: false, pause: () => held, log: () => {} });
    try {
      await a2.listen({ host: "127.0.0.1", port: 0 });
      p2 = (a2.server.address() as AddressInfo).port;
      const b2 = `http://127.0.0.1:${p2}`;
      const timed = async (path: string) => {
        const t = Date.now();
        const r = await get(path, b2);
        expect(Date.now() - t, path).toBeLessThan(500);
        expect(r.status, path).toBe(200);
        return r.body;
      };
      const status = (await timed("/api/status")) as StatusDto;
      expect(status.index.state).toBe("building");
      expect(status.index.total).toBe(17);
      expect(status.index.done).toBeLessThan(17);
      const tree = (await timed("/api/tree")) as TreeDto;
      expect(tree.roots[0].customers[0].products[0].errors).toBeUndefined();
      expect(await timed("/api/search?q=fmi")).toEqual({ hits: [], indexing: true });
      expect(await timed("/api/problems")).toEqual({ products: [], indexing: true });
      const f = (await timed(`/api/file?file=${q("wms/customers/fmi/layers/isobands/t.json")}`)) as FileDto;
      expect(f.usedBy).toBeUndefined();
      expect(f.duplicates).toBeUndefined();
    } finally {
      release();
      await a2.close();
    }
  });

  it("serves the UI from uiDir", async () => {
    const ui = `${fx.tmp}/ui`;
    fs.mkdirSync(ui);
    fs.writeFileSync(`${ui}/index.html`, "<!doctype html><title>Slayer</title>\n");
    let p3 = 0;
    const { app: a3 } = await createApp({ conf: fx.conf, token, port: () => p3, watch: false, uiDir: ui, log: () => {} });
    try {
      await a3.listen({ host: "127.0.0.1", port: 0 });
      p3 = (a3.server.address() as AddressInfo).port;
      const r = await fetch(`http://127.0.0.1:${p3}/`);
      expect(r.status).toBe(200);
      expect(await r.text()).toContain("<title>Slayer</title>");
      expect((await fetch(`http://127.0.0.1:${p3}/api/status`)).status).toBe(401);
    } finally {
      await a3.close();
    }
  });

  it("marks outline nodes that are not written at their own path in the product file (inFile) and lists qids", async () => {
    const P = "wms/customers/fmi/products/inf.json";
    fx.write(P, JSON.stringify({
      title: "T",
      views: [{ layers: [
        { qid: "g", layer_type: "group", layers: [{ qid: "orig", layer_type: "isoband" }] },
        "ref:views[0].layers[0]",
        "json:isobands/t.json",
      ] }],
      variants: [{ name: "fmi:v1", "g.layers": [{ qid: "subst", layer_type: "isoline" }] }, { name: "fmi:v2" }],
    }, null, 2) + "\n");
    const dto = (await get(`/api/product?file=${q(P)}`)).body as ProductDto;
    const flat = (n: OutlineDto): OutlineDto[] => [n, ...n.children.flatMap(flat)];
    const at = (l: number, path: string) => dto.layers[l].outline.flatMap(flat).find((n) => n.path.join(".") === path)!;
    for (const path of ["views.0", "views.0.layers.0", "views.0.layers.0.layers.0"]) expect(at(1, path).inFile, path).toBe(true);
    expect(at(1, "views.0.layers.1.layers.0").inFile).toBe(false); // a descendant of a ref copy, though its origin is the product
    const v1 = dto.layers[0].outline.flatMap(flat);
    expect(at(0, "views.0.layers.0").inFile).toBe(true);
    expect(v1.find((n) => n.qid === "subst")!.source.via).toBe("substitution");
    // the ref copy and its descendants, and the included layer, are not at their path in the file
    expect(at(0, "views.0.layers.1").inFile).toBe(false);
    expect(at(0, "views.0.layers.1.layers.0").inFile).toBe(false); // substituted
    expect(at(0, "views.0.layers.2").inFile).toBe(false);
    expect(dto.qids.sort()).toEqual(["g", "orig", "subst"]);
  });

  it("dependents route", async () => {
    const P = "wms/customers/fmi/products/dep.json";
    fx.write("wms/customers/fmi/layers/depuser.json", JSON.stringify({ layer_type: "isoline", attributes: { "clip-path": "url(#c)" } }, null, 2) + "\n");
    fx.write(P, JSON.stringify({
      title: "T",
      defs: { styles: { a: "ref:views[0].layers[2]" } },
      views: [{ layers: [
        { tag: "mask", attributes: { id: "m" } },
        { qid: "iso", layer_type: "isoline", attributes: { mask: "url(#m)" } },
        { tag: "clipPath", attributes: { id: "c" } },
        "json:depuser.json",
      ] }],
      styles: [{ name: "s", layers: [{ qid: "iso", css: "x.css" }] }],
    }, null, 2) + "\n");
    const L = ["views", 0, "layers"];
    const dep = (path: unknown, rest = "") => get(`/api/dependents?product=${q(P)}&path=${q(JSON.stringify(path))}${rest}`);

    const del = (await dep([...L, 0])).body as DependentsDto;
    expect(del.ids).toEqual([{ id: "m", users: [{ file: P, path: [...L, 1, "attributes", "mask"], attr: "mask", line: expect.any(Number) }] }]);
    expect(del.refs).toEqual([{ ref: "ref:views[0].layers[2]", at: ["defs", "styles", "a"], file: P, line: 5, effect: "shifted", blocks: true }]);
    expect(del.blocked).toMatch(/ref:views\[0\]\.layers\[2\].*dep\.json:5/);

    const iso = (await dep([...L, 1])).body as DependentsDto;
    expect(iso.qidUsers).toEqual([{ qid: "iso", kind: "style", where: 'style "s"', file: P, line: expect.any(Number) }]);

    expect(del.copiedIds).toEqual([]);
    // the included layer's id would be repeated by a duplicate
    fx.write("wms/customers/fmi/layers/depuser.json", JSON.stringify({ layer_type: "isoline", attributes: { id: "inc", "clip-path": "url(#c)" } }, null, 2) + "\n");
    const G = "wms/customers/fmi/products/dep2.json";
    fx.write(G, JSON.stringify({ title: "G", views: [{ layers: [{ layer_type: "group", layers: ["json:depuser.json"] }] }] }) + "\n");
    expect(((await get(`/api/dependents?product=${q(G)}&path=${q(JSON.stringify([...L, 0]))}&op=insert`)).body as DependentsDto).copiedIds)
      .toEqual([{ id: "inc", file: "wms/customers/fmi/layers/depuser.json", line: 4, via: "include" }]);
    const clip = (await dep([...L, 2])).body as DependentsDto;
    expect(clip.ids[0].users[0]).toMatchObject({ file: "wms/customers/fmi/layers/depuser.json", line: 5 });
    // the included layer would take over index 2: the ref would silently copy it
    expect(clip.refs[0]).toMatchObject({ effect: "removed", blocks: true });
    expect(clip.blocked).toBeDefined();

    // move the last written layer up: the ref target shifts; insert after the last: nothing
    expect(((await dep([...L, 2], `&op=move&to=${q(JSON.stringify(L))}&index=0`)).body as DependentsDto).blocked).toBeDefined();
    expect(((await dep([...L, 3], `&op=insert&to=${q(JSON.stringify(L))}&index=4`)).body as DependentsDto).blocked).toBeUndefined();
    expect(((await dep([...L, 0], `&op=insert&index=1`)).body as DependentsDto).blocked).toBeDefined();

    // deleting the last layer only breaks the ref (reported as ref-missing): allowed
    fx.write(P, fs.readFileSync(`${fx.conf}/${P}`, "utf8").replace('"json:depuser.json"', '"json:depuser.json", { "tag": "g" }').replace("layers[2]", "layers[4]"));
    const last = (await dep([...L, 4])).body as DependentsDto;
    expect(last.refs).toMatchObject([{ effect: "removed", blocks: false }]);
    expect(last.blocked).toBeUndefined();
    expect((await dep("nope")).status).toBe(400);
    expect((await dep([...L, 0], "&op=zap")).status).toBe(400);
    expect((await dep([...L, 0], "&op=move")).status).toBe(400);
    expect((await get(`/api/dependents?product=${q("wms/customers/fmi/products/none.json")}&path=${q("[]")}`)).status).toBe(404);
    // ProductDto lists every id too (for duplicate's renaming)
    expect(((await get(`/api/product?file=${q(P)}`)).body as ProductDto).ids.sort()).toEqual(["c", "inc", "m"]);
  });

  it("includes lists json: candidates in lookup order and marks the picked file", async () => {
    fx.write("wms/resources/layers/isobands/t.json", "{}\n");
    fx.write("wms/resources/layers/only.json", "{}\n");
    const P = "wms/customers/fmi/products/temperature.json";
    const all = (await get(`/api/includes?product=${q(P)}&prefix=`)).body as IncludesDto;
    const L = "wms/customers/fmi/layers/isobands/t.json";
    const R = "wms/resources/layers/isobands/t.json";
    const names = all.candidates.map((c) => `${c.name} ${c.file} ${c.picked}`);
    // the customer's layers directory comes first and shadows the resources file of the same name
    expect(names.indexOf(`isobands/t.json ${L} true`)).toBeGreaterThanOrEqual(0);
    expect(names.indexOf(`isobands/t.json ${L} true`)).toBeLessThan(names.indexOf(`isobands/t.json ${R} false`));
    expect(names).toContain(`only.json wms/resources/layers/only.json true`);
    expect(names).toContain(`resources/layers/only.json wms/resources/layers/only.json true`); // <root>/<name>
    // lookup order: layers dir, root, resources/layers, resources, then the "/" forms
    expect(names.findIndex((n) => n.startsWith("resources/layers/only.json "))).toBeLessThan(names.findIndex((n) => n.startsWith("only.json ")));
    expect(names.findIndex((n) => n.startsWith("only.json "))).toBeLessThan(names.findIndex((n) => n.startsWith("/only.json ")));
    expect(names).toContain(`/isobands/t.json ${R} true`); // absolute form: no customer directory involved
    expect(names).toContain(`/layers/isobands/t.json ${R} true`);
    const some = (await get(`/api/includes?product=${q(P)}&prefix=only`)).body as IncludesDto;
    expect(some.candidates.every((c) => c.name.startsWith("only"))).toBe(true);
    expect(some.candidates.length).toBeGreaterThan(0);
    expect(JSON.stringify(all)).not.toContain(fx.tmp);
  });

  it("includes refuses paths outside the product tree", async () => {
    for (const product of ["../x", "wms/../../etc/passwd", "wms/customers/fmi/products/nope.json", "/etc/passwd", "wms/resources/shared.css"]) {
      expect((await get(`/api/includes?product=${q(product)}&prefix=`)).status, product).toBe(404);
    }
    expect((await get(`/api/includes?prefix=`)).status).toBe(404);
  });

  it("no absolute paths leak", () => {
    expect(bodies.length).toBeGreaterThan(20);
    for (const [path, text] of bodies) {
      let checked = text;
      if (path.startsWith("/api/status") || path.startsWith("/api/tree")) {
        const v = JSON.parse(text);
        delete v.checkout;
        checked = JSON.stringify(v);
      }
      expect(checked.includes(fx.tmp), path).toBe(false);
    }
    expect(fs.existsSync(fx.conf)).toBe(true);
  });
});
