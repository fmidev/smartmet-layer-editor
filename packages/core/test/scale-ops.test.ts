import { describe, expect, it } from "vitest";
import { fixture } from "./fixtures.js";
import { applyJsonEdits } from "../src/jsondoc/edit.js";
import { applyCssEdits } from "../src/cssdoc/cssdoc.js";
import { openCheckout, type ProductRef } from "../src/tree/tree.js";
import { resolveProduct } from "../src/resolve/product.js";
import type { RNode } from "../src/resolve/rnode.js";
import type { JsonValue } from "../src/types.js";
import { checkScale, readScale, type Scale } from "../src/scale/scale.js";
import {
  applyPalette,
  copyPalette,
  detectPattern,
  insertBand,
  mergeBands,
  regenerateNames,
  ScaleOpError,
  setBandColour,
  setBandStrokeWidth,
  setGenerator,
  shiftLimits,
  splitBand,
  type FileEdits,
} from "../src/edit/scale-ops.js";

const C = "wms/customers/fmi";
const ABS = (rel: string) => `/conf/${rel}`;
const PRODUCT = `${C}/products/p.json`;
const BANDS = `${C}/layers/isobands/t.json`;
const CSS = `${C}/layers/t.css`;

type Files = Record<string, string>;
const json = (v: JsonValue) => JSON.stringify(v, null, 2) + "\n";

/** Reads the scale of the product's first layer. */
function load(files: Files): Scale {
  const { fs } = fixture(files);
  const co = openCheckout(fs, "/conf");
  const p: ProductRef = { root: "wms", customer: "fmi", file: ABS(PRODUCT), name: "p", layerName: "fmi:p" };
  const r = resolveProduct(co, p);
  expect(r.issues).toEqual([]);
  const views = (r.root as RNode & { kind: "object" }).entries.get("views") as RNode & { kind: "array" };
  const layers = (views.items[0] as RNode & { kind: "object" }).entries.get("layers") as RNode & { kind: "array" };
  const s = readScale(co, "wms", "fmi", layers.items[0]);
  expect(s).toBeDefined();
  return s!;
}

/** Applies every edit (all must succeed) and returns the new file set. */
function apply(files: Files, edits: FileEdits): Files {
  const out = { ...files };
  for (const fe of edits) {
    const rel = Object.keys(out).find((k) => ABS(k) === fe.file);
    expect(rel, fe.file).toBeDefined();
    let text = out[rel!];
    if (fe.json) {
      const r = applyJsonEdits(text, fe.json);
      if (!r.ok) throw new Error(`${fe.file}: ${r.reason}`);
      text = r.text;
    }
    if (fe.css) {
      const r = applyCssEdits(text, fe.css);
      if (!r.ok) throw new Error(`${fe.file}: ${r.reason}`);
      text = r.text;
    }
    out[rel!] = text;
  }
  return out;
}

const scaleIssues = (s: Scale) =>
  checkScale(s, s.cssDoc)
    .filter((i) => ["scale-gap", "scale-overlap", "scale-inverted", "scale-duplicate-qid", "scale-class-missing"].includes(i.code))
    .map((i) => i.code)
    .sort();

/** Applies edits, re-reads the scale and checks that no new gap/overlap/... issue appeared. */
function run(files: Files, edits: FileEdits): { files: Files; scale: Scale } {
  const before = scaleIssues(load(files));
  const after = apply(files, edits);
  const scale = load(after);
  expect(scaleIssues(scale)).toEqual(before);
  return { files: after, scale };
}

const hex = (s: Scale, prop: "fill" | "stroke" = "fill") =>
  s.bands.map((b) => {
    const c = b[prop];
    return c?.kind === "rgba" ? `#${[c.r, c.g, c.b].map((x) => x.toString(16).padStart(2, "0")).join("")}` : undefined;
  });
const limits = (s: Scale) => s.bands.map((b) => [b.lo ?? null, b.hi ?? null]);

// --- fixtures ---------------------------------------------------------------------------------

