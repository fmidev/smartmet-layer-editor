import { describe, expect, it } from "vitest";
import type { JsonValue } from "../src/index.js";
import { classConventions, gridCellOf, metresPerPixel, parameterClass, printedStylePresets, pseudoGaussianVariance, rule98, ruleSuggestions } from "../src/index.js";

describe("rule 9.8", () => {
  it("the PseudoGaussian variance of shape2ps", () => {
    expect(pseudoGaussianVariance(2, 10)).toBeCloseTo(18.57, 2);
  });
  it("box smoother sizes", () => {
    // Europe temperature maps: 0.8 px cells give box R 6, P 2 (press-layers.md 9.8)
    expect(rule98(0.8)).toEqual({ radius: 6, passes: 2 });
    // the target below 0.5 cells²: no smoother
    expect(rule98(10)).toBeUndefined();
    expect(rule98(0)).toBeUndefined();
    const r = rule98(2)!;
    expect(r.passes).toBeGreaterThanOrEqual(2);
    expect(r.passes).toBeLessThanOrEqual(4);
  });
  it("metres per pixel of projected and geographic bounds", () => {
    expect(metresPerPixel({ crs: "EPSG:3067", x1: 0, x2: 1000, y1: 0, y2: 500, xsize: 100 })).toBe(10);
    expect(metresPerPixel({ crs: "EPSG:3067", bboxcrs: "EPSG:4326", x1: 20, x2: 30, y1: 60, y2: 60, xsize: 100 })).toBeCloseTo(5566, 0);
    expect(metresPerPixel({ crs: "EPSG:3067", x1: 0, x2: 1000 })).toBeUndefined();
    expect(metresPerPixel(undefined)).toBeUndefined();
  });
});

describe("producer grid cells", () => {
  it("from the knowledge base, lat-lon ones approximate", () => {
    expect(gridCellOf("pal_skandinavia")).toEqual({ cellM: 7494, approximate: false });
    expect(gridCellOf("ecmwf_maailma_wave")).toEqual({ cellM: 27800, approximate: true });
    expect(gridCellOf("nope")).toBeUndefined();
  });
});

describe("parameter classes", () => {
  it("knows the classes of the knowledge base", () => {
    expect(parameterClass("Temperature")).toBe("temperature");
    expect(parameterClass("Pressure")).toBe("pressure");
    expect(parameterClass("Precipitation24h")).toBe("precipitation_sum");
    expect(parameterClass("Precipitation72h")).toBe("precipitation_sum");
    expect(parameterClass("WindSpeedMS")).toBeUndefined();
    expect(classConventions("temperature")).toMatchObject({ intervals: [2, 5], bandWidth: 5, edgeAt: 0 });
    expect(classConventions("pressure").intervals).toEqual([5, 4]);
  });
});

const wms = (layer: Record<string, JsonValue>, producer = "ecmwf_eurooppa_pinta_xh", projection?: Record<string, JsonValue>): JsonValue =>
  ({ producer, ...(projection ? { projection } : {}), views: [{ layers: [{ qid: "l", ...layer }] }] });

