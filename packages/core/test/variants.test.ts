import { describe, expect, it } from "vitest";
import { fixture } from "./fixtures.js";
import type { JsonValue } from "../src/types.js";
import { toJson, type RNode } from "../src/resolve/rnode.js";
import { openCheckout, type ProductRef } from "../src/tree/tree.js";
import { expandWmsLayers } from "../src/variants/variants.js";

const C = "wms/customers/fmi";
const PF = `/conf/${C}/products/temperature.json`;

function setup(product: string | object, extra: Record<string, string | object> = {}) {
  const { fs } = fixture({
    [`${C}/products/temperature.json`]: product,
    [`${C}/layers/isobands/a.json`]: [{ lolimit: 0 }],
    [`${C}/layers/isobands/b.json`]: [{ lolimit: 10 }],
    ...extra,
  });
  const co = openCheckout(fs, "/conf");
  const p: ProductRef = { root: "wms", customer: "fmi", file: PF, name: "temperature", layerName: "fmi:temperature" };
  return { co, p };
}

// The sample of reference.md, "WMS layer variants" (styles and views elided).
const referenceSample = {
  parameter: "Temperature",
  producer: "pal",
  variants: [
    {
      name: "fmi:pal:temperature",
      title: "FMI Forecast Temperature",
      abstract: "Terrain corrected temperature using atmospheric lapse rate and terrain elevation produced by FMI.",
    },
    {
      name: "fmi:pal:dailymeantemperature",
      parameter: "DailyMeanTemperature",
      producer: "daily00",
      title: "FMI Forecast Mean Temperature",
      abstract: "Daily mean temperature produced by FMI.",
    },
    {
      name: "fmi:roadmodel:roadtemperature",
      parameter: "RoadTemperature",
      producer: "roadmodel_skandinavia_pinta",
      title: { en: "Roadmodel Troad", fi: "Tienpintalämpötila" },
      abstract: { en: "Road temperature produced by roadmodel", fi: "Tiesäämallin laskema tienpintalämpötila" },
    },
  ],
  projection: {},
  styles: [],
  views: [],
};

const qidProduct = {
  title: "T",
  views: [
    {
      qid: "v1",
      layers: [{ qid: "l1", layer_type: "isoband", parameter: "Temperature", isobands: "json:isobands/a.json" }],
    },
  ],
};

type Obj = { [k: string]: JsonValue };
const json = (n: RNode | undefined) => toJson(n!) as Obj;
const layer1 = (n: RNode | undefined) => (json(n).views as { layers: Obj[] }[])[0].layers[0];
const codes = (issues: { code: string }[]) => issues.map((i) => i.code);

