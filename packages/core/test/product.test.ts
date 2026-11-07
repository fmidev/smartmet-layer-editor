import { describe, expect, it } from "vitest";
import { fixture } from "./fixtures.js";
import type { JsonValue } from "../src/types.js";
import { toJson, type RNode } from "../src/resolve/rnode.js";
import { openCheckout, type ProductRef } from "../src/tree/tree.js";
import { resolveProduct, type Stage } from "../src/resolve/product.js";
import type { Substitutions } from "../src/resolve/substitute.js";

const C = "wms/customers/fmi";
const PF = `/conf/${C}/products/p.json`;

const product = {
  title: "T",
  defs: { lines: [1, 2] },
  views: [
    {
      qid: "v1",
      layers: [
        { qid: "l1", layer_type: "isoband", parameter: "Temperature", isobands: "json:isobands/a.json" },
        { qid: "l2", layer_type: "isoline", isolines: "ref:defs.lines" },
      ],
    },
  ],
};

function setup(extra: Record<string, string | object> = {}) {
  const { fs } = fixture({
    [`${C}/products/p.json`]: product,
    [`${C}/layers/isobands/a.json`]: [{ lolimit: 0 }],
    [`${C}/layers/isobands/b.json`]: [{ lolimit: 10 }],
    ...extra,
  });
  const co = openCheckout(fs, "/conf");
  const p: ProductRef = { root: "wms", customer: "fmi", file: PF, name: "p", layerName: "fmi:p" };
  return { co, p };
}

const S: Substitutions = new Map<string, JsonValue>([
  ["l1.isobands", "json:isobands/b.json"],
  ["l1.parameter", "Precipitation"],
  ["title", "X"],
]);

function layers(json: JsonValue) {
  return (json as { views: { layers: JsonValue[] }[] }).views[0].layers;
}

describe("resolveProduct", () => {
  it("stages 1–5 without substitutions", () => {
    const { co, p } = setup();
    const at = (stage: Stage) => {
      const r = resolveProduct(co, p, { stage });
      expect(r.issues).toEqual([]);
      expect(r.product).toBe(p);
      return toJson(r.root!);
    };
    expect(at(1)).toEqual(product);
    expect(at(2)).toEqual(product);
    const s3 = { ...product, views: [{ ...product.views[0], layers: [{ ...product.views[0].layers[0], isobands: [{ lolimit: 0 }] }, product.views[0].layers[1]] }] };
    expect(at(3)).toEqual(s3);
    const s4 = { ...s3, views: [{ ...s3.views[0], layers: [s3.views[0].layers[0], { ...product.views[0].layers[1], isolines: [1, 2] }] }] };
    expect(at(4)).toEqual(s4);
    expect(at(5)).toEqual(s4);
    expect(toJson(resolveProduct(co, p).root!)).toEqual(s4);
  });

  it("stages with substitutions: references at 2, includes at 3, plain values only at 5", () => {
    const { co, p } = setup();
    const at = (stage: Stage) => {
      const r = resolveProduct(co, p, { stage, substitutions: S });
      expect(r.issues).toEqual([]);
      return toJson(r.root!);
    };
    expect(at(1)).toEqual(product);
    const s2 = at(2);
    expect(layers(s2)[0]).toEqual({ ...product.views[0].layers[0], isobands: "json:isobands/b.json" });
    expect((s2 as { title: string }).title).toBe("T");
    const s3 = at(3);
    expect(layers(s3)[0]).toEqual({ ...product.views[0].layers[0], isobands: [{ lolimit: 10 }] });
    const s4 = at(4);
    expect(layers(s4)[0]).toEqual({ ...product.views[0].layers[0], isobands: [{ lolimit: 10 }] });
    expect(layers(s4)[1]).toEqual({ ...product.views[0].layers[1], isolines: [1, 2] });
    expect((s4 as { title: string }).title).toBe("T");
    const s5 = at(5);
    expect(layers(s5)[0]).toEqual({ ...product.views[0].layers[0], parameter: "Precipitation", isobands: [{ lolimit: 10 }] });
    expect((s5 as { title: string }).title).toBe("X");
  });

  it("stage 5 is case-sensitive (Plugin.cpp passes false), stage 2 is not", () => {
    const { co, p } = setup();
    const subs: Substitutions = new Map<string, JsonValue>([
      ["L1.Isobands", "json:isobands/b.json"],
      ["L1.Parameter", "P"],
    ]);
    const r = resolveProduct(co, p, { substitutions: subs });
    expect(r.issues).toEqual([]);
    const json = toJson(r.root!);
    expect(layers(json)[0]).toMatchObject({ isobands: [{ lolimit: 10 }], parameter: "Temperature" });
    expect((json as Record<string, JsonValue>).L1).toEqual({ Parameter: "P" });
  });

  it("an included file's qids are visible at stage 5", () => {
    const { co, p } = setup({ [`${C}/layers/isobands/a.json`]: { qid: "inc", x: 1 } });
    const r = resolveProduct(co, p, { substitutions: new Map([["inc.x", 2]]) });
    expect(layers(toJson(r.root!))[0]).toMatchObject({ isobands: { qid: "inc", x: 2 } });
  });

  it("the include is looked up through the server's layers path with its trailing slash", () => {
    const { co, p } = setup();
    const r = resolveProduct(co, p, { stage: 3 });
    const inc = ((r.root as RNode & { kind: "object" }).entries.get("views") as RNode & { kind: "array" });
    const layer = (inc.items[0] as RNode & { kind: "object" }).entries.get("layers") as RNode & { kind: "array" };
    const iso = (layer.items[0] as RNode & { kind: "object" }).entries.get("isobands")!;
    expect(iso.origin).toEqual({ file: `/conf/${C}/layers/isobands/a.json`, path: [], via: "include" });
  });

  it("stored values carry via: substitution", () => {
    const { co, p } = setup();
    const r = resolveProduct(co, p, { substitutions: S });
    expect((r.root as RNode & { kind: "object" }).entries.get("title")!.origin.via).toBe("substitution");
  });

  it("missing product file → file-missing, no root", () => {
    const { co } = setup();
    const p: ProductRef = { root: "wms", customer: "fmi", file: `/conf/${C}/products/nope.json`, name: "nope" };
    const r = resolveProduct(co, p);
    expect(r.root).toBeUndefined();
    expect(r.issues.map((i) => i.code)).toEqual(["file-missing"]);
  });

  it("issues from every stage are collected, a qid-invalid seen at stages 2 and 5 once", () => {
    const { co, p } = setup({
      [`${C}/products/p.json`]: { a: "json:missing.json", b: "ref:nope", q: { qid: "x.y" } },
    });
    const r = resolveProduct(co, p, { substitutions: new Map([["x", 1]]) });
    expect(r.issues.map((i) => i.code).sort()).toEqual(["include-missing", "qid-invalid", "ref-missing"]);
  });
});
