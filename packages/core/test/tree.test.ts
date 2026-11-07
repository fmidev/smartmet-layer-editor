import * as nfs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { nodeFs } from "../src/node.js";
import { describe, expect, it } from "vitest";
import { fixture } from "./fixtures.js";
import { layersDir, listCustomers, listLayerFiles, listResourceFiles, listProducts, openCheckout, rootDir, wmsLayerName } from "../src/tree/tree.js";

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
  it("normalises the checkout path (trailing and repeated slashes)", () => {
    for (const p of ["/conf/", "//conf//", "/conf"]) {
      const c = openCheckout(fs, p);
      expect(c.path).toBe("/conf");
      expect(listProducts(c, "wms", "fmi").map((x) => x.file)).toContain("/conf/wms/customers/fmi/products/top.json");
    }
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

  it("sorts by name in byte order, not DFS order", () => {
    const f = fixture({
      "wms/customers/c/products/a/x.json": "{}",
      "wms/customers/c/products/a-b.json": "{}",
      "wms/customers/c/products/a.json": "{}",
    });
    expect(listProducts(openCheckout(f.fs, f.root), "wms").map((p) => p.name)).toEqual(["a", "a-b", "a/x"]);
  });
  it("sorts non-BMP names in UTF-8 byte order", () => {
    const f = fixture({
      "wms/customers/c/products/\u{1F600}.json": "{}",
      "wms/customers/c/products/\uffff.json": "{}",
    });
    expect(listProducts(openCheckout(f.fs, f.root), "wms").map((p) => p.name)).toEqual(["\uffff", "\u{1F600}"]);
  });
  it("does not descend symlinked dirs; lists file symlinks; skips broken ones", () => {
    const d = nfs.mkdtempSync(path.join(os.tmpdir(), "wmsco-"));
    try {
      const prod = `${d}/wms/customers/c/products`;
      nfs.mkdirSync(`${prod}/real`, { recursive: true });
      nfs.writeFileSync(`${prod}/real/r.json`, "{}");
      nfs.writeFileSync(`${d}/target.json`, "{}");
      nfs.symlinkSync(`${prod}/real`, `${prod}/linkdir`);
      nfs.symlinkSync(`${d}/target.json`, `${prod}/linkfile.json`);
      nfs.symlinkSync(`${d}/missing.json`, `${prod}/broken.json`);
      nfs.symlinkSync(`${d}/wms/customers/c`, `${d}/wms/customers/cl`);
      const names = listProducts(openCheckout(nodeFs, d), "wms", "c").map((p) => p.name);
      expect(names).toEqual(["linkfile", "real/r"]);
      expect(listCustomers(openCheckout(nodeFs, d), "wms")).toEqual(["c", "cl"]);
    } finally {
      nfs.rmSync(d, { recursive: true, force: true });
    }
  });
});

describe("layer and resource listing", () => {
  const { fs, root } = fixture({
    "wms/customers/fmi/layers/isobands/b.json": "{}",
    "wms/customers/fmi/layers/a.css": "",
    "wms/customers/fmi/layers/isobands/A.json": "{}",
    "wms/resources/symbols/s.svg": "",
    "wms/resources/r.json": "{}",
  });
  const co = openCheckout(fs, root);
  it("listLayerFiles lists nested files in byte order", () => {
    expect(listLayerFiles(co, "wms", "fmi")).toEqual([
      "/conf/wms/customers/fmi/layers/a.css",
      "/conf/wms/customers/fmi/layers/isobands/A.json",
      "/conf/wms/customers/fmi/layers/isobands/b.json",
    ]);
    expect(listLayerFiles(co, "wms", "nobody")).toEqual([]);
  });
  it("listResourceFiles lists resources", () => {
    expect(listResourceFiles(co, "wms")).toEqual(["/conf/wms/resources/r.json", "/conf/wms/resources/symbols/s.svg"]);
  });
  it("openCheckout rejects relative paths", () => {
    expect(() => openCheckout(fs, "conf")).toThrow("Checkout path must be absolute");
  });
});
