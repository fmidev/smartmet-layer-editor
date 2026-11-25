import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { openCheckout } from "@smartmet-layer-editor/core";
import { nodeFs } from "@smartmet-layer-editor/core/node";
import { hasViewBox, pressLocations, pressSymbols, pressSymbolText, pressTemplates } from "../src/press.js";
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
  fx.write("dali/customers/news/products/tpl/front.json", JSON.stringify({ press: {}, template: { title: "Front page", description: "Big map", fields: [{ label: "Title", key: "title" }] }, views: [] }) + "\n");
  fx.write("dali/customers/news/products/bare.json", JSON.stringify({ press: {}, template: { fields: [] }, views: [] }) + "\n");
  fx.write("dali/customers/news/products/monday.json", JSON.stringify({ press: {}, template: { title: "Front page", from: "dali/customers/news/products/tpl/front.json" }, views: [] }) + "\n");
  fx.write("dali/customers/news/products/notpress.json", JSON.stringify({ template: { title: "x" }, views: [] }) + "\n");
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
