import { describe, expect, it } from "vitest";
import { fixture } from "./fixtures.js";
import { fromJson, type RNode } from "../src/resolve/rnode.js";
import { openCheckout, type ProductRef } from "../src/tree/tree.js";
import { resolveProduct } from "../src/resolve/product.js";
import { parseCssDoc } from "../src/cssdoc/cssdoc.js";
import type { JsonValue } from "../src/types.js";
import { checkScale, formatAuto, formatFmtDouble, readScale, type Scale } from "../src/scale/scale.js";

const C = "wms/customers/fmi";
const LAYERS = `/conf/${C}/layers`;
const PF = `/conf/${C}/products/p.json`;

describe("formatFmtDouble", () => {
  it.each([
    [10, "10"],
    [0.5, "0.5"],
    [-2.5, "-2.5"],
    [0.0001, "0.0001"],
    [0.00001, "1e-05"],
    [1e16, "1e+16"],
    [123456.789, "123456.789"],
    // verified against fmt 12.1 (fmt::print("{}", d))
    [1e21, "1e+21"],
    [123456789012345680, "1.2345678901234568e+17"],
    [-0, "-0"],
    [0, "0"],
    [5e-324, "5e-324"],
    [0.1 + 0.2, "0.30000000000000004"],
    [1e15, "1000000000000000"],
    [1234567890123456.7, "1234567890123456.8"],
    [9999999999999998, "9999999999999998"],
    [1.5e-5, "1.5e-05"],
    [2.5e-7, "2.5e-07"],
    [1e300, "1e+300"],
    [-1e16, "-1e+16"],
    [1.7976931348623157e308, "1.7976931348623157e+308"],
    [Infinity, "inf"],
    [-Infinity, "-inf"],
    [NaN, "nan"],
  ])("%s → %s", (x, s) => {
    expect(formatFmtDouble(x)).toBe(s);
  });
});

describe("formatAuto", () => {
  it("isoband form", () => {
    expect(formatAuto("t_{}_{}", 0.5, undefined)).toBe("t_0,5_inf");
    expect(formatAuto("t_{}_{}", undefined, undefined)).toBe("t_nan_nan");
    expect(formatAuto("t_{}_{}", undefined, -2.5)).toBe("t_-inf_-2,5");
    expect(formatAuto("t_{}_{}", 0.00001, 1e16)).toBe("t_1e-05_1e+16");
    expect(formatAuto("{{t}}_{}", 1, 2)).toBe("{t}_1");
  });
});

/** A one-layer product; returns the resolved layer RNode. */
function layerOf(layer: Record<string, JsonValue>, extra: Record<string, string | object> = {}) {
  const { fs } = fixture({ [`${C}/products/p.json`]: { views: [{ layers: [layer] }] }, ...extra });
  const co = openCheckout(fs, "/conf");
  const p: ProductRef = { root: "wms", customer: "fmi", file: PF, name: "p", layerName: "fmi:p" };
  const r = resolveProduct(co, p);
  expect(r.issues).toEqual([]);
  const views = (r.root as RNode & { kind: "object" }).entries.get("views") as RNode & { kind: "array" };
  const layers = (views.items[0] as RNode & { kind: "object" }).entries.get("layers") as RNode & { kind: "array" };
  return { co, layer: layers.items[0] };
}

function scaleOf(layer: Record<string, JsonValue>, extra: Record<string, string | object> = {}): Scale {
  const { co, layer: n } = layerOf(layer, extra);
  const s = readScale(co, "wms", "fmi", n);
  expect(s).toBeDefined();
  return s!;
}

const codes = (s: Scale) => checkScale(s, s.cssDoc).map((i) => i.code).sort();