/** Isoband scale in its own file with a CSS file; names follow Temperature_{}_{}. */
function isobandFiles(): Files {
  const names = (lo: number, hi: number) => `Temperature_${lo}_${hi}`;
  const lims = [
    [-10, 0],
    [0, 10],
    [10, 20],
  ];
  return {
    [PRODUCT]: json({ views: [{ layers: [{ layer_type: "isoband", css: "t.css", isobands: "json:isobands/t.json" }] }] }),
    [BANDS]: json(lims.map(([lo, hi]) => ({ qid: names(lo, hi), lolimit: lo, hilimit: hi, attributes: { class: names(lo, hi) } }))),
    [CSS]:
      ".Temperature_-10_0 { fill: #0000ff; stroke-width: 0.5; }\n" +
      ".Temperature_0_10 { fill: #00ff00; stroke-width: 0.5; }\n" +
      ".Temperature_10_20 { fill: #ff0000; stroke-width: 0.5; }\n",
  };
}

/** Isobands inline in the product, inline fills, names without a pattern. */
function inlineIsobandFiles(): Files {
  return {
    [PRODUCT]: json({
      views: [
        {
          layers: [
            {
              layer_type: "isoband",
              isobands: [
                { qid: "low", lolimit: 0, hilimit: 1, attributes: { fill: "rgb(255,0,0)", "stroke-width": 0.5 } },
                { qid: "mid", lolimit: 1, hilimit: 2, attributes: { fill: "#00ff00" } },
                { qid: "high", lolimit: 2, attributes: { fill: "blue" } },
              ],
            },
          ],
        },
      ],
    }),
  };
}

/** Isolines inline in the product, stroke inline. */
function isolineFiles(): Files {
  return {
    [PRODUCT]: json({
      views: [
        {
          layers: [
            {
              layer_type: "isoline",
              isolines: [
                { value: 0, attributes: { stroke: "rgba(255,0,0,0.50)" } },
                { value: 5, attributes: { stroke: "#00ff00" } },
                { value: 10, attributes: { stroke: "#0000ff" } },
              ],
            },
          ],
        },
      ],
    }),
  };
}

/** Isobands with autoqid / autoclass on the layer. */
function autoFiles(): Files {
  return {
    [PRODUCT]: json({
      views: [
        {
          layers: [
            {
              layer_type: "isoband",
              css: "t.css",
              autoqid: "T_{}_{}",
              autoclass: "T_{}_{}",
              isobands: [
                { lolimit: 0, hilimit: 5 },
                { lolimit: 5, hilimit: 10 },
              ],
            },
          ],
        },
      ],
    }),
    [CSS]: ".T_0_5 { fill: #ff0000; }\n",
  };
}

// --- tests --------------------------------------------------------------------------------------

describe("detectPattern", () => {
  it("detectPattern Temperature_{}_{}", () => {
    expect(detectPattern(load(isobandFiles()))).toEqual({ qid: "Temperature_{}_{}", className: "Temperature_{}_{}" });
  });
  it("detectPattern none", () => {
    expect(detectPattern(load(inlineIsobandFiles()))).toBeUndefined();
  });
  it("decimal commas; open and missing-value bands ignored (R6)", () => {
    const f = inlineIsobandFiles();
    f[PRODUCT] = json({
      views: [
        {
          layers: [
            {
              layer_type: "isoband",
              isobands: [
                { qid: "r_low", hilimit: 0.5 },
                { qid: "r_0,5_1,5", lolimit: 0.5, hilimit: 1.5 },
                { qid: "r_1,5_2,5", lolimit: 1.5, hilimit: 2.5 },
                { qid: "r_high", lolimit: 2.5 },
                { qid: "r_missing" },
              ],
            },
          ],
        },
      ],
    });
    expect(detectPattern(load(f))).toEqual({ qid: "r_{}_{}" });
    expect(detectPattern(load(autoFiles()))).toEqual({ qid: "T_{}_{}", className: "T_{}_{}" });
  });
  it("isolines: one placeholder", () => {
    const f = isolineFiles();
    f[PRODUCT] = f[PRODUCT].replaceAll('"value": 0,', '"value": 0, "qid": "L_0",')
      .replaceAll('"value": 5,', '"value": 5, "qid": "L_5",')
      .replaceAll('"value": 10,', '"value": 10, "qid": "L_10",');
    expect(detectPattern(load(f))).toEqual({ qid: "L_{}" });
  });
});

