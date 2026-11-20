import { describe, expect, it } from "vitest";
import { fromJson } from "../src/resolve/rnode.js";
import { checkGridSupport } from "../src/validate/grid-support.js";
import type { JsonValue } from "../src/types.js";

const check = (v: object, source?: string) =>
  checkGridSupport(fromJson(v as JsonValue, { file: "/p.json", path: [] }), source).map((i) => [i.severity, i.code, (i.path ?? []).join(".")]);

describe("checkGridSupport", () => {
  it("settings applied with current grid libraries are not flagged", () => {
    expect(check({ layer_type: "isoband", extrapolation: 1, strict: true, validate: true, desliver: true }, "grid")).toEqual([]);
    expect(check({ layer_type: "symbol", parameter: "TFP", tfp: {} }, "grid")).toEqual([]);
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
