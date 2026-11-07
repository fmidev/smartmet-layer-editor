import { describe, expect, it } from "vitest";
import { fixture } from "./fixtures.js";
import { openCheckout, type ProductRef } from "../src/tree/tree.js";
import { resolveProduct } from "../src/resolve/product.js";
import { productOutline } from "../src/outline/outline.js";

const C = "wms/customers/fmi";
const PF = `/conf/${C}/products/p.json`;

function outline(product: object, extra: Record<string, string | object> = {}) {
  const { fs } = fixture({ [`${C}/products/p.json`]: product, ...extra });
  const co = openCheckout(fs, "/conf");
  const p: ProductRef = { root: "wms", customer: "fmi", file: PF, name: "p", layerName: "fmi:p" };
  return productOutline(resolveProduct(co, p).root!);
}

describe("productOutline", () => {
  it("views and nested layers", () => {
    const o = outline({
      views: [
        { qid: "v0", layers: [{ qid: "a" }] },
        { qid: "v1", layers: [{ qid: "b" }, { qid: "c", layer_type: "isoband", parameter: "T", tag: "t", layers: [{ qid: "d" }] }] },
      ],
    });
    expect(o.map((v) => [v.kind, v.path, v.qid])).toEqual([["view", ["views", 0], "v0"], ["view", ["views", 1], "v1"]]);
    const c = o[1].children[1];
    expect(c).toMatchObject({ kind: "layer", path: ["views", 1, "layers", 1], layerType: "isoband", qid: "c", parameter: "T", tag: "t" });
    expect(c.children[0]).toMatchObject({ kind: "layer", path: ["views", 1, "layers", 1, "layers", 0], qid: "d" });
    expect(c.children[0].children).toEqual([]);
    expect(o[0].children[0]).not.toHaveProperty("layerType");
  });

  it("included layer keeps include origin", () => {
    const o = outline({ views: [{ layers: ["json:inc/l.json"] }] }, { [`${C}/layers/inc/l.json`]: { qid: "inc", layer_type: "wms" } });
    const l = o[0].children[0];
    expect(l.qid).toBe("inc");
    expect(l.path).toEqual(["views", 0, "layers", 0]);
    expect(l.origin.via).toBe("include");
    expect(l.origin.file).toBe(`/conf/${C}/layers/inc/l.json`);
  });

  it("ref layer has via ref", () => {
    const o = outline({ defs: { l: { qid: "r" } }, views: [{ layers: ["ref:defs.l"] }] });
    expect(o[0].children[0].origin.via).toBe("ref");
    expect(o[0].children[0].qid).toBe("r");
  });

  it("root layers without views", () => {
    const o = outline({ layers: [{ qid: "x", layers: [{ qid: "y" }] }] });
    expect(o).toHaveLength(1);
    expect(o[0]).toMatchObject({ kind: "layer", path: ["layers", 0], qid: "x" });
    expect(o[0].children[0].path).toEqual(["layers", 0, "layers", 0]);
  });

  it("non-string qid is omitted", () => {
    const o = outline({ views: [{ layers: [{ qid: 5, parameter: null }] }] });
    expect(o[0].children[0]).not.toHaveProperty("qid");
    expect(o[0].children[0]).not.toHaveProperty("parameter");
  });
});
