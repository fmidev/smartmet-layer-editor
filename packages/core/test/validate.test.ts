import { describe, expect, it } from "vitest";
import { fixture } from "./fixtures.js";
import { openCheckout, type ProductRef, type RootKind } from "../src/tree/tree.js";
import { validateProduct } from "../src/validate/validate.js";
import type { Issue } from "../src/types.js";

const C = "wms/customers/fmi";
const PF = `/conf/${C}/products/p.json`;
const LAYERS = `/conf/${C}/layers`;

const CSS = ".cold { fill: #0000ff; }\n.warm { fill: #ff0000; }\n";
const goodIsoband = {
  qid: "t",
  layer_type: "isoband",
  css: "temp.css",
  isobands: [
    { qid: "t1", hilimit: 0, attributes: { class: "cold" } },
    { qid: "t2", lolimit: 0, attributes: { class: "warm" } },
  ],
};

function setup(product: object, extra: Record<string, string | object> = {}, root: RootKind = "wms") {
  const base = root === "wms" ? C : `${root}/customers/fmi`;
  const { fs } = fixture({
    [`${base}/products/p.json`]: product,
    [`${base}/layers/temp.css`]: CSS,
    [`${base}/symbols/dot.svg`]: "<svg/>",
    [`${base}/filters/shadow.svg`]: "<svg/>",
    [`${base}/markers/arrow.svg`]: "<svg/>",
    [`${base}/patterns/hatch.svg`]: "<svg/>",
    ...extra,
  });
  const co = openCheckout(fs, "/conf");
  const p: ProductRef = { root, customer: "fmi", file: `/conf/${base}/products/p.json`, name: "p" };
  if (root === "wms") p.layerName = "fmi:p";
  return { co, p };
}

const codes = (issues: Issue[]) => issues.map((i) => i.code);
const one = (issues: Issue[], code: string) => {
  const found = issues.filter((i) => i.code === code);
  expect(found, JSON.stringify(issues)).toHaveLength(1);
  return found[0];
};