describe("split / merge / insert / shift", () => {
  it("split names follow pattern", () => {
    const files = isobandFiles();
    const edits = splitBand(load(files), 1, 5);
    expect(edits.map((e) => e.file).sort()).toEqual([ABS(BANDS), ABS(CSS)].sort());
    const { scale, files: after } = run(files, edits);
    expect(limits(scale)).toEqual([
      [-10, 0],
      [0, 5],
      [5, 10],
      [10, 20],
    ]);
    expect(scale.bands.map((b) => b.qid)).toEqual(["Temperature_-10_0", "Temperature_0_5", "Temperature_5_10", "Temperature_10_20"]);
    expect(scale.bands.map((b) => b.className)).toEqual(scale.bands.map((b) => b.qid));
    // the new classes copy the source band's rule
    expect(hex(scale)).toEqual(["#0000ff", "#00ff00", "#00ff00", "#ff0000"]);
    expect(after[CSS]).toContain(".Temperature_5_10 { fill: #00ff00; stroke-width: 0.5; }");
    // the old rule is kept (never deleted outside a rename)
    expect(after[CSS]).toContain(".Temperature_0_10 {");
    expect(after[PRODUCT]).toBe(files[PRODUCT]);
  });

  it("split without pattern", () => {
    const files = inlineIsobandFiles();
    const { scale, files: after } = run(files, splitBand(load(files), 0, 0.5));
    expect(limits(scale)).toEqual([
      [0, 0.5],
      [0.5, 1],
      [1, 2],
      [2, null],
    ]);
    expect(scale.bands.map((b) => b.qid)).toEqual(["low", "low_b", "mid", "high"]);
    expect(hex(scale)).toEqual(["#ff0000", "#ff0000", "#00ff00", "#0000ff"]);
    // copied attributes keep their JSON types
    expect(JSON.parse(after[PRODUCT]).views[0].layers[0].isobands[1].attributes).toEqual({ fill: "rgb(255,0,0)", "stroke-width": 0.5 });
    // an open band splits too
    const r2 = run(after, splitBand(scale, 3, 3));
    expect(limits(r2.scale).slice(3)).toEqual([
      [2, 3],
      [3, null],
    ]);
    expect(() => splitBand(scale, 0, 0.5)).toThrow(ScaleOpError);
    expect(() => splitBand(scale, 0, 7)).toThrow(/inside/);
  });

  it("split with autoqid/autoclass writes no names; the new auto class gets a rule", () => {
    const files = autoFiles();
    const { scale, files: after } = run(files, splitBand(load(files), 0, 2));
    expect(scale.bands.map((b) => [b.qid, b.className, b.autoQid, b.autoClass])).toEqual([
      ["T_0_2", "T_0_2", true, true],
      ["T_2_5", "T_2_5", true, true],
      ["T_5_10", "T_5_10", true, true],
    ]);
    expect(JSON.parse(after[PRODUCT]).views[0].layers[0].isobands[1]).toEqual({ lolimit: 2, hilimit: 5 });
    expect(after[CSS]).toContain(".T_0_2 { fill: #ff0000; }");
    expect(after[CSS]).toContain(".T_2_5 { fill: #ff0000; }");
    expect(hex(scale)).toEqual(["#ff0000", "#ff0000", undefined]);
  });

  it("merge", () => {
    const files = isobandFiles();
    const { scale } = run(files, mergeBands(load(files), 0));
    expect(limits(scale)).toEqual([
      [-10, 10],
      [10, 20],
    ]);
    expect(scale.bands.map((b) => b.qid)).toEqual(["Temperature_-10_10", "Temperature_10_20"]);
    expect(hex(scale)).toEqual(["#0000ff", "#ff0000"]);

    const f2 = inlineIsobandFiles();
    const r2 = run(f2, mergeBands(load(f2), 1));
    expect(limits(r2.scale)).toEqual([
      [0, 1],
      [1, null],
    ]);
    expect(r2.scale.bands.map((b) => b.qid)).toEqual(["low", "mid"]);
    expect(hex(r2.scale)).toEqual(["#ff0000", "#00ff00"]);
    expect(() => mergeBands(r2.scale, 1)).toThrow(ScaleOpError);
  });

  it("insert", () => {
    const files = inlineIsobandFiles();
    const s0 = load(files);
    const { scale, files: after } = run(files, insertBand(s0, 3, { lo: -1, hi: 0, colour: "#123456" }));
    expect(limits(scale)).toEqual([
      [0, 1],
      [1, 2],
      [2, null],
      [-1, 0],
    ]);
    expect(hex(scale)[3]).toBe("#123456");
    expect(JSON.parse(after[PRODUCT]).views[0].layers[0].isobands[3]).toEqual({ lolimit: -1, hilimit: 0, attributes: { fill: "#123456" } });

    // into a CSS-coloured scale with a pattern: named by the pattern, rule created
    const f2 = isobandFiles();
    const r2 = run(f2, insertBand(load(f2), 0, { lo: -20, hi: -10, colour: "#abcdef" }));
    expect(r2.scale.bands[0]).toMatchObject({ qid: "Temperature_-20_-10", className: "Temperature_-20_-10", colourSource: "css" });
    expect(hex(r2.scale)[0]).toBe("#abcdef");
    expect(r2.files[CSS]).toContain(".Temperature_-20_-10 { fill: #abcdef; stroke-width: 0.5; }");

    // isoline value
    const f3 = isolineFiles();
    const r3 = run(f3, insertBand(load(f3), 1, { value: 2.5, colour: "#000000" }));
    expect(r3.scale.bands.map((b) => b.value)).toEqual([0, 2.5, 5, 10]);
    expect(hex(r3.scale, "stroke")[1]).toBe("#000000");
  });

  it("shift", () => {
    const files = isobandFiles();
    const { scale } = run(files, shiftLimits(load(files), 0.1));
    expect(limits(scale)).toEqual([
      [-9.9, 0.1],
      [0.1, 10.1],
      [10.1, 20.1],
    ]);
    // a partial shift moves the touching limits of the neighbours too
    const r2 = run(files, shiftLimits(load(files), 2, 1, 2));
    expect(limits(r2.scale)).toEqual([
      [-10, 2],
      [2, 12],
      [12, 20],
    ]);
    expect(() => shiftLimits(load(files), 15, 1, 2)).toThrow(/inverted|above/);
    const f3 = isolineFiles();
    expect(run(f3, shiftLimits(load(f3), -1)).scale.bands.map((b) => b.value)).toEqual([-1, 4, 9]);
  });

  it("structural ops refuse bands from different arrays", () => {
    const f = isobandFiles();
    f[BANDS] = json([
      { qid: "Temperature_-10_0", lolimit: -10, hilimit: 0, attributes: { class: "Temperature_-10_0" } },
      "json:isobands/u.json",
    ]);
    f[`${C}/layers/isobands/u.json`] = json({ qid: "Temperature_0_10", lolimit: 0, hilimit: 10, attributes: { class: "Temperature_0_10" } });
    const s = load(f);
    expect(s.bands).toHaveLength(2);
    expect(() => mergeBands(s, 0)).toThrow(/different/);
    expect(() => splitBand(s, 0, -5)).toThrow(/different/);
    expect(() => insertBand(s, 0, { lo: -20, hi: -10 })).toThrow(/different/);
  });
});

