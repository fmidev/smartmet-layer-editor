import { describe, expect, it } from "vitest";
import { fromJson } from "../src/resolve/rnode.js";
import { checkGridSupport } from "../src/validate/grid-support.js";
import type { JsonValue } from "../src/types.js";

const check = (v: object, source?: string) =>
  checkGridSupport(fromJson(v as JsonValue, { file: "/p.json", path: [] }), source).map((i) => [i.severity, i.code, (i.path ?? []).join(".")]);

describe("checkGridSupport", () => {
  it("flags settings the plugin ignores with grid engine data", () => {
    expect(check({ layer_type: "isoband", extrapolation: 1, strict: true, validate: true, desliver: true }, "grid")).toEqual([
      ["warning", "grid-unsupported", "extrapolation"],
      ["warning", "grid-unsupported", "strict"],
      ["warning", "grid-unsupported", "validate"],
      ["warning", "grid-unsupported", "desliver"],
    ]);
  });

  it("defaults lose nothing; other sources and layer types are not checked", () => {
    expect(check({ layer_type: "isoline", extrapolation: 0, strict: false }, "grid")).toEqual([]);
    expect(check({ layer_type: "isoband", extrapolation: 1 }, "querydata")).toEqual([]);
    expect(check({ layer_type: "isoband", extrapolation: 1 })).toEqual([]);
    expect(check({ layer_type: "symbol", extrapolation: 1 }, "grid")).toEqual([]);
  });

  it("the TFP metaparameter fails with grid engine data", () => {
    expect(check({ layer_type: "isoline", parameter: "TFP", tfp: { field: "Temperature" } }, "grid")).toEqual([["error", "grid-unsupported", "parameter"]]);
    expect(check({ layer_type: "isoline", parameter: "TFP", tfp: { field: "Temperature" } }, "querydata")).toEqual([]);
  });

  it("raster interpolation other than linear is used with grid engine data only", () => {
    expect(check({ layer_type: "raster", interpolation: "nearest" })).toEqual([["info", "querydata-unsupported", "interpolation"]]);
    expect(check({ layer_type: "raster", interpolation: "transfer" }, "querydata")).toEqual([["info", "querydata-unsupported", "interpolation"]]);
    expect(check({ layer_type: "raster", interpolation: "nearest" }, "grid")).toEqual([]);
    expect(check({ layer_type: "raster", interpolation: "linear" })).toEqual([]);
  });
});