describe("validateProduct", () => {
  it("a clean product has no issues", () => {
    const { co, p } = setup({
      title: "T",
      views: [
        {
          layers: [
            goodIsoband,
            { qid: "s", layer_type: "symbol", symbol: "dot", attributes: { filter: "url(#shadow)", "marker-end": "url(#arrow)" } },
            { qid: "f", layer_type: "frame", pattern: "hatch", attributes: { fill: "url(#hatch)" } },
          ],
        },
      ],
      styles: [{ name: "alt", layers: [{ qid: "s", symbol: "dot" }, { tag: "text" }] }],
    });
    expect(validateProduct(co, p)).toEqual([]);
  });

  it("collects resolution issues", () => {
    const { co, p } = setup({ views: [{ layers: ["json:nope.json"] }] });
    expect(codes(validateProduct(co, p))).toContain("include-missing");
  });

  it("css-missing at the css setting", () => {
    const { co, p } = setup({ views: [{ layers: [{ layer_type: "map", css: "missing.css" }] }] });
    const i = one(validateProduct(co, p), "css-missing");
    expect(i).toMatchObject({ severity: "error", file: PF, path: ["views", 0, "layers", 0, "css"] });
  });

  it("css name with .. reports path-rejected", () => {
    const { co, p } = setup({ views: [{ layers: [{ layer_type: "map", css: "../secret.css" }] }] });
    const issues = validateProduct(co, p);
    expect(codes(issues)).toEqual(["path-rejected"]);
    expect(issues[0].message).toContain("'../secret.css'");
    expect(issues[0].message).toContain('"./" or ".."');
    expect(issues[0].severity).toBe("error");
  });

  it("symbol name containing ./ reports path-rejected", () => {
    const { co, p } = setup({ views: [{ layers: [{ layer_type: "symbol", symbol: "a/./dot" }] }] });
    const issues = validateProduct(co, p);
    expect(codes(issues)).toEqual(["path-rejected"]);
    expect(issues[0].message).toContain("'a/./dot'");
  });

  it("a CSS file that is not valid UTF-8 → file-not-utf8 at the file, not css-missing", () => {
    const { co, p } = setup(
      { views: [{ layers: [{ layer_type: "map", css: "latin1.css" }] }] },
      { [`${C}/layers/latin1.css`]: new Uint8Array([0x2e, 0x61, 0x7b, 0x7d, 0x2f, 0x2a, 0xe4, 0x2a, 0x2f]) },
    );
    const issues = validateProduct(co, p);
    expect(codes(issues)).toEqual(["file-not-utf8"]);
    expect(issues[0]).toMatchObject({ severity: "error", file: `${LAYERS}/latin1.css` });
  });

  it("css-missing inside an include is reported at the included file", () => {
    const { co, p } = setup(
      { views: [{ layers: ["json:shared.json", "json:shared.json"] }] },
      { [`${C}/layers/shared.json`]: { layer_type: "map", css: "missing.css" } },
    );
    const i = one(validateProduct(co, p), "css-missing");
    expect(i).toMatchObject({ file: `${LAYERS}/shared.json`, path: ["css"] });
  });

  it("runs the scale checks", () => {
    const { co, p } = setup({
      views: [
        {
          layers: [
            {
              ...goodIsoband,
              isobands: [
                { qid: "t1", hilimit: 0, attributes: { class: "cold" } },
                { qid: "t2", lolimit: 1, attributes: { class: "nope" } },
              ],
            },
          ],
        },
      ],
    });
    const c = codes(validateProduct(co, p));
    expect(c).toContain("scale-gap");
    expect(c).toContain("scale-class-missing");
    expect(c).toContain("scale-css-unused");
  });

  it("walks nested layers, defs.layers and style layers", () => {
    const { co, p } = setup({
      defs: { layers: [{ layer_type: "map", css: "d.css" }] },
      views: [{ layers: [{ layer_type: "tag", layers: [{ layer_type: "map", css: "n.css" }] }] }],
      styles: [{ name: "s", layers: [{ tag: "g", css: "s.css" }] }],
    });
    const paths = validateProduct(co, p)
      .filter((i) => i.code === "css-missing")
      .map((i) => i.path);
    expect(paths).toEqual(
      expect.arrayContaining([
        ["defs", "layers", 0, "css"],
        ["views", 0, "layers", 0, "layers", 0, "css"],
        ["styles", 0, "layers", 0, "css"],
      ]),
    );
  });

  it("svg-missing for symbols, url(#…) attributes and frame patterns", () => {
    const { co, p } = setup({
      views: [
        {
          layers: [
            {
              layer_type: "symbol",
              symbol: "nosym",
              symbols: { temperature: [{ value: 1, symbol: "nosym2" }] },
              attributes: {
                filter: "url(#nofilter)",
                marker: "url(#nomarker?size=2)",
                fill: "url(#nopattern)",
                linearGradient: "url(#nogradient)",
              },
            },
            { layer_type: "frame", pattern: "nopat" },
            // not looked up by the server: plain attribute values, layer-level filter
            { layer_type: "isoline", filter: "x", attributes: { filter: "plain", fill: "red" } },
          ],
        },
      ],
    });
    const svg = validateProduct(co, p).filter((i) => i.code === "svg-missing");
    expect(svg.map((i) => JSON.stringify(i.path)).sort()).toEqual([
      ["views", 0, "layers", 0, "symbol"],
      ["views", 0, "layers", 0, "symbols", "temperature", 0, "symbol"],
      ["views", 0, "layers", 0, "attributes", "fill"],
      ["views", 0, "layers", 0, "attributes", "filter"],
      ["views", 0, "layers", 0, "attributes", "linearGradient"],
      ["views", 0, "layers", 0, "attributes", "marker"],
      ["views", 0, "layers", 1, "pattern"],
    ].map((x) => JSON.stringify(x)).sort());
    expect(svg.every((i) => i.severity === "error")).toBe(true);
    expect(svg.find((i) => i.path?.at(-1) === "marker")?.message).toContain("nomarker");
  });

  it("svg-missing for url(#…) attributes of the product and of views", () => {
    const { co, p } = setup({
      attributes: { filter: "url(#nofilter)" },
      views: [{ attributes: { "marker-start": "url(#nomarker)" }, layers: [] }],
    });
    const svg = validateProduct(co, p).filter((i) => i.code === "svg-missing");
    expect(svg.map((i) => i.path)).toEqual([["attributes", "filter"], ["views", 0, "attributes", "marker-start"]]);
  });

  it("legend symbols: start / end are symbols, css is a style sheet", () => {
    const { co, p } = setup({
      views: [
        {
          layers: [
            { layer_type: "legend", symbols: { symbol: "dot", start: "nostart", end: "noend", css: "nolegend.css" } },
            { layer_type: "legend", symbols: { symbol: "dot", start: "dot", end: "dot", css: "temp.css" } },
          ],
        },
      ],
    });
    const issues = validateProduct(co, p);
    expect(issues.filter((i) => i.code === "svg-missing").map((i) => i.path)).toEqual([
      ["views", 0, "layers", 0, "symbols", "start"],
      ["views", 0, "layers", 0, "symbols", "end"],
    ]);
    expect(one(issues, "css-missing").path).toEqual(["views", 0, "layers", 0, "symbols", "css"]);
  });

  it("names already defined in the document are not looked up", () => {
    const { co, p } = setup({
      defs: {
        symbols: { mysym: "data:,<svg/>" },
        patterns: { mypat: "data:,<svg/>" },
        layers: [{ tag: "filter", attributes: { id: "myfilter" } }],
      },
      views: [
        {
          layers: [
            // defs.symbols / defs.patterns: State::getSymbol / getPattern use them first
            { layer_type: "symbol", symbol: "mysym" },
            { layer_type: "frame", pattern: "mypat" },
            // an id defined in the document: addId fails, nothing is included
            { layer_type: "map", attributes: { filter: "url(#myfilter)" } },
            // symbols are compared as the normalised IRI ('/' → '_')
            { qid: "w_x", layer_type: "symbol", symbol: "w/x" },
            { layer_type: "symbol", symbol: "y/z" },
            // url(#…) attributes go to the plugin directly: defs.patterns does not help
            { layer_type: "map", attributes: { fill: "url(#mypat)" } },
          ],
        },
      ],
    });
    const svg = validateProduct(co, p).filter((i) => i.code === "svg-missing");
    expect(svg.map((i) => i.path)).toEqual([
      ["views", 0, "layers", 4, "symbol"],
      ["views", 0, "layers", 5, "attributes", "fill"],
    ]);
  });

  it("an id attribute short-circuits a url(#…) lookup", () => {
    const { co, p } = setup({
      views: [{ layers: [{ layer_type: "map", attributes: { id: "rect", filter: "url(#rect)" } }] }],
    });
    expect(codes(validateProduct(co, p))).not.toContain("svg-missing");
  });

  it("qid-invalid for a numeric qid in a wms product without variants, as in dali", () => {
    const product = { title: "T", views: [{ layers: [{ qid: 12, layer_type: "text" }] }] };
    for (const root of ["wms", "dali"] as const) {
      const { co, p } = setup(product, {}, root);
      expect(codes(validateProduct(co, p)).filter((c) => c === "qid-invalid")).toEqual(["qid-invalid"]);
    }
  });

  it("qid-invalid for an object or array qid when styles are matched", () => {
    const { co, p } = setup({
      views: [{ layers: [{ qid: { a: 1 }, layer_type: "map" }, { qid: "b", layer_type: "map" }] }],
      styles: [{ name: "s", layers: [{ qid: ["x"] }, { qid: "b" }] }],
    });
    const bad = validateProduct(co, p).filter((i) => i.code === "qid-invalid" && i.message.includes("style"));
    expect(bad.map((i) => [i.severity, i.path])).toEqual([
      ["error", ["views", 0, "layers", 0, "qid"]],
      ["error", ["styles", 0, "layers", 0, "qid"]],
    ]);
  });

  it("style-qid-unmatched for a style layer qid not among the view qids", () => {
    const { co, p } = setup({
      views: [{ layers: [{ qid: "a", layer_type: "map", layers: [{ qid: "nested", layer_type: "map" }] }] }],
      styles: [
        {
          name: "s",
          layers: [{ qid: "a" }, { qid: "nested" }, { qid: "A" }, { tag: "g" }, { css_only: true }],
        },
      ],
    });
    const i = one(validateProduct(co, p), "style-qid-unmatched");
    expect(i).toMatchObject({ severity: "warning", file: PF, path: ["styles", 0, "layers", 2, "qid"] });
  });

  it("style-aborted at the first matched view layer without layer_type, in sorted qid order", () => {
    const { co, p } = setup({
      views: [{ layers: [{ qid: "z", layer_type: "map" }, { qid: "b" }, { qid: "a", layer_type: null }, { qid: "c" }] }],
      styles: [{ name: "s", layers: [{ qid: "z" }, { qid: "b" }, { qid: "a" }] }],
    });
    const i = one(validateProduct(co, p), "style-aborted");
    expect(i).toMatchObject({ severity: "warning", file: PF, path: ["views", 0, "layers", 2] });
    expect(i.message).toContain("'s'");
    expect(i.message).toContain("a, b, z");
  });

  it("a view layer without layer_type that no style matches does not abort", () => {
    const { co, p } = setup({
      views: [{ layers: [{ qid: "a" }, { qid: "z", layer_type: "map" }] }],
      styles: [{ name: "s", layers: [{ qid: "z" }] }],
    });
    expect(codes(validateProduct(co, p))).not.toContain("style-aborted");
  });

  it("checks a view layer as the style changes it", () => {
    const { co, p } = setup(
      {
        views: [{ layers: [goodIsoband] }],
        styles: [{ name: "s", layers: [{ qid: "t", css: "other.css" }] }],
      },
      { [`${C}/layers/other.css`]: ".cold { fill: #000; }\n" },
    );
    const i = one(validateProduct(co, p), "scale-class-missing");
    expect(i.message).toContain("warm");
  });

  it("checks every variant of a wms product", () => {
    const { co, p } = setup({
      views: [{ layers: [{ qid: "l1", layer_type: "map", css: "temp.css" }] }],
      variants: [
        { name: "fmi:a", title: "A" },
        { name: "fmi:b", title: "B", "l1.css": "gone.css" },
      ],
    });
    const i = one(validateProduct(co, p), "css-missing");
    expect(i.message).toContain("gone.css");
  });

  it("validates dali products", () => {
    const { co, p } = setup({ views: [{ layers: [{ layer_type: "map", css: "missing.css" }] }] }, {}, "dali");
    expect(codes(validateProduct(co, p))).toEqual(["css-missing"]);
  });
});

