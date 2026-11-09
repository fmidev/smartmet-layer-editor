import { describe, expect, it } from "vitest";
import { fixture } from "./fixtures.js";
import { applyJsonEdits } from "../src/jsondoc/edit.js";
import { toJson } from "../src/resolve/rnode.js";
import { openCheckout, type ProductRef } from "../src/tree/tree.js";
import { expandWmsLayers } from "../src/variants/variants.js";
import { setVariantValue, variantOverrideKey, variantTable } from "../src/edit/variants-edit.js";
import type { OpResult } from "../src/edit/layers.js";

const text = `{
  "variants": [
    { "name": "a", "zeta": 1, "title": "A" },
    { "name": "b", "abstract": "x", "alpha": [1, 2] }
  ]
}
`;
function apply(r: OpResult, t = text): string {
  if (!r.ok) throw new Error(r.reason);
  const e = applyJsonEdits(t, r.edits);
  if (!e.ok) throw new Error(e.reason);
  return e.text;
}

describe("variantTable", () => {
  it("table columns ordered", () => {
    const t = variantTable(text);
    expect(t.columns).toEqual(["name", "title", "abstract", "alpha", "zeta"]);
    expect(t.rows.map((r) => r.index)).toEqual([0, 1]);
    expect(t.rows[1]!.values).toEqual({ name: "b", abstract: "x", alpha: [1, 2] });
  });
  it("no variants gives an empty table", () => {
    expect(variantTable('{"a":1}')).toEqual({ columns: [], rows: [] });
  });
});

describe("setVariantValue", () => {
  it("set existing key", () => {
    expect(JSON.parse(apply(setVariantValue(text, 0, "title", "New"))).variants[0].title).toBe("New");
  });
  it("add key", () => {
    expect(JSON.parse(apply(setVariantValue(text, 0, "abstract", "ab"))).variants[0]).toEqual({ name: "a", zeta: 1, title: "A", abstract: "ab" });
  });
  it("remove key", () => {
    expect(JSON.parse(apply(setVariantValue(text, 0, "zeta", undefined))).variants[0]).toEqual({ name: "a", title: "A" });
    expect(setVariantValue(text, 0, "nothing", undefined)).toEqual({ ok: true, edits: [] });
  });
  it("invalid target", () => {
    expect(setVariantValue(text, 5, "x", 1)).toMatchObject({ ok: false, code: "invalid-target" });
    expect(setVariantValue('{"a":1}', 0, "x", 1)).toMatchObject({ ok: false, code: "invalid-target" });
  });
});

describe("setVariantValue text preservation", () => {
  it("syntax error has code syntax", () => {
    expect(setVariantValue("{", 0, "a", 1)).toMatchObject({ ok: false, code: "syntax" });
  });
  it("leaves bytes outside the edited member unchanged", () => {
    const t =
      '// head\r\n{\r\n  "variants": [\r\n    { "name": "a", /* c1 */ "zeta": 1 }, // after a\r\n    { "name": "b" } /* tail */\r\n  ]\r\n}\r\n';
    const out = apply(setVariantValue(t, 0, "zeta", 2), t);
    expect(out).toBe(t.replace('"zeta": 1', '"zeta": 2'));
    const out2 = apply(setVariantValue(t, 1, "title", "T"), t);
    expect(out2.startsWith('// head\r\n{\r\n  "variants": [\r\n    { "name": "a", /* c1 */ "zeta": 1 }, // after a\r\n')).toBe(true);
    expect(out2).toContain("/* tail */");
    expect(out2.endsWith("]\r\n}\r\n")).toBe(true);
    expect(JSON.parse(out2.replace(/\/\/.*|\/\*.*?\*\//g, "")).variants[1].title).toBe("T");
  });
});

describe("variantOverrideKey", () => {
  it("override key format matches server", () => {
    const C = "wms/customers/fmi";
    const product = {
      views: [{ layers: [{ qid: "q", layer_type: "isoline", isolines: [{ value: 1 }], css: { a: { b: "old" } } }] }],
      variants: [{ name: "v", title: "V" }],
    };
    const key = variantOverrideKey("q", ["css", "a", "b"]);
    expect(key).toBe("q.css.a.b");
    product.variants[0] = { ...product.variants[0], [key]: "new" } as never;
    const { fs } = fixture({ [`${C}/products/t.json`]: product });
    const co = openCheckout(fs, "/conf");
    const p: ProductRef = { root: "wms", customer: "fmi", file: `/conf/${C}/products/t.json`, name: "t", layerName: "fmi:t" };
    const root = expandWmsLayers(co, p).layers[0]!.root!;
    const layer = (toJson(root) as any).views[0].layers[0];
    expect(layer.css.a.b).toBe("new");
  });
  it("refuses unaddressable paths", () => {
    expect(() => variantOverrideKey("q", ["a", 0])).toThrow();
    expect(() => variantOverrideKey("q", ["a.b"])).toThrow();
  });
  it("refuses an empty or dotted qid and an empty path", () => {
    expect(() => variantOverrideKey("", ["a"])).toThrow();
    expect(() => variantOverrideKey("a.b", ["a"])).toThrow();
    expect(() => variantOverrideKey("q", [])).toThrow();
  });
});