describe("regenerateNames", () => {
  it("regenerate renames css rules", () => {
    const files = isobandFiles();
    const { scale, files: after } = run(files, regenerateNames(load(files), { qid: "T2m_{}_{}", className: "T2m_{}_{}" }, new Set()));
    expect(scale.bands.map((b) => [b.qid, b.className])).toEqual([
      ["T2m_-10_0", "T2m_-10_0"],
      ["T2m_0_10", "T2m_0_10"],
      ["T2m_10_20", "T2m_10_20"],
    ]);
    expect(hex(scale)).toEqual(["#0000ff", "#00ff00", "#ff0000"]);
    expect(after[CSS]).not.toContain("Temperature_");
    expect(after[CSS]).toContain(".T2m_0_10 { fill: #00ff00; stroke-width: 0.5; }");
  });

  it("regenerate onto an existing rule uses setDecl", () => {
    const files = isobandFiles();
    files[CSS] += ".T2m_0_10 { fill: #999999; }\n";
    const { scale, files: after } = run(files, regenerateNames(load(files), { className: "T2m_{}_{}" }, new Set()));
    expect(hex(scale)).toEqual(["#0000ff", "#00ff00", "#ff0000"]);
    expect(after[CSS]).toContain(".T2m_0_10 { fill: #00ff00; stroke-width: 0.5; }");
    expect(scale.bands.map((b) => b.qid)).toEqual(["Temperature_-10_0", "Temperature_0_10", "Temperature_10_20"]);
  });

  it("regenerate refuses shared class", () => {
    const s = load(isobandFiles());
    expect(() => regenerateNames(s, { className: "T2m_{}_{}" }, new Set(["Temperature_0_10"]))).toThrow(/Temperature_0_10/);
    // a qid-only rename does not touch classes
    expect(() => regenerateNames(s, { qid: "T2m_{}_{}" }, new Set(["Temperature_0_10"]))).not.toThrow();
  });

  it("regenerate refuses duplicate names", () => {
    expect(() => regenerateNames(load(isobandFiles()), { qid: "T" }, new Set())).toThrow(/duplicate/);
  });

  it("all-auto bands: the layer's autoqid / autoclass pattern is edited", () => {
    const files = autoFiles();
    const edits = regenerateNames(load(files), { qid: "U_{}_{}", className: "U_{}_{}" }, new Set());
    const { scale, files: after } = run(files, edits);
    expect(scale.bands.map((b) => [b.qid, b.className, b.autoQid, b.autoClass])).toEqual([
      ["U_0_5", "U_0_5", true, true],
      ["U_5_10", "U_5_10", true, true],
    ]);
    const layer = JSON.parse(after[PRODUCT]).views[0].layers[0];
    expect([layer.autoqid, layer.autoclass]).toEqual(["U_{}_{}", "U_{}_{}"]);
    expect(after[CSS]).toContain(".U_0_5 { fill: #ff0000; }\n");
    expect(after[CSS]).not.toContain("T_0_5");
    expect(hex(scale)).toEqual(["#ff0000", undefined]);
  });
});