describe("dangling references", () => {
  it("id-missing for mask, clip-path and href references to an id defined nowhere", () => {
    const { co, p } = setup({
      views: [
        {
          layers: [
            { tag: "mask", attributes: { id: "m" } },
            { layer_type: "isoband", qid: "t", isobands: [{ qid: "t1" }] },
            { layer_type: "isoline", attributes: { mask: "url(#m)", "clip-path": "url(#gone)" } },
            // the band's path id is "<layer qid>.<band qid>" (IsobandLayer.cpp): "t1" alone is not written
            { tag: "use", attributes: { "xlink:href": "#t1" } },
            { tag: "use", attributes: { "xlink:href": "#t.t1" } },
            { tag: "use", attributes: { href: "#nothing" } },
            // a band of a layer without qid: the band qid alone; a map layer's qid is its id
            { layer_type: "isoline", isolines: [{ qid: "l1" }] },
            { layer_type: "map", qid: "borders" },
            { layer_type: "group", qid: "grp" },
            { tag: "use", attributes: { "xlink:href": "#l1" } },
            { tag: "use", attributes: { "xlink:href": "#borders" } },
            // a group's qid is not written as an id
            { tag: "use", attributes: { "xlink:href": "#grp" } },
            // autoqid names the bands without qid; decimal dots become commas
            { layer_type: "isoband", qid: "a", autoqid: "b_{}_{}", isobands: [{ lolimit: 0.5, hilimit: 1 }, { qid: "x.5" }] },
            { tag: "use", attributes: { "xlink:href": "#a.b_0,5_1" } },
            { tag: "use", attributes: { "xlink:href": "#a.x,5" } },
            // a styled map writes <qid>1, <qid>2…; graticule's qid is not written; generated isolines
            { layer_type: "map", qid: "areas", styles: { field: "name" } },
            { layer_type: "graticule", qid: "grat" },
            { layer_type: "isoline", qid: "g", isolines: { startvalue: 0, endvalue: 1, interval: 0.5, qidprefix: "p" } },
            { layer_type: "isoline", isolines: { startvalue: 10, endvalue: 20, interval: 10 } },
            { tag: "use", attributes: { "xlink:href": "#areas12" } },
            { tag: "use", attributes: { "xlink:href": "#areas" } },
            { tag: "use", attributes: { "xlink:href": "#grat" } },
            { tag: "use", attributes: { "xlink:href": "#g.p_0,5" } },
            { tag: "use", attributes: { "xlink:href": "#isoline_20" } },
          ],
        },
      ],
    });
    const missing = validateProduct(co, p).filter((i) => i.code === "id-missing");
    expect(missing.map((i) => [i.severity, i.path])).toEqual([
      ["warning", ["views", 0, "layers", 2, "attributes", "clip-path"]],
      ["warning", ["views", 0, "layers", 3, "attributes", "xlink:href"]],
      ["warning", ["views", 0, "layers", 5, "attributes", "href"]],
      ["warning", ["views", 0, "layers", 11, "attributes", "xlink:href"]],
      ["warning", ["views", 0, "layers", 20, "attributes", "xlink:href"]],
      ["warning", ["views", 0, "layers", 21, "attributes", "xlink:href"]],
    ]);
    expect(missing[0].message).toContain("'gone'");
  });

  it("ref-missing when a ref: target does not exist", () => {
    const { co, p } = setup({ defs: { x: "ref:views[0].layers[3]" }, views: [{ layers: [{ layer_type: "map" }] }] });
    expect(codes(validateProduct(co, p))).toContain("ref-missing");
  });
});