describe("readScale", () => {
  it("a numeric qid is jsoncpp asString (%.17g); numeric attributes are Fmi::to_string (%g)", () => {
    // collect_qids rejects a non-string qid in a product, so the layer is built directly.
    const { co } = layerOf({ layer_type: "map" });
    const layer = fromJson(
      { layer_type: "isoband", isobands: [{ qid: 0.1, lolimit: 0, hilimit: 1, attributes: { "stroke-width": 0.1, opacity: 0.123456789, x: 2 } }] },
      { file: PF, path: [] },
    );
    const s = readScale(co, "wms", "fmi", layer)!;
    expect(s.bands[0].qid).toBe("0,10000000000000001");
    expect(s.bands[0].attributes).toEqual({ "stroke-width": "0.1", opacity: "0.123457", x: "2" });
  });

  it("returns undefined for other layer types", () => {
    const { co, layer } = layerOf({ layer_type: "map" });
    expect(readScale(co, "wms", "fmi", layer)).toBeUndefined();
  });

  it("bands from an include keep the included file as origin; inline fill is colourSource inline", () => {
    const s = scaleOf(
      { layer_type: "isoband", isobands: "json:isobands/a.json" },
      { [`${C}/layers/isobands/a.json`]: [{ lolimit: 0, hilimit: 1, attributes: { fill: "#ff0000" } }, { lolimit: 1 }] },
    );
    expect(s.kind).toBe("isoband");
    expect(s.bands).toHaveLength(2);
    expect(s.bands[0].origin.file).toBe(`${LAYERS}/isobands/a.json`);
    expect(s.bands[0].origin.path).toEqual([0]);
    expect(s.bands[0].colourSource).toBe("inline");
    expect(s.bands[0].fill).toMatchObject({ kind: "rgba", r: 255, g: 0, b: 0, a: 1 });
    expect(s.bands[1]).toMatchObject({ lo: 1, colourSource: "none" });
    expect(s.bands[1].hi).toBeUndefined();
    expect(s.bands[1].fill).toBeUndefined();
    expect(s.layerOrigin.file).toBe(PF);
  });

  it("CSS class rule beats inline attribute (R18), last duplicate rule wins (R17)", () => {
    const s = scaleOf(
      {
        layer_type: "isoband",
        css: "t.css",
        isobands: [
          { lolimit: 0, hilimit: 1, attributes: { class: "a", fill: "#00ff00", stroke: "#0000ff" } },
          { lolimit: 1, hilimit: 2, attributes: { class: "b" } },
        ],
      },
      { [`${C}/layers/t.css`]: ".a { fill: #ff0000; }\n.b { fill: #111111; }\n.b { fill: #222222; }\n" },
    );
    expect(s.cssFile).toBe(`${LAYERS}/t.css`);
    expect(s.bands[0]).toMatchObject({ className: "a", colourSource: "css" });
    expect(s.bands[0].fill).toMatchObject({ r: 255, g: 0, b: 0 });
    expect(s.bands[0].stroke).toMatchObject({ r: 0, g: 0, b: 255 }); // CSS does not set stroke
    expect(s.bands[1].fill).toMatchObject({ r: 0x22, g: 0x22, b: 0x22 });
    const issues = checkScale(s, s.cssDoc);
    expect(issues).toEqual([
      expect.objectContaining({ code: "css-duplicate-class", severity: "warning", file: `${LAYERS}/t.css` }),
    ]);
  });

  it("a band with no colour of its own inherits from the layer's group (layer class rule, then layer attribute)", () => {
    const s = scaleOf(
      {
        layer_type: "isoline",
        css: "l.css",
        attributes: { class: "Lines", fill: "none" },
        isolines: [{ value: 0 }, { value: 1, attributes: { stroke: "#0000ff" } }, { value: 2, attributes: { class: "Own" } }],
      },
      { [`${C}/layers/l.css`]: ".Lines { stroke: #ff0000; }\n.Own { stroke: #00ff00; fill: #111111; }\n" },
    );
    expect(s.bands.map((b) => [b.colourSource, b.strokeSource, b.fill?.kind, b.stroke?.source])).toEqual([
      ["layer", "layer", "none", "#ff0000"],
      ["layer", "inline", "none", "#0000ff"],
      ["css", "css", "rgba", "#00ff00"],
    ]);
  });

  it("value sets both limits; autoqid/autoclass fill the missing ones; dots become commas in every qid", () => {
    const s = scaleOf({
      layer_type: "isoband",
      autoqid: "q_{}_{}",
      autoclass: "c_{}_{}",
      isobands: [{ value: 2.5 }, { qid: "my_qid", lolimit: 3, attributes: { class: "keep.me" } }, { hilimit: 0 }],
    });
    expect(s.bands.map((b) => [b.qid, b.className, b.lo, b.hi])).toEqual([
      ["q_2,5_2,5", "c_2,5_2,5", 2.5, 2.5],
      ["my_qid", "keep.me", 3, undefined],
      ["q_-inf_0", "c_-inf_0", undefined, 0],
    ]);
  });

  it("isolines: array form with autoqid/autoclass on value", () => {
    const s = scaleOf({
      layer_type: "isoline",
      autoqid: "iso_{}",
      autoclass: "Iso_{}",
      isolines: [{ value: 0.5 }, { value: 1, qid: "x" }, { attributes: { stroke: "red" } }],
    });
    expect(s.kind).toBe("isoline");
    expect(s.bands.map((b) => [b.qid, b.className, b.value])).toEqual([
      ["iso_0,5", "Iso_0,5", 0.5],
      ["x", "Iso_1", 1],
      ["iso_0", "Iso_0", 0], // Isoline::value defaults to 0.0
    ]);
    expect(s.bands[2].colourSource).toBe("none"); // only stroke set inline; colourSource follows fill
    expect(s.bands[2].stroke).toMatchObject({ r: 255, g: 0, b: 0 });
  });

  it("isolines given as an object are a generator: no bands, no gap checks", () => {
    const s = scaleOf({ layer_type: "isoline", isolines: { startvalue: 0, endvalue: 10, interval: 2 } });
    expect(s.kind).toBe("isoline-generator");
    expect(s.bands).toEqual([]);
    expect(s.generator).toEqual({ startvalue: 0, endvalue: 10, interval: 2 });
    expect(checkScale(s, undefined)).toEqual([]);
  });
});

