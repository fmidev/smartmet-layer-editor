import { describe, expect, it } from "vitest";
import { fixture } from "./fixtures.js";
import { openCheckout, type ProductRef } from "../src/tree/tree.js";
import { resolveProduct } from "../src/resolve/product.js";
import { styleModel } from "../src/edit/styles-model.js";

function model(product: object) {
  const C = "wms/customers/fmi";
  const { fs } = fixture({ [`${C}/products/t.json`]: product });
  const co = openCheckout(fs, "/conf");
  const p: ProductRef = { root: "wms", customer: "fmi", file: `/conf/${C}/products/t.json`, name: "t", layerName: "fmi:t" };
  return styleModel(resolveProduct(co, p));
}

describe("styleModel", () => {
  const views = [{ layers: [{ qid: "a", layer_type: "isoband" }, { layers: [{ qid: "b", layer_type: "isoline" }] }] }];
  it("style overrides matched by qid", () => {
    const m = model({ views, styles: [{ name: "s", title: { en: "S" }, layers: [{ qid: "b", x: 1 }, { qid: "a" }, { tag: "t1" }, { x: 1 }] }] });
    expect(m.styles).toHaveLength(1);
    expect(m.styles[0]!.title).toEqual({ en: "S" });
    expect(m.styles[0]!.overrides).toEqual([
      { qid: "b", path: ["styles", 0, "layers", 0], matches: ["views", 0, "layers", 1, "layers", 0] },
      { qid: "a", path: ["styles", 0, "layers", 1], matches: ["views", 0, "layers", 0] },
      { tag: "t1", path: ["styles", 0, "layers", 2] },
    ]);
  });
  it("unmatched flagged", () => {
    const m = model({ views, styles: [{ name: "s", layers: [{ qid: "zz" }] }] });
    expect(m.styles[0]!.overrides).toEqual([{ qid: "zz", path: ["styles", 0, "layers", 0], issue: "style-qid-unmatched" }]);
  });
  it("aborted flagged from the first view layer without layer_type", () => {
    const m = model({
      views: [{ layers: [{ qid: "a", layer_type: "isoband" }, { qid: "b" }, { qid: "c", layer_type: "isoband" }] }],
      styles: [{ name: "s", layers: [{ qid: "a" }, { qid: "b" }, { qid: "c" }] }],
    });
    expect(m.styles[0]!.overrides.map((o) => o.issue)).toEqual([undefined, "style-aborted", "style-aborted"]);
  });
  it("no styles", () => {
    expect(model({ views })).toEqual({ styles: [] });
  });
});
