import { describe, expect, it } from "vitest";
import { fixture } from "./fixtures.js";
import { layersDir, listCustomers, listProducts, openCheckout, rootDir, wmsLayerName } from "../src/tree/tree.js";

describe("tree", () => {
  const { fs, root } = fixture({
    "wms/customers/fmi/products/a/b/c.json": "{}",
    "wms/customers/fmi/products/a/b/x.json~": "{}",
    "wms/customers/fmi/products/.hidden.json": "{}",
    "wms/customers/fmi/products/notes.txt": "",
    "wms/customers/fmi/products/top.json": "{}",
    "wms/customers/fmi/layers/l.json": "{}",
    "wms/customers/abc/products/z.json": "{}",
    "wms/customers/readme.txt": "",
    "dali/customers/fmi/products/d.json": "{}",
  });
  const co = openCheckout(fs, root);

  it("detects roots and dirs", () => {
    expect(co.roots).toEqual(["wms", "dali"]);
    expect(rootDir(co, "wms")).toBe("/conf/wms");
    expect(layersDir(co, "wms", "fmi")).toBe("/conf/wms/customers/fmi/layers");
  });
  it("lists customers sorted, directories only", () => {
    expect(listCustomers(co, "wms")).toEqual(["abc", "fmi"]);
    expect(listCustomers(co, "csection")).toEqual([]);
  });
  it("lists products recursively, filtering invalid names", () => {
    const p = listProducts(co, "wms");
    expect(p.map((x) => `${x.customer}/${x.name}`)).toEqual(["abc/z", "fmi/a/b/c", "fmi/top"]);
    const c = p.find((x) => x.name === "a/b/c")!;
    expect(c.layerName).toBe("fmi:a:b:c");
    expect(c.file).toBe("/conf/wms/customers/fmi/products/a/b/c.json");
    expect(c.root).toBe("wms");
    expect(listProducts(co, "dali")[0].layerName).toBeUndefined();
    expect(listProducts(co, "wms", "abc")).toHaveLength(1);
  });
  it("wmsLayerName", () => {
    expect(wmsLayerName("fmi", "observation/wawa")).toBe("fmi:observation:wawa");
    expect(wmsLayerName("fmi", "x")).toBe("fmi:x");
  });
});