describe("colours", () => {
  it("palette css", () => {
    const files = isobandFiles();
    const edits = applyPalette(load(files), ["#000000", "#ffffff"]);
    expect(edits.map((e) => e.file)).toEqual([ABS(CSS)]);
    const { scale } = run(files, edits);
    const h = hex(scale);
    expect(h[0]).toBe("#000000");
    expect(h[2]).toBe("#ffffff");
    expect(h[1]).not.toBe("#00ff00");
    // a sub-range
    const r2 = run(files, applyPalette(load(files), ["#111111", "#222222"], { from: 1, to: 3 }));
    expect(hex(r2.scale)).toEqual(["#0000ff", "#111111", "#222222"]);
  });

  it("palette inline", () => {
    const files = inlineIsobandFiles();
    const { scale, files: after } = run(files, applyPalette(load(files), ["#ff0000", "#000080"]));
    expect(hex(scale)[0]).toBe("#ff0000");
    expect(hex(scale)[2]).toBe("#000080");
    const bands = JSON.parse(after[PRODUCT]).views[0].layers[0].isobands;
    // style of the old value kept: rgb() stays rgb(), hex stays hex, a name becomes hex
    expect(bands[0].attributes.fill).toBe("rgb(255,0,0)");
    expect(bands[1].attributes.fill).toMatch(/^#[0-9a-f]{6}$/);
    expect(bands[2].attributes.fill).toBe("#000080");

    // isolines: stroke, alpha decimals kept (R9)
    const f2 = isolineFiles();
    const r2 = run(f2, applyPalette(load(f2), ["rgba(0,0,0,0.5)", "#ffffff"]));
    const lines = JSON.parse(r2.files[PRODUCT]).views[0].layers[0].isolines;
    expect(lines[0].attributes.stroke).toBe("rgba(0,0,0,0.50)");
    expect(hex(r2.scale, "stroke")[2]).toBe("#ffffff");
  });

  it("palette on a layer-coloured band writes attributes.fill on the band", () => {
    const f = inlineIsobandFiles();
    f[PRODUCT] = json({ views: [{ layers: [{ layer_type: "isoband", attributes: { fill: "red" }, isobands: [{ lolimit: 0, hilimit: 1 }, { lolimit: 1, hilimit: 2 }] }] }] });
    const s = load(f);
    expect(s.bands[0].colourSource).toBe("layer");
    const { scale } = run(f, applyPalette(s, ["#000000", "#ffffff"]));
    expect(scale.bands.map((b) => b.colourSource)).toEqual(["inline", "inline"]);
    expect(hex(scale)).toEqual(["#000000", "#ffffff"]);
  });

  it("palette refuses a class shared by bands that get different colours", () => {
    const f = isobandFiles();
    f[BANDS] = f[BANDS].replaceAll('"class": "Temperature_10_20"', '"class": "Temperature_0_10"');
    expect(() => applyPalette(load(f), ["#000000", "#ffffff"])).toThrow(/shared/);
  });

  it("copyPalette", () => {
    const target = isobandFiles();
    const source = load(inlineIsobandFiles()); // 0…1 red, 1…2 green, 2… blue
    const { scale } = run(target, copyPalette(load(target), source));
    expect(hex(scale)).toEqual(["#ff0000", "#00ff00", "#0000ff"]);
  });

  it("setBandColour", () => {
    const files = isobandFiles();
    const r = run(files, setBandColour(load(files), 1, "#abcdef", "fill"));
    expect(hex(r.scale)).toEqual(["#0000ff", "#abcdef", "#ff0000"]);
    expect(r.files[CSS]).toContain(".Temperature_0_10 { fill: #abcdef; stroke-width: 0.5; }");
    const f2 = isolineFiles();
    const r2 = run(f2, setBandColour(load(f2), 0, "rgba(0,0,0,0.25)", "stroke"));
    expect(JSON.parse(r2.files[PRODUCT]).views[0].layers[0].isolines[0].attributes.stroke).toBe("rgba(0,0,0,0.25)");
    expect(() => setBandColour(load(files), 0, "notacolour", "fill")).toThrow(ScaleOpError);
  });
});

describe("generator", () => {
  it("generator edit", () => {
    const files: Files = {
      [PRODUCT]: json({ views: [{ layers: [{ layer_type: "isoline", isolines: { startvalue: 0, endvalue: 10, interval: 2 } }] }] }),
    };
    const s = load(files);
    expect(s.kind).toBe("isoline-generator");
    const { scale, files: after } = run(files, setGenerator(s, "interval", 5));
    expect(scale.generator).toEqual({ startvalue: 0, endvalue: 10, interval: 5 });
    expect(after[PRODUCT]).toContain('"interval": 5');
    expect(() => setGenerator(s, "interval", 0)).toThrow(/positive/);
    expect(() => setGenerator(s, "startvalue", 20)).toThrow(/endvalue/);
    expect(() => setGenerator(s, "colour", 1)).toThrow(ScaleOpError);
    expect(() => setGenerator(load(isolineFiles()), "interval", 1)).toThrow(ScaleOpError);
  });
});

describe("fix round 1", () => {
  it("shift on an autoclass scale moves the CSS rules", () => {
    const files = autoFiles();
    const { scale, files: after } = run(files, shiftLimits(load(files), 5));
    expect(scale.bands.map((b) => b.className)).toEqual(["T_5_10", "T_10_15"]);
    expect(hex(scale)).toEqual(["#ff0000", undefined]);
    expect(after[CSS]).toContain(".T_5_10 { fill: #ff0000; }");
    expect(after[CSS]).not.toContain("T_0_5");
    expect(() => shiftLimits(load(files), 2.5)).toThrow(/not a valid CSS class/);
    expect(() => shiftLimits(load(files), 5, 0, 2, new Set(["T_0_5"]))).toThrow(/another scale/);
  });

  it("all-auto regenerate moves the rules of every auto band, the missing-value band included", () => {
    const files = autoFiles();
    files[PRODUCT] = files[PRODUCT].replace('"isobands": [', '"isobands": [\n                {},');
    files[CSS] += ".T_nan_nan { fill: #cccccc; }\n";
    const s = load(files);
    expect(s.bands[0].className).toBe("T_nan_nan");
    const { scale, files: after } = run(files, regenerateNames(s, { qid: "U_{}_{}", className: "U_{}_{}" }, new Set()));
    expect(scale.bands.map((b) => b.className)).toEqual(["U_nan_nan", "U_0_5", "U_5_10"]);
    expect(hex(scale)).toEqual(["#cccccc", "#ff0000", undefined]);
    expect(after[CSS]).not.toContain("T_nan_nan");
    expect(() => regenerateNames(s, { className: "U_{}_{}" }, new Set(["T_nan_nan"]))).toThrow(/T_nan_nan/);
    expect(() => regenerateNames(s, { className: "U_{}_{}" }, new Set(["U_nan_nan"]))).toThrow(/U_nan_nan/);
  });

  /** isobandFiles plus an open top band named differently. */
  function openFiles(): Files {
    const f = isobandFiles();
    const bands = JSON.parse(f[BANDS]);
    bands.push({ qid: "Temperature_20", lolimit: 20, attributes: { class: "Temperature_20" } });
    f[BANDS] = json(bands);
    f[CSS] += ".Temperature_20 { fill: #ff00ff; }\n";
    return f;
  }

  it("R6: detectPattern ignores open bands; regenerate leaves them as written", () => {
    const files = openFiles();
    expect(detectPattern(load(files))).toEqual({ qid: "Temperature_{}_{}", className: "Temperature_{}_{}" });
    const { scale, files: after } = run(files, regenerateNames(load(files), { qid: "T2m_{}_{}", className: "T2m_{}_{}" }, new Set()));
    expect(scale.bands.map((b) => b.qid)).toEqual(["T2m_-10_0", "T2m_0_10", "T2m_10_20", "Temperature_20"]);
    expect(scale.bands[3].className).toBe("Temperature_20");
    expect(after[CSS]).toContain(".Temperature_20 { fill: #ff00ff; }");
    expect(hex(scale)).toEqual(["#0000ff", "#00ff00", "#ff0000", "#ff00ff"]);
  });

  it("R6: split / merge / insert keep old names on open-ended pieces", () => {
    const files = openFiles();
    const sp = run(files, splitBand(load(files), 3, 30));
    expect(sp.scale.bands.slice(3).map((b) => [b.lo ?? null, b.hi ?? null, b.qid, b.className])).toEqual([
      [20, 30, "Temperature_20_30", "Temperature_20_30"],
      [30, null, "Temperature_20", "Temperature_20"],
    ]);
    expect(hex(sp.scale).slice(3)).toEqual(["#ff00ff", "#ff00ff"]);

    const mg = run(files, mergeBands(load(files), 2));
    expect(mg.scale.bands.slice(2).map((b) => [b.lo ?? null, b.hi ?? null, b.qid, b.className])).toEqual([[10, null, "Temperature_10_20", "Temperature_10_20"]]);

    const ins = run(files, insertBand(load(files), 0, { hi: -10 }));
    expect(JSON.parse(ins.files[BANDS])[0]).toEqual({ hilimit: -10 });
  });

  it("insert refuses a colour when the CSS file has a syntax error", () => {
    const files = isobandFiles();
    files[CSS] += ".broken { fill: red;\n";
    expect(() => insertBand(load(files), 0, { lo: -20, hi: -10, colour: "#abcdef" })).toThrow(/syntax error/);
  });

  it("colours refuse attributes from an include", () => {
    const files = inlineIsobandFiles();
    files[PRODUCT] = json({ views: [{ layers: [{ layer_type: "isoband", isobands: [{ lolimit: 0, hilimit: 1, attributes: "json:attrs/a.json" }] }] }] });
    files[`${C}/layers/attrs/a.json`] = json({ fill: "#ff0000" });
    const s = load(files);
    expect(s.bands[0].colourSource).toBe("inline");
    expect(() => setBandColour(s, 0, "#000000", "fill")).toThrow(/include/);
  });

  it("a copied rule merges the declarations of duplicate rules (R17)", () => {
    const files = isobandFiles();
    files[CSS] += ".Temperature_0_10 { fill: #00aa00; }\n";
    const { scale, files: after } = run(files, splitBand(load(files), 1, 5));
    expect(after[CSS]).toContain(".Temperature_5_10 { fill: #00aa00; stroke-width: 0.5; }");
    expect(hex(scale)[2]).toBe("#00aa00");
  });
});

describe("stroke-width", () => {
  it("readScale reports the effective stroke-width and its source", () => {
    expect(load(isobandFiles()).bands.map((b) => [b.strokeWidth, b.strokeWidthSource])).toEqual([["0.5", "css"], ["0.5", "css"], ["0.5", "css"]]);
    expect(load(inlineIsobandFiles()).bands.map((b) => [b.strokeWidth, b.strokeWidthSource])).toEqual([["0.5", "inline"], [undefined, "none"], [undefined, "none"]]);
    const layer = { [PRODUCT]: json({ views: [{ layers: [{ layer_type: "isoline", attributes: { "stroke-width": 2 }, isolines: [{ value: 0 }, { value: 1, attributes: { "stroke-width": "3" } }] }] }] }) };
    const s = load(layer);
    expect(s.layerAttributes).toEqual({ "stroke-width": "2" });
    expect(s.bands.map((b) => [b.strokeWidth, b.strokeWidthSource])).toEqual([["2", "layer"], ["3", "inline"]]);
  });

  it("setBandStrokeWidth writes where the width lives", () => {
    const files = isobandFiles();
    expect(setBandStrokeWidth(load(files), 1, "2")).toEqual([{ file: ABS(CSS), css: [{ op: "setDecl", className: "Temperature_0_10", prop: "stroke-width", value: "2" }] }]);
    const r = run(files, setBandStrokeWidth(load(files), 1, "2"));
    expect(r.scale.bands.map((b) => b.strokeWidth)).toEqual(["0.5", "2", "0.5"]);
    const inline = inlineIsobandFiles();
    const a = run(inline, setBandStrokeWidth(load(inline), 0, "1.5"));
    expect(a.scale.bands[0].strokeWidth).toBe("1.5");
    const lines = isolineFiles();
    const b = run(lines, setBandStrokeWidth(load(lines), 1, "4"));
    expect(b.scale.bands.map((x) => [x.strokeWidth, x.strokeWidthSource])).toEqual([[undefined, "none"], ["4", "inline"], [undefined, "none"]]);
    // a band without attributes gets an attributes object
    const bare = { [PRODUCT]: json({ views: [{ layers: [{ layer_type: "isoline", isolines: [{ value: 0 }] }] }] }) };
    expect(setBandStrokeWidth(load(bare), 0, "1")).toEqual([{ file: ABS(PRODUCT), json: [{ op: "set", path: ["views", 0, "layers", 0, "isolines", 0, "attributes"], value: { "stroke-width": "1" } }] }]);
    expect(() => setBandStrokeWidth(load(files), 0, " ")).toThrow(ScaleOpError);
    expect(() => setBandStrokeWidth(load(files), 0, "1; fill: red")).toThrow(ScaleOpError);
  });
});