describe("C suggestions", () => {
  it("printed-style smoothing for a temperature isoband on a model grid, sized by rule 9.8", () => {
    const s = ruleSuggestions(wms({ layer_type: "isoband", parameter: "Temperature" }, "ecmwf_eurooppa_pinta_xh",
      { crs: "EPSG:3035", x1: 0, x2: 12760 * 100 / 0.8, y1: 0, y2: 1, xsize: 100 }));
    expect(s).toHaveLength(1);
    expect(s[0]).toMatchObject({ kind: "smoothing", group: "l", basis: "printed style", path: ["views", 0, "layers", 0] });
    expect(s[0]!.edits).toEqual([
      { op: "set", path: ["views", 0, "layers", 0, "smoother"], value: { method: "box", radius: 6, passes: 2 } },
      { op: "set", path: ["views", 0, "layers", 0, "filter"], value: { bezier: { accuracy: 2, maxdepth: 8 } } }]);
  });
  it("without the map scale only the Bezier filter, and the reason", () => {
    const s = ruleSuggestions(wms({ layer_type: "isoband", parameter: "Temperature" }));
    expect(s[0]!.edits).toEqual([{ op: "set", path: ["views", 0, "layers", 0, "filter"], value: { bezier: { accuracy: 2, maxdepth: 8 } } }]);
    expect(s[0]!.detail).toMatch(/Smoothing panel/);
  });
  it("the pal grid: Bezier only; set smoothing is left alone; unknown parameters get nothing", () => {
    expect(ruleSuggestions(wms({ layer_type: "isoband", parameter: "Temperature" }, "pal_skandinavia"))[0]!.edits)
      .toEqual([{ op: "set", path: ["views", 0, "layers", 0, "filter"], value: { bezier: { accuracy: 2, maxdepth: 8 } } }]);
    expect(ruleSuggestions(wms({ layer_type: "isoband", parameter: "Temperature", filter: { bezier: {} } }))).toEqual([]);
    expect(ruleSuggestions(wms({ layer_type: "isoband", parameter: "WindSpeedMS" }))).toEqual([]);
  });
  it("precipitation: the grid smoother goes", () => {
    const s = ruleSuggestions(wms({ layer_type: "isoband", parameter: "Precipitation24h", smoother: { method: "box", radius: 2 } }));
    expect(s[0]).toMatchObject({ kind: "smoothing", basis: "printed style" });
    expect(s[0]!.edits).toEqual([{ op: "remove", path: ["views", 0, "layers", 0, "smoother"] },
      { op: "set", path: ["views", 0, "layers", 0, "filter"], value: { bezier: { accuracy: 2, maxdepth: 8 } } }]);
    expect(ruleSuggestions(wms({ layer_type: "isoband", parameter: "Precipitation24h" }))).toEqual([]);
  });
  it("isoline intervals: a generator and an even list", () => {
    const g = ruleSuggestions(wms({ layer_type: "isoline", parameter: "Pressure", filter: {}, isolines: { startvalue: 950, endvalue: 1050, interval: 3 } }));
    expect(g).toHaveLength(1);
    expect(g[0]).toMatchObject({ kind: "isoline-interval", basis: "convention", title: "Isolines every 5 hPa" });
    expect(g[0]!.edits).toEqual([{ op: "set", path: ["views", 0, "layers", 0, "isolines", "interval"], value: 5 }]);
    expect(ruleSuggestions(wms({ layer_type: "isoline", parameter: "Pressure", filter: {}, isolines: { interval: 4 } }))).toEqual([]);
    const list = ruleSuggestions(wms({ layer_type: "isoline", parameter: "Temperature", filter: {},
      isolines: [{ value: -3, attributes: { class: "t" } }, { value: 0, attributes: { class: "t" } }, { value: 3, attributes: { class: "t" } }, { value: 6, attributes: { class: "t" } }] }));
    expect(list[0]!.edits).toEqual([{ op: "set", path: ["views", 0, "layers", 0, "isolines"], value: [-2, 0, 2, 4, 6].map((v) => ({ value: v, attributes: { class: "t" } })) }]);
    // entries that differ beyond their value are not rebuilt
    expect(ruleSuggestions(wms({ layer_type: "isoline", parameter: "Temperature", filter: {},
      isolines: [{ value: 0, qid: "a" }, { value: 3, qid: "b" }] }))).toEqual([]);
  });
  it("weathermap contours: shape2ps with a grid cell, Bezier without, precipitation Bezier only", () => {
    const block = (contours: JsonValue[], area = "europe"): JsonValue => ({ views: [{ layers: [{ qid: "map", layer_type: "weathermap", area, contours }] }] });
    const ctx = { areas: [{ name: "europe", cellM: 12760 }, { name: "world", geographic: true, cellM: 10000 }] };
    const s = ruleSuggestions(block([{ parameter: "Temperature", producer: "ecmwf_eurooppa_pinta_xh", isobands: "json:isobands/t.json" }]), ctx);
    expect(s[0]).toMatchObject({ group: "map.contour1", edits: [{ op: "set", path: ["views", 0, "layers", 0, "contours", 0, "smoothing"], value: "shape2ps" }] });
    expect(ruleSuggestions(block([{ parameter: "Temperature" }], "world"), ctx)[0]!.edits![0]).toMatchObject({ value: { filter: { bezier: { accuracy: 2, maxdepth: 8 } } } });
    expect(ruleSuggestions(block([{ parameter: "Temperature", producer: "pal_skandinavia" }]), ctx)[0]!.edits![0]).toMatchObject({ value: { filter: {} } });
    // the area's grid is the pal grid: Bezier only, as shape2ps did
    expect(ruleSuggestions(block([{ parameter: "Temperature" }], "finland"), { areas: [{ name: "finland", cellM: 7490, gridProducer: "pal_skandinavia" }] })[0]!.edits![0])
      .toMatchObject({ value: { filter: { bezier: { accuracy: 2, maxdepth: 8 } } } });
    expect(ruleSuggestions(block([{ parameter: "Temperature", smoothing: "shape2ps" }]), ctx)).toEqual([]);
    expect(ruleSuggestions(block([{ parameter: "Precipitation72h", smoothing: "shape2ps" }]), ctx)[0]).toMatchObject({ title: "Bezier only for Precipitation72h" });
    expect(ruleSuggestions(block([{ parameter: "Pressure", smoothing: "shape2ps", isolines: [{ value: 1000 }, { value: 1003 }, { value: 1006 }] }]), ctx)[0])
      .toMatchObject({ kind: "isoline-interval", edits: [{ value: [{ value: 1000 }, { value: 1005 }] }] });
  });
  it("identities are stable and distinct", () => {
    const a = ruleSuggestions(wms({ layer_type: "isoline", parameter: "Pressure", isolines: { interval: 3 } }));
    expect(a).toHaveLength(2);
    expect(new Set(a.map((x) => x.id)).size).toBe(2);
    expect(ruleSuggestions(wms({ layer_type: "isoline", parameter: "Pressure", isolines: { interval: 3 } })).map((x) => x.id)).toEqual(a.map((x) => x.id));
  });
});