describe("expandWmsLayers", () => {
  it("the reference.md sample yields 3 layers with names, parameters, producers and localized titles", () => {
    const { co, p } = setup(referenceSample);
    const r = expandWmsLayers(co, p);
    expect(r.product).toBe(p);
    expect(r.hasVariants).toBe(true);
    expect(r.issues).toEqual([]);
    expect(r.layers.map((l) => l.name)).toEqual([
      "fmi:pal:temperature",
      "fmi:pal:dailymeantemperature",
      "fmi:roadmodel:roadtemperature",
    ]);
    expect(r.layers.map((l) => l.index)).toEqual([0, 1, 2]);
    for (const l of r.layers) expect(l.issues).toEqual([]);
    const roots = r.layers.map((l) => json(l.root));
    expect(roots.map((j) => j.parameter)).toEqual(["Temperature", "DailyMeanTemperature", "RoadTemperature"]);
    expect(roots.map((j) => j.producer)).toEqual(["pal", "daily00", "roadmodel_skandinavia_pinta"]);
    expect(roots[2].title).toEqual({ en: "Roadmodel Troad", fi: "Tienpintalämpötila" });
    expect(roots[2].abstract).toEqual({ en: "Road temperature produced by roadmodel", fi: "Tiesäämallin laskema tienpintalämpötila" });
    expect(roots[0].title).toBe("FMI Forecast Temperature");
    expect(r.layers[2].title).toEqual({ en: "Roadmodel Troad", fi: "Tienpintalämpötila" });
    for (const j of roots) expect(j.variants).toBeUndefined();
    // name and title are not substitutions
    for (const j of roots) expect(j.name).toBeUndefined();
  });

  it("substituted values and the title carry the variant's origin", () => {
    const { co, p } = setup(referenceSample);
    const r = expandWmsLayers(co, p);
    const root = r.layers[1].root as RNode & { kind: "object" };
    expect(root.entries.get("producer")!.origin).toEqual({ file: PF, path: ["variants", 1, "producer"], via: "substitution" });
    expect(root.entries.get("title")!.origin.path).toEqual(["variants", 1, "title"]);
  });

  it("no variants → one layer named from the path, includes and refs resolved", () => {
    const { co, p } = setup({ ...qidProduct, defs: { x: 1 }, y: "ref:defs.x" });
    const r = expandWmsLayers(co, p);
    expect(r.hasVariants).toBe(false);
    expect(r.issues).toEqual([]);
    expect(r.layers).toHaveLength(1);
    expect(r.layers[0].name).toBe("fmi:temperature");
    expect(r.layers[0].index).toBe(0);
    expect(r.layers[0].title).toBe("T");
    expect(layer1(r.layers[0].root).isobands).toEqual([{ lolimit: 0 }]);
    expect(json(r.layers[0].root).y).toBe(1);
  });

  it("no variants: an invalid qid → qid-invalid (GetMap's expand runs collect_qids), once", () => {
    const { co, p } = setup({ title: "T", views: [{ qid: 12, layers: [{ qid: "a.b" }] }], x: "ref:views" });
    const r = expandWmsLayers(co, p);
    const bad = r.layers[0].issues.filter((i) => i.code === "qid-invalid");
    expect(bad.map((i) => [i.file, i.path])).toEqual([
      [PF, ["views", 0, "qid"]],
      [PF, ["views", 0, "layers", 0, "qid"]],
    ]);
  });

  it("missing title → variant-no-title + variant-failed", () => {
    const { co, p } = setup({ ...qidProduct, variants: [{ name: "a", title: "A" }, { name: "b" }] });
    const r = expandWmsLayers(co, p);
    expect(r.layers[0].issues).toEqual([]);
    expect(codes(r.layers[1].issues)).toEqual(["variant-no-title", "variant-failed"]);
    expect(r.layers[1].issues[0]).toMatchObject({ severity: "error", file: PF, path: ["variants", 1] });
    expect(r.layers[1].issues[1]).toMatchObject({ severity: "error", file: PF, path: ["variants", 1] });
    expect(r.layers[1].issues[1].message).toContain('Variant "b"');
    expect(r.layers[1].issues[1].message).toContain("(the server logs 'Failed to parse configuration!' for this file once)");
  });

  it("missing or empty name → variant-no-name; a non-object → variant-not-object", () => {
    const { co, p } = setup({ ...qidProduct, variants: [{ title: "A" }, { name: "", title: "B" }, "x"] });
    const r = expandWmsLayers(co, p);
    expect(codes(r.layers[0].issues)).toEqual(["variant-no-name", "variant-failed"]);
    expect(codes(r.layers[1].issues)).toEqual(["variant-no-name", "variant-failed"]);
    expect(codes(r.layers[2].issues)).toEqual(["variant-not-object", "variant-failed"]);
    expect(r.layers[2].root).toBeUndefined();
    expect(r.layers[2].issues[0]).toMatchObject({ file: PF, path: ["variants", 2] });
  });

  it("non-string names follow asString(): numbers and booleans convert", () => {
    const { co, p } = setup({ ...qidProduct, variants: [{ name: 3, title: "A" }, { name: true, title: "B" }, { name: 1.5, title: "C" }] });
    const r = expandWmsLayers(co, p);
    expect(r.layers.map((l) => l.name)).toEqual(["3", "true", "1.5"]);
    for (const l of r.layers) expect(l.issues).toEqual([]);
  });

  it("an array, object or null name → variant-no-name (+ variant-failed)", () => {
    const { co, p } = setup({ ...qidProduct, variants: [{ name: ["x"], title: "A" }, { name: { a: 1 }, title: "B" }, { name: null, title: "C" }] });
    const r = expandWmsLayers(co, p);
    expect(codes(r.layers[0].issues)).toEqual(["variant-no-name", "variant-failed"]);
    expect(r.layers[0].issues[0].message).toContain("name must be a string (the server throws)");
    expect(codes(r.layers[1].issues)).toEqual(["variant-no-name", "variant-failed"]);
    expect(codes(r.layers[2].issues)).toEqual(["variant-no-name", "variant-failed"]);
    expect(r.layers[2].issues[0].message).not.toContain("the server throws");
  });

  it("variants: null is treated as no variants", () => {
    const { co, p } = setup({ ...qidProduct, variants: null });
    const r = expandWmsLayers(co, p);
    expect(r.hasVariants).toBe(false);
    expect(r.layers.map((l) => l.name)).toEqual(["fmi:temperature"]);
    expect(r.layers[0].issues).toEqual([]);
    expect(json(r.layers[0].root).variants).toBeUndefined();
  });

  it("variants not an array → variants-not-array, no layers", () => {
    const { co, p } = setup({ ...qidProduct, variants: { name: "a", title: "A" } });
    const r = expandWmsLayers(co, p);
    expect(r.hasVariants).toBe(true);
    expect(r.layers).toEqual([]);
    expect(r.issues).toMatchObject([{ severity: "error", code: "variants-not-array", file: PF, path: ["variants"] }]);
  });

  it("l1.isobands switching to another file works through the reference phase", () => {
    const { co, p } = setup({
      ...qidProduct,
      variants: [
        { name: "a", title: "A" },
        { name: "b", title: "B", "l1.isobands": "json:isobands/b.json" },
      ],
    });
    const r = expandWmsLayers(co, p);
    expect(r.layers[0].issues).toEqual([]);
    expect(r.layers[1].issues).toEqual([]);
    expect(layer1(r.layers[0].root).isobands).toEqual([{ lolimit: 0 }]);
    expect(layer1(r.layers[1].root).isobands).toEqual([{ lolimit: 10 }]);
  });

  it("qid keys are case-insensitive and apply after includes (qids of included files visible)", () => {
    const { co, p } = setup(
      { title: "T", views: [{ layers: ["json:inc/l.json"] }], variants: [{ name: "a", title: "A", "L2.Parameter": "Wind" }] },
      { [`${C}/layers/inc/l.json`]: { qid: "l2", parameter: "Temperature" } },
    );
    const r = expandWmsLayers(co, p);
    expect(r.layers[0].issues).toEqual([]);
    expect(layer1(r.layers[0].root).parameter).toBe("Wind");
  });

  it("l1.paramter (typo) → variant-key-unmatched warning naming variant, key and member", () => {
    const { co, p } = setup({ ...qidProduct, variants: [{ name: "a", title: "A", "l1.paramter": "Wind" }] });
    const r = expandWmsLayers(co, p);
    expect(r.layers[0].issues).toHaveLength(1);
    const w = r.layers[0].issues[0];
    expect(w).toMatchObject({ severity: "warning", code: "variant-key-unmatched", file: PF, path: ["variants", 0, "l1.paramter"] });
    expect(w.message).toContain('"a"');
    expect(w.message).toContain("l1.paramter");
    expect(w.message).toContain("paramter");
    expect(w.message).toContain("did you mean 'parameter'?");
    // the server creates the member anyway
    expect(layer1(r.layers[0].root).paramter).toBe("Wind");
  });

  it("a member absent from a template layer is not a near-miss: no warning (R2b)", () => {
    const template = { title: "T", views: [{ layers: [{ qid: "l1", layer_type: "isoband" }] }] };
    const { co, p } = setup({ ...template, variants: [{ name: "a", title: "A", "l1.parameter": "Wind", "l1.producer": "pal" }] });
    const r = expandWmsLayers(co, p);
    expect(r.layers[0].issues).toEqual([]);
    expect(layer1(r.layers[0].root).parameter).toBe("Wind");
  });

  it("a case-only near-miss of a mixed-case member warns (keys are lower-cased before store)", () => {
    const prod = { title: "T", views: [{ layers: [{ qid: "l1", colorMap: "x" }] }] };
    const { co, p } = setup({ ...prod, variants: [{ name: "a", title: "A", "l1.colorMap": "y" }] });
    const r = expandWmsLayers(co, p);
    expect(codes(r.layers[0].issues)).toEqual(["variant-key-unmatched"]);
    expect(r.layers[0].issues[0].message).toContain("did you mean 'colorMap'?");
  });

  it("the first missing component is named, compared with the members at its level", () => {
    const prod = { title: "T", views: [{ layers: [{ qid: "l1", positions: { keyword: "k" } }] }] };
    const { co, p } = setup({ ...prod, variants: [{ name: "a", title: "A", "l1.positions.keywrd": "z" }] });
    const r = expandWmsLayers(co, p);
    expect(codes(r.layers[0].issues)).toEqual(["variant-key-unmatched"]);
    const m = r.layers[0].issues[0].message;
    expect(m).toContain("'keywrd'");
    expect(m).not.toContain("'positions.keywrd'");
    expect(m).toContain("did you mean 'keyword'?");
  });

  it("short names need case-only equality; distance > 2 does not warn", () => {
    const prod = { title: "T", views: [{ layers: [{ qid: "l1", dx: 1, parameter: "P" }] }] };
    const { co, p } = setup({ ...prod, variants: [{ name: "a", title: "A", "l1.dy": 2, "l1.paramxxxx": 3 }] });
    const r = expandWmsLayers(co, p);
    expect(r.layers[0].issues).toEqual([]);
  });

  it("checked at the moment of store: a member created by an earlier key (sorted order) is seen", () => {
    const { co, p } = setup({
      ...qidProduct,
      variants: [{ name: "a", title: "A", "l1.paramter": { x: 1 }, "l1.paramter.y": 2 }],
    });
    const r = expandWmsLayers(co, p);
    // only the first key warns; for the second, 'paramter' exists by then and 'y' has no near-miss
    expect(r.layers[0].issues.map((i) => [i.code, i.path])).toEqual([["variant-key-unmatched", ["variants", 0, "l1.paramter"]]]);
    expect(layer1(r.layers[0].root).paramter).toEqual({ x: 1, y: 2 });
  });

  it("an unmatched reference-phase qid key is checked before includes", () => {
    const { co, p } = setup({ ...qidProduct, variants: [{ name: "a", title: "A", "l1.isoband": "json:isobands/b.json" }] });
    const r = expandWmsLayers(co, p);
    expect(codes(r.layers[0].issues)).toEqual(["variant-key-unmatched"]);
  });

  it("top-level and non-qid keys never warn", () => {
    const { co, p } = setup({ ...qidProduct, variants: [{ name: "a", title: "A", abstract: "x", "foo.bar": 1 }] });
    const r = expandWmsLayers(co, p);
    expect(r.layers[0].issues).toEqual([]);
    expect(json(r.layers[0].root).foo).toEqual({ bar: 1 });
  });

  it("a variant whose resolution fails gets variant-failed; issues inside it point at the variant key", () => {
    const { co, p } = setup({
      ...qidProduct,
      variants: [
        { name: "ok", title: "A" },
        { name: "bad", title: "B", "l1.isobands": "json:isobands/missing.json", l1: 3 },
      ],
    });
    const r = expandWmsLayers(co, p);
    expect(r.layers[0].issues).toEqual([]);
    const is = r.layers[1].issues;
    expect(codes(is)).toEqual(["include-missing", "subst-matches-qid", "variant-failed"]);
    expect(is[1]).toMatchObject({ file: PF, path: ["variants", 1, "l1"] });
    expect(is[2]).toMatchObject({ severity: "error", file: PF, path: ["variants", 1] });
  });

  it("missing product file → file-missing at product level, no layers", () => {
    const { co, p } = setup({});
    const r = expandWmsLayers(co, { ...p, file: `/conf/${C}/products/nope.json` });
    expect(r.layers).toEqual([]);
    expect(codes(r.issues)).toEqual(["file-missing"]);
  });
});

describe("expandWmsLayers only", () => {
  it("expands just the wanted variant, the same as in a full expansion", () => {
    const { co, p } = setup(referenceSample);
    const all = expandWmsLayers(co, p);
    const one = expandWmsLayers(co, p, { only: 1 });
    expect(one.layers.map((l) => l.index)).toEqual([1]);
    expect(toJson(one.layers[0].root as RNode)).toEqual(toJson(all.layers[1].root as RNode));
  });
});
