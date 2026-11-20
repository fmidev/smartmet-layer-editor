import { describe, expect, it } from "vitest";
import { fromJson, type RObject } from "../src/resolve/rnode.js";
import { checkSmoothing, readSmoothing, SMOOTHING_PRESETS, smoothingEdits, smoothingTarget } from "../src/smoothing/smoothing.js";
import { checkLayerSettings } from "../src/schema/schema.js";
import type { JsonValue } from "../src/types.js";

const layer = (v: object, file = "/p.json", path: (string | number)[] = []): RObject => fromJson(v as JsonValue, { file, path }) as RObject;
const rules = (v: object, source?: string) =>
  checkSmoothing(layer(v), source !== undefined ? { source } : {}).map((i) => [i.severity, i.code, (i.path ?? []).join(".")]);

describe("checkSmoothing: grid smoother", () => {
  it("an active method overrides size and degree; an inactive one leaves them in use", () => {
    expect(rules({ layer_type: "isoband", smoother: { method: "box", radius: 2, size: 2, degree: 2 } })).toEqual([["warning", "smoothing-no-effect", "smoother.size"]]);
    expect(rules({ layer_type: "isoband", smoother: { method: "box", size: 2, degree: 2 } })).toEqual([["warning", "smoothing-no-effect", "smoother.method"]]);
    expect(rules({ layer_type: "isoband", smoother: { method: "median", radius: 1, passes: 0 } })).toEqual([["warning", "smoothing-no-effect", "smoother.passes"]]);
    expect(rules({ layer_type: "isoband", smoother: { method: "box", radius: 2 } })).toEqual([]);
    expect(rules({ layer_type: "isoband", smoother: { size: 2, degree: 2 } })).toEqual([]);
  });

  it("savitzky-golay as a method needs radius and degree, and uses neither passes nor size", () => {
    expect(rules({ layer_type: "isoline", smoother: { method: "savgol", radius: 2 } })).toEqual([["warning", "smoothing-no-effect", "smoother.method"]]);
    expect(rules({ layer_type: "isoline", smoother: { method: "savitzky-golay", radius: 2, degree: 2 } })).toEqual([["info", "smoothing-no-effect", "smoother.method"]]);
    expect(rules({ layer_type: "isoline", smoother: { method: "savitzky-golay", radius: 8, degree: 2, size: 2, passes: 3 } })).toEqual([
      ["info", "smoothing-no-effect", "smoother.method"],
      ["warning", "smoothing-no-effect", "smoother.size"],
      ["warning", "smoothing-no-effect", "smoother.passes"],
      ["warning", "smoothing-no-effect", "smoother.radius"],
    ]);
    expect(rules({ layer_type: "isoline", smoother: { method: "savitzky-golay", radius: 2, degree: 2 } }, "grid")).toEqual([
      ["info", "smoothing-no-effect", "smoother.method"],
      ["warning", "smoothing-grid", "smoother.method"],
    ]);
  });

  it("members of the other path are flagged, sizes out of the clamp range too", () => {
    expect(rules({ layer_type: "isoband", smoother: { method: "box", radius: 1, morphology: "open" } })).toEqual([["warning", "smoothing-no-effect", "smoother.morphology"]]);
    expect(rules({ layer_type: "isoband", smoother: { size: 8, degree: 2, passes: 3 } })).toEqual([
      ["warning", "smoothing-no-effect", "smoother.passes"],
      ["warning", "smoothing-no-effect", "smoother.size"],
    ]);
  });

  it("grid engine data: Savitzky-Golay is not applied, trax methods only to some parameters", () => {
    expect(rules({ layer_type: "isoband", smoother: { size: 2, degree: 2 } }, "grid")).toEqual([["warning", "smoothing-grid", "smoother.size"]]);
    expect(rules({ layer_type: "isoband", smoother: { method: "box", radius: 2 } }, "grid")).toEqual([["info", "smoothing-grid", "smoother.method"]]);
    expect(rules({ layer_type: "isoband", smoother: { size: 2, degree: 2 } }, "querydata")).toEqual([]);
  });
});