/** Build a Scale directly from band specs (no checkout). */
function isobandScale(bands: JsonValue[], css?: string): Scale {
  const { fs } = fixture(css === undefined ? {} : { [`${C}/layers/s.css`]: css });
  const co = openCheckout(fs, "/conf");
  const layer = fromJson(
    { layer_type: "isoband", isobands: bands, ...(css === undefined ? {} : { css: "s.css" }) },
    { file: PF, path: ["views", 0, "layers", 0] },
  );
  return readScale(co, "wms", "fmi", layer)!;
}

describe("checkScale", () => {
  it("contiguous scale in any order is clean", () => {
    const s = isobandScale([{ lolimit: 10 }, { lolimit: 0, hilimit: 10 }, { hilimit: 0 }]);
    expect(checkScale(s, undefined)).toEqual([]);
  });

  it("gap", () => {
    const s = isobandScale([{ hilimit: 0 }, { lolimit: 1, hilimit: 2 }]);
    const issues = checkScale(s, undefined);
    expect(issues).toEqual([
      expect.objectContaining({ code: "scale-gap", severity: "warning", file: PF, path: ["views", 0, "layers", 0, "isobands", 1] }),
    ]);
    expect(issues[0].message).toContain("0");
    expect(issues[0].message).toContain("1");
  });

  it("overlap, including an open-ended band followed by another", () => {
    expect(codes(isobandScale([{ lolimit: 0, hilimit: 2 }, { lolimit: 1, hilimit: 3 }]))).toEqual(["scale-overlap"]);
    expect(codes(isobandScale([{ lolimit: 0 }, { lolimit: 5, hilimit: 6 }]))).toEqual(["scale-overlap"]);
  });

  it("tolerance 1e-9 and point bands", () => {
    expect(codes(isobandScale([{ lolimit: 0, hilimit: 0.1 + 0.2 }, { lolimit: 0.3, hilimit: 1 }]))).toEqual([]);
    expect(codes(isobandScale([{ hilimit: 0 }, { value: 0 }, { lolimit: 0 }]))).toEqual([]);
  });

  it("a band with neither limit is the missing-value band (contour engine NaN…NaN): not in gap/overlap checks", () => {
    expect(codes(isobandScale([{ qid: "missing" }, { hilimit: 0 }, { lolimit: 0 }]))).toEqual([]);
  });

  it("no gap next to a point band (categorical value scales)", () => {
    expect(codes(isobandScale([{ value: 0 }, { value: 1 }, { value: 2 }, { lolimit: 5 }]))).toEqual([]);
  });

  it("identical point bands are an overlap (R-minor 3)", () => {
    const issues = checkScale(isobandScale([{ value: 1, qid: "a" }, { value: 2 }, { value: 1, qid: "b" }]), undefined);
    expect(issues.map((i) => [i.code, i.severity])).toEqual([["scale-overlap", "warning"]]);
    expect(issues[0].message).toContain("'a'");
    expect(issues[0].message).toContain("'b'");
  });

  it("an inverted band (lo > hi) is scale-inverted and takes no part in gap/overlap (R20)", () => {
    const issues = checkScale(
      isobandScale([{ hilimit: -44 }, { lolimit: -44, hilimit: -42 }, { lolimit: -40, hilimit: -42 }, { lolimit: -42 }]),
      undefined,
    );
    expect(issues).toEqual([
      expect.objectContaining({ code: "scale-inverted", severity: "error", path: ["views", 0, "layers", 0, "isobands", 2] }),
    ]);
    expect(issues[0].message).toContain("-40");
    expect(issues[0].message).toContain("-42");
  });

  it("one wide band over several later bands is one overlap issue on the wide band", () => {
    const bands: JsonValue[] = [
      { qid: "wide", lolimit: 0, hilimit: 100 },
      ...[1, 2, 3, 4, 5].map((i) => ({ qid: `b${i}`, lolimit: i * 10, hilimit: i * 10 + 10 })),
      { qid: "top", lolimit: 100 },
    ];
    const issues = checkScale(isobandScale(bands), undefined);
    expect(issues).toEqual([
      expect.objectContaining({ code: "scale-overlap", severity: "warning", path: ["views", 0, "layers", 0, "isobands", 0] }),
    ]);
    expect(issues[0].message).toContain("'wide'");
    expect(issues[0].message).toContain("5 following bands");
  });

  it("gap severity: info when narrower than 1% of the narrower adjacent band (R23), else warning", () => {
    const hair = checkScale(isobandScale([{ lolimit: 0, hilimit: 4.99 }, { lolimit: 5, hilimit: 10 }]), undefined);
    expect(hair.map((i) => [i.code, i.severity])).toEqual([["scale-gap", "info"]]);
    const real = checkScale(isobandScale([{ lolimit: 0, hilimit: 4.9 }, { lolimit: 5, hilimit: 10 }]), undefined);
    expect(real.map((i) => [i.code, i.severity])).toEqual([["scale-gap", "warning"]]);
    // open-ended neighbours have no finite width: warning
    const open = checkScale(isobandScale([{ hilimit: 0 }, { lolimit: 0.001 }]), undefined);
    expect(open.map((i) => [i.code, i.severity])).toEqual([["scale-gap", "warning"]]);
  });

  it("a band nested in a wider one does not create a false gap", () => {
    expect(codes(isobandScale([{ lolimit: 0, hilimit: 10 }, { lolimit: 2, hilimit: 3 }, { lolimit: 10, hilimit: 11 }]))).toEqual([
      "scale-overlap",
    ]);
  });

  it("an explicit dotted qid also gets commas (apply_autoqid replaces in every qid)", () => {
    // collectQids reports qid-invalid for such a qid in a product; the scale still mirrors the server.
    expect(isobandScale([{ qid: "a.b" }]).bands[0].qid).toBe("a,b");
  });

  it("duplicate qid", () => {
    const issues = checkScale(isobandScale([{ qid: "a", hilimit: 0 }, { qid: "a", lolimit: 0 }]), undefined);
    expect(issues).toEqual([expect.objectContaining({ code: "scale-duplicate-qid", severity: "error", path: ["views", 0, "layers", 0, "isobands", 1, "qid"] })]);
  });

  it("missing class (error) and unused class rule (info)", () => {
    const css = ".a { fill: red; }\n.unused { fill: blue; }\n.b, .c { fill: green; }\n";
    const s = isobandScale([{ hilimit: 0, attributes: { class: "a" } }, { lolimit: 0, attributes: { class: "nope" } }], css);
    const issues = checkScale(s, s.cssDoc);
    expect(issues.map((i) => [i.code, i.severity])).toEqual([
      ["scale-class-missing", "error"],
      ["scale-css-unused", "info"],
    ]);
    expect(issues[0]).toMatchObject({ path: ["views", 0, "layers", 0, "isobands", 1, "attributes", "class"] });
    expect(issues[0].message).toContain("nope");
    expect(issues[1]).toMatchObject({ file: `${LAYERS}/s.css` });
    expect(issues[1].message).toContain("unused");
  });

  it("no class checks without a CSS document", () => {
    const s = isobandScale([{ attributes: { class: "x" } }]);
    expect(checkScale(s, undefined)).toEqual([]);
  });

  it("duplicate class rule only warns when a band uses it", () => {
    const css = ".a { fill: red; }\n.a { fill: blue; }\n.z { fill: red; }\n.z { fill: blue; }\n";
    const s = isobandScale([{ attributes: { class: "a" } }], css);
    const issues = checkScale(s, s.cssDoc);
    expect(issues.map((i) => i.code)).toEqual(["css-duplicate-class", "scale-css-unused"]);
    expect(issues[0].message).toContain(".a");
    expect(s.bands[0].fill).toMatchObject({ r: 0, g: 0, b: 255 });
  });
});
