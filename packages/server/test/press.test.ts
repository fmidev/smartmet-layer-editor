import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { openCheckout } from "@smartmet-layer-editor/core";
import { nodeFs } from "@smartmet-layer-editor/core/node";
import { hasViewBox, pressBlocks, pressLocations, pressProducts, pressSymbols, pressSymbolText, pressTemplates, pressVariables } from "../src/press.js";
import { createApp } from "../src/app.js";
import { newToken } from "../src/security.js";
import { writeFixture } from "./fixture.js";

let fx: ReturnType<typeof writeFixture>;
beforeAll(() => {
  fx = writeFixture();
  const table = (name: string) => ({ layer_type: "table", locations: [{ name, longitude: 25.47, latitude: 65.01 }] });
  fx.write("dali/customers/fmi/products/p1.json", JSON.stringify({ press: {}, views: [{ layers: [table("Oulu")] }] }, null, 1) + "\n");
  fx.write("dali/customers/fmi/products/sub/p2.json", JSON.stringify({ press: {}, views: [{ layers: [table("Oulu")] }] }, null, 1) + "\n");
  fx.write("dali/customers/fmi/symbols/a/laitos/selkea", '<symbol id="s"/>');
  fx.write("dali/customers/fmi/symbols/a/laitos/pilvi", '<symbol id="p"/>');
  fx.write("dali/customers/fmi/symbols/b/selkea", '<symbol id="b"/>');
  fx.write("dali/customers/fmi/symbols/logo/fmi", '<?xml version="1.0"?>\n<!-- logo -->\n<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 120 40"><g viewBox="x"/></svg>');
  fx.write("dali/customers/fmi/products/sym.json", JSON.stringify({ views: [{ layers: [{ layer_type: "image", symbol: "a/laitos/selkea" }] }] }) + "\n");
  fx.write("dali/customers/news/areas/finland.json", JSON.stringify({ projection: { crs: "EPSG:3067" }, grid: { producer: "pal", cell_m: 7490 } }));
  fx.write("dali/customers/news/areas/bad.json", "[1]");
  fx.write("dali/customers/news/symbols/fmi/laitos/mapping.json", JSON.stringify({ parameter: "WeatherSymbol3", values: { 1: "selkea" }, scale: 0.15 }));
  fx.write("dali/customers/news/symbols/fmi/laitos/selkea", "<symbol id=\"fmi_laitos_selkea\"/>");
  fx.write("dali/customers/news/symbols/plain/x", "<symbol id=\"plain_x\"/>");
  fx.write("dali/customers/news/layers/isobands/temperature.json", "[]");
  fx.write("dali/customers/news/layers/isobands/temperature.css", ".T {}");
  fx.write("dali/resources/layers/isobands/temperature.json", "[]");
  fx.write("dali/resources/layers/isobands/wind.json", "[]");
  fx.write("dali/resources/layers/shapes/finland.json", JSON.stringify({ schema: "natural_earth", table: "admin_0_countries", where: "iso_a2 IN ('FI','AX')" }));
  fx.write("dali/customers/news/superblocks/mappanel.json", JSON.stringify({ title: "Map panel", width: 200, height: 260,
    parameters: { day: { type: "int", default: 1, label: "Day", min: 0, max: 9 }, area: { type: "string", choices: ["finland", "south"] } }, layers: [] }));
  fx.write("dali/customers/news/superblocks/converted/paper/block1.json", JSON.stringify({ title: "Block 1", layers: [] }));
  fx.write("dali/customers/news/superblocks/broken.json", JSON.stringify({ parameters: { x: { type: "date" } } }));
  fx.write("dali/customers/news/products/tpl/front.json", JSON.stringify({ press: {}, template: { title: "Front page", description: "Big map", fields: [{ label: "Title", key: "title" }] }, views: [] }) + "\n");
  fx.write("dali/customers/news/products/bare.json", JSON.stringify({ press: {}, template: { fields: [] }, views: [] }) + "\n");
  fx.write("dali/customers/news/products/monday.json", JSON.stringify({ press: {}, template: { title: "Front page", from: "dali/customers/news/products/tpl/front.json" }, views: [] }) + "\n");
  fx.write("dali/customers/news/products/notpress.json", JSON.stringify({ template: { title: "x" }, views: [] }) + "\n");
  fx.write("dali/customers/paper/products/a.json", JSON.stringify({ title: "A", press: { page: { width: 448, height: 425, unit: "pt" } }, views: [] }) + "\n");
  fx.write("dali/customers/paper/products/converted/b.json", JSON.stringify({ press: {}, template: { fields: [] }, views: [] }) + "\n");
  fx.write("dali/customers/paper/products/plain.json", JSON.stringify({ views: [] }) + "\n");
  const rules = (sym: string, lo: number | string, hi: number | string) => ({ symbol: `converted/symbols/K/${sym}`, when: [null, [lo, hi]] });
  fx.write("dali/customers/paper/mappings/converted/a.json", JSON.stringify({ parameters: ["PrecipitationForm", "Precipitation1h"], rules: [rules("heikkosade", 0, "$k"), rules("sade", "$k", 99)] }));
  fx.write("dali/customers/paper/mappings/b.json", JSON.stringify({ parameters: ["PrecipitationForm", "Precipitation1h"], rules: [rules("heikkolumi", 0, "$k")] }));
  fx.write("dali/customers/paper/mappings/broken.json", "{");
  fx.write("dali/customers/fmi/products/plain.json", JSON.stringify({ views: [{ layers: [table("Oulu")] }] }) + "\n");
});
afterAll(() => fx.cleanup());