describe("checkSmoothing: sampling, subdivision and the contour filter", () => {
  it("sampling needs a resolution and a possible range", () => {
    expect(rules({ layer_type: "isoband", sampling: { minresolution: 2 } })).toEqual([["warning", "smoothing-no-effect", "sampling"]]);
    expect(rules({ layer_type: "isoband", sampling: { resolution: 1, relativeresolution: 2 } })).toEqual([["warning", "smoothing-no-effect", "sampling.relativeresolution"]]);
    expect(rules({ layer_type: "isoband", sampling: { resolution: 1, minresolution: 5, maxresolution: 5 } })).toEqual([["warning", "smoothing-no-effect", "sampling.minresolution"]]);
  });

  it("grid engine data: no sampling, subdivision only for function and metric level parameters", () => {
    expect(rules({ layer_type: "isoband", sampling: { resolution: 1 } }, "grid")).toEqual([["warning", "smoothing-grid", "sampling"]]);
    expect(rules({ layer_type: "isoband", subdivide: 4, subdivide_min_cell_pixels: 3 }, "grid")).toEqual([
      ["info", "smoothing-grid", "subdivide"],
      ["info", "smoothing-grid", "subdivide_min_cell_pixels"],
    ]);
    expect(rules({ layer_type: "isoband", subdivide: 4, sampling: { resolution: 1 } }, "querydata")).toEqual([]);
  });

  it("subdivide 1 does nothing", () => {
    expect(rules({ layer_type: "isoband", subdivide: 1 })).toEqual([["info", "smoothing-no-effect", "subdivide"]]);
    expect(rules({ layer_type: "isoband", subdivide: 4 })).toEqual([]);
  });

  it("a filter needs both a type and a radius, and iterations", () => {
    expect(rules({ layer_type: "isoband", filter: { radius: 10 } })).toEqual([["warning", "smoothing-no-effect", "filter.radius"]]);
    expect(rules({ layer_type: "isoband", filter: { type: "gaussian" } })).toEqual([["warning", "smoothing-no-effect", "filter.type"]]);
    expect(rules({ layer_type: "isoband", filter: { type: "gaussian", radius: 10, iterations: 0 } })).toEqual([["warning", "smoothing-no-effect", "filter.iterations"]]);
    expect(rules({ layer_type: "isoband", filter: { bezier: 5 } })).toEqual([]);
  });

  it("taubin parameters: used only by taubin, and rejected when they cannot work", () => {
    expect(rules({ layer_type: "isoband", filter: { type: "gaussian", radius: 10, lambda: 0.5 } })).toEqual([["warning", "smoothing-no-effect", "filter.lambda"]]);
    expect(rules({ layer_type: "isoband", filter: { type: "taubin", radius: 10, lambda: 1.2 } })).toEqual([["error", "schema-value", "filter.lambda"]]);
    expect(rules({ layer_type: "isoband", filter: { type: "taubin", radius: 10, lambda: 0.6, mu: -0.5 } })).toEqual([["error", "schema-value", "filter.mu"]]);
    expect(rules({ layer_type: "isoband", filter: { type: "taubin", radius: 10 } })).toEqual([]);
  });

  it("only smoothing layers are checked", () => {
    expect(rules({ layer_type: "symbol", subdivide: 1 })).toEqual([]);
  });
});

describe("presets", () => {
  it("every preset passes the schema and the smoothing rules", () => {
    for (const p of SMOOTHING_PRESETS) {
      const l = { layer_type: "isoband", [p.setting]: p.value };
      expect(checkLayerSettings(layer(l)), p.name).toEqual([]);
      expect(checkSmoothing(layer(l)), p.name).toEqual([]);
    }
  });
});

describe("reading and editing", () => {
  const product = (v: object) => layer(v, "/c/layer.json", ["views", 0, "layers", 1]);

  it("reads the settings with their origins", () => {
    const s = readSmoothing(product({ layer_type: "isoline", subdivide: 4, filter: { type: "gaussian", radius: 10 } }))!;
    expect(s.layerType).toBe("isoline");
    expect(Object.keys(s.settings)).toEqual(["subdivide", "filter"]);
    expect(s.settings.filter!.origin.path).toEqual(["views", 0, "layers", 1, "filter"]);
    expect(readSmoothing(product({ layer_type: "symbol" }))).toBeUndefined();
  });

  it("edits a written setting member by member, and adds a missing one to the layer", () => {
    const s = readSmoothing(product({ layer_type: "isoband", filter: { type: "gaussian", radius: 10, iterations: 2 } }))!;
    const t = smoothingTarget(s, "filter");
    expect(t).toMatchObject({ ok: true, file: "/c/layer.json", exists: true });
    if (!t.ok) throw new Error("target");
    expect(smoothingEdits(t, { type: "taubin", radius: 10 })).toEqual([
      { op: "remove", path: ["views", 0, "layers", 1, "filter", "iterations"] },
      { op: "set", path: ["views", 0, "layers", 1, "filter", "type"], value: "taubin" },
    ]);
    expect(smoothingEdits(t, undefined)).toEqual([{ op: "remove", path: ["views", 0, "layers", 1, "filter"] }]);
    expect(smoothingEdits(t, { type: "gaussian", radius: 10, iterations: 2 })).toEqual([]);
    const m = smoothingTarget(s, "smoother");
    if (!m.ok) throw new Error("target");
    expect(m.exists).toBe(false);
    expect(smoothingEdits(m, { method: "box", radius: 2 })).toEqual([{ op: "set", path: ["views", 0, "layers", 1, "smoother"], value: { method: "box", radius: 2 } }]);
    expect(smoothingEdits(m, undefined)).toEqual([]);
  });

  it("refuses values set by a variant", () => {
    const l = fromJson({ layer_type: "isoband", subdivide: 2 } as JsonValue, { file: "/p.json", path: ["views", 0, "layers", 0] }) as RObject;
    const n = l.entries.get("subdivide")!;
    n.origin = { ...n.origin, via: "substitution" };
    const t = smoothingTarget(readSmoothing(l)!, "subdivide");
    expect(t.ok).toBe(false);
  });
});