describe("printed-style presets of the Smoothing panel", () => {
  it("rule 9.8 box and Bezier for a model grid, with what is missing", () => {
    const p = printedStylePresets("Temperature", "ecmwf_eurooppa_pinta_xh", { metresPerPixel: 12760 / 0.8 });
    expect(p.presets.map((x) => [x.setting, x.value])).toEqual([["smoother", { method: "box", radius: 6, passes: 2 }], ["filter", { bezier: { accuracy: 2, maxdepth: 8 } }]]);
    expect(p.presets[0]!.basis).toBe("printed style");
    expect(printedStylePresets("Temperature", "ecmwf_eurooppa_pinta_xh").missing).toBe("The metres per pixel of the map");
    expect(printedStylePresets("Temperature", "some_model", { metresPerPixel: 1000 }).missing).toBe("The grid cell size of the producer");
    expect(printedStylePresets("Temperature", "some_model", { metresPerPixel: 1000, cellM: 20000 }).missing).toMatch(/below half a cell/);
  });
  it("pal grid and precipitation: no grid smoother", () => {
    expect(printedStylePresets("Temperature", "pal_skandinavia").presets.map((x) => x.setting)).toEqual(["filter"]);
    expect(printedStylePresets("Precipitation24h", "x").presets.map((x) => [x.setting, x.value])).toEqual([["smoother", null], ["filter", { bezier: { accuracy: 2, maxdepth: 8 } }]]);
    expect(printedStylePresets("WindSpeedMS", "x")).toEqual({ presets: [] });
  });
});