describe("press locations", () => {
  it("groups the locations of the customer's press products only", () => {
    const co = openCheckout(nodeFs, fx.conf);
    const d = pressLocations(co, "fmi")!;
    expect(d.products.map((p) => p.file).sort()).toEqual(["dali/customers/fmi/products/p1.json", "dali/customers/fmi/products/sub/p2.json"]);
    expect(d.groups).toHaveLength(1);
    expect(d.groups[0]!.uses.map((u) => u.file).sort()).toEqual(["dali/customers/fmi/products/p1.json", "dali/customers/fmi/products/sub/p2.json"]);
    expect(pressLocations(co, "nobody")).toBeUndefined();
  });
});

describe("press symbols", () => {
  it("lists the sets and the products using each symbol", () => {
    const co = openCheckout(nodeFs, fx.conf);
    const d = pressSymbols(co, "fmi")!;
    expect(d.sets).toEqual([{ set: "a/laitos", names: ["pilvi", "selkea"] }, { set: "b", names: ["selkea"] }, { set: "logo", names: ["fmi"] }]);
    expect(d.framed).toEqual(["logo/fmi"]);
    expect(d.uses["a/laitos/selkea"]).toEqual(["dali/customers/fmi/products/sym.json"]);
  });
  it("reads a symbol inside the customer's symbols only", () => {
    const co = openCheckout(nodeFs, fx.conf);
    expect(pressSymbolText(co, "fmi", "a/laitos/selkea")).toBe('<symbol id="s"/>');
    expect(pressSymbolText(co, "fmi", "../products/sym.json")).toBeUndefined();
    expect(pressSymbolText(co, "fmi", "a/../../products/sym.json")).toBeUndefined();
  });
});

describe("press templates", () => {
  it("lists press products with a template block, not copies made from one", () => {
    const co = openCheckout(nodeFs, fx.conf);
    const d = pressTemplates(co, "news")!;
    expect(d.templates.map(({ hash: _h, ...t }) => t)).toEqual([
      { file: "dali/customers/news/products/bare.json", name: "bare", fieldCount: 0 },
      { file: "dali/customers/news/products/tpl/front.json", name: "tpl/front", title: "Front page", description: "Big map", fieldCount: 1 },
    ]);
    expect(d.templates[0]!.hash).toMatch(/^[0-9a-f]{64}$/);
    expect(pressTemplates(co, "fmi")!.templates).toEqual([]);
    expect(pressTemplates(co, "nobody")).toBeUndefined();
  });
});

describe("symbols usable as images", () => {
  it("need a viewBox of 4 numbers with a positive size on the root element", () => {
    expect(hasViewBox('<svg viewBox="0 0 10 20"/>')).toBe(true);
    expect(hasViewBox("<symbol viewBox='0,0,10,20'>")).toBe(true);
    expect(hasViewBox('<symbol id="s"><svg viewBox="0 0 1 1"/></symbol>')).toBe(false);
    expect(hasViewBox('<svg viewBox="0 0 0 20"/>')).toBe(false);
    expect(hasViewBox('<svg viewBox="0 0 a 20"/>')).toBe(false);
    expect(hasViewBox(undefined)).toBe(false);
  });
});

describe("press blocks", () => {
  it("lists areas, symbol sets with a mapping, isobands (the customer's first) and superblocks with their parameters", () => {
    const co = openCheckout(nodeFs, fx.conf);
    const d = pressBlocks(co, "news")!;
    expect(d.areas).toEqual([{ name: "bad", file: "dali/customers/news/areas/bad.json", problem: "not a JSON object" },
      { name: "finland", file: "dali/customers/news/areas/finland.json", cellM: 7490, gridProducer: "pal", projection: { crs: "EPSG:3067" } }]);
    expect(d.symbolSets).toEqual([{ set: "fmi/laitos", file: "dali/customers/news/symbols/fmi/laitos/mapping.json", parameter: "WeatherSymbol3", values: { 1: "selkea" }, scale: 0.15 }]);
    expect(d.isobands).toEqual([
      { name: "temperature", value: "json:isobands/temperature.json", file: "dali/customers/news/layers/isobands/temperature.json", css: "isobands/temperature.css" },
      { name: "wind", value: "json:isobands/wind.json", file: "dali/resources/layers/isobands/wind.json" }]);
    expect(d.shapes).toEqual([{ name: "finland", value: "json:shapes/finland.json", file: "dali/resources/layers/shapes/finland.json" }]);
    expect(d.superblocks.map((x) => x.name)).toEqual(["broken", "mappanel", "converted/paper/block1"]);
    expect(d.tableStylesheet).toEqual({ value: "table.css", file: "dali/customers/news/layers/table.css", exists: false, canCreate: true });
    expect(d.superblocks[2]).toMatchObject({ file: "dali/customers/news/superblocks/converted/paper/block1.json", title: "Block 1" });
    const [broken, panel] = d.superblocks;
    expect(broken).toMatchObject({ name: "broken", problem: expect.stringMatching(/parameter x: type must be.*; has no layers/) });
    expect(panel).toMatchObject({ name: "mappanel", title: "Map panel", width: 200, height: 260, hash: expect.stringMatching(/^[0-9a-f]{64}$/),
      parameters: { day: { type: "int", default: 1, label: "Day", min: 0, max: 9 }, area: { type: "string", choices: ["finland", "south"] } } });
    expect(panel!.problem).toBeUndefined();
    expect(pressBlocks(co, "nobody")).toBeUndefined();
  });

  it("areas, symbol sets and superblocks fall back to dali/resources (the customer's own file wins)", () => {
    fx.write("dali/resources/areas/finland.json", JSON.stringify({ projection: { crs: "EPSG:3857" } }));
    fx.write("dali/resources/areas/europe.json", JSON.stringify({ projection: { crs: "EPSG:3035" } }));
    fx.write("dali/resources/symbols/fmi/laitos/mapping.json", JSON.stringify({ values: { 2: "pilvi" } }));
    fx.write("dali/resources/symbols/shared/set/mapping.json", JSON.stringify({ values: { 1: "x" } }));
    fx.write("dali/resources/superblocks/mappanel.json", JSON.stringify({ title: "Shared panel", layers: [] }));
    fx.write("dali/resources/superblocks/shared/panel.json", JSON.stringify({ title: "Shared", layers: [] }));
    const co = openCheckout(nodeFs, fx.conf);
    const d = pressBlocks(co, "news")!;
    expect(d.areas.map((a) => [a.name, a.file])).toEqual([["bad", "dali/customers/news/areas/bad.json"], ["europe", "dali/resources/areas/europe.json"],
      ["finland", "dali/customers/news/areas/finland.json"]]);
    expect(d.symbolSets.map((s) => [s.set, s.file])).toEqual([["fmi/laitos", "dali/customers/news/symbols/fmi/laitos/mapping.json"],
      ["shared/set", "dali/resources/symbols/shared/set/mapping.json"]]);
    expect(d.superblocks.map((s) => [s.name, s.file, s.title])).toEqual([["broken", "dali/customers/news/superblocks/broken.json", undefined],
      ["mappanel", "dali/customers/news/superblocks/mappanel.json", "Map panel"],
      ["converted/paper/block1", "dali/customers/news/superblocks/converted/paper/block1.json", "Block 1"],
      ["shared/panel", "dali/resources/superblocks/shared/panel.json", "Shared"]]);
    // a customer of its own per newspaper with nothing but products sees the shared material
    const p = pressBlocks(co, "paper")!;
    expect(p.areas.map((a) => a.name)).toEqual(["europe", "finland"]);
    expect(p.superblocks.map((s) => s.name)).toEqual(["mappanel", "shared/panel"]);
  });
});

describe("press products", () => {
  it("lists the press products with folder, title and page size; plain Dali products are left out", () => {
    const co = openCheckout(nodeFs, fx.conf);
    const d = pressProducts(co, "paper")!;
    expect(d.products.map((p) => p.name)).toEqual(["a", "converted/b"]);
    expect(d.products.map((p) => p.folder)).toEqual(["", "converted"]);
    expect(d.products[0]).toMatchObject({ file: "dali/customers/paper/products/a.json", title: "A", page: { width: 448, height: 425, unit: "pt" } });
    expect(d.products[0]!.hash).toMatch(/^[0-9a-f]{64}$/);
    expect(d.products[1]).toMatchObject({ template: true });
    expect(pressProducts(co, "nobody")).toBeUndefined();
  });

  it("the route: 400 for a bad customer, 404 for an unknown one", async () => {
    const token = newToken();
    const { app } = await createApp({ conf: fx.conf, token, port: () => 41000, watch: false });
    try {
      const get = (q: string) => app.inject({ method: "GET", url: `/api/press/products${q}`, headers: { authorization: `Bearer ${token}`, host: "127.0.0.1:41000" } });
      expect((await get("?customer=..%2Fx")).statusCode).toBe(400);
      expect((await get("?customer=nobody")).statusCode).toBe(404);
      const ok = await get("?customer=paper");
      expect(ok.statusCode).toBe(200);
      expect(ok.json().products).toHaveLength(2);
    } finally { await app.close(); }
  });
});

describe("press variables", () => {
  it("what each variable separates in the customer's symbol mappings, merged per parameter", () => {
    const co = openCheckout(nodeFs, fx.conf);
    expect(pressVariables(co, "paper")).toEqual({ customer: "paper", variables: {
      k: [{ parameter: "Precipitation1h", below: ["heikkolumi", "heikkosade"], above: ["sade"], mappings: 2 }],
    } });
    expect(pressVariables(co, "fmi")).toEqual({ customer: "fmi", variables: {} });
    expect(pressVariables(co, "nobody")).toBeUndefined();
  });
});
