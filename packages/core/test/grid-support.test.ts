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

  it("layers and settings that do not work with grid engine data", () => {
    expect(check({ layer_type: "hovmoeller", parameter: "Temperature" }, "grid")).toEqual([["error", "grid-unsupported", "layer_type"]]);
    expect(check({ layer_type: "hovmoeller", parameter: "Temperature" }, "querydata")).toEqual([]);
    expect(check({ layer_type: "isoband", heatmap: { resolution: 5 } }, "grid")).toEqual([["warning", "grid-unsupported", "heatmap"]]);
    expect(check({ layer_type: "number", positions: { layout: "data", directionoffset: 5 } }, "grid")).toEqual([
      ["warning", "grid-unsupported", "positions.layout"],
      ["warning", "grid-unsupported", "positions.directionoffset"],
    ]);
    expect(check({ layer_type: "number", positions: { layout: "grid", directionoffset: 0 } }, "grid")).toEqual([]);
    expect(check({ layer_type: "number", positions: { layout: "data", directionoffset: 5 } }, "querydata")).toEqual([]);
  });

  it("settings that only the grid engine uses", () => {
    expect(check({ layer_type: "isoband", pressure: 850, levelId: 2, level: 850 }, "querydata")).toEqual([
      ["warning", "querydata-unsupported", "pressure"],
      ["warning", "querydata-unsupported", "levelId"],
    ]);
    expect(check({ layer_type: "isoband", forecastNumber: 3 })).toEqual([["info", "querydata-unsupported", "forecastNumber"]]);
    expect(check({ layer_type: "isoband", pressure: 850, geometryId: 1, forecastType: 1, elevation_unit: "m" }, "grid")).toEqual([]);
    expect(check({ layer_type: "arrow", direction: "WindDirection.raw", speed: "WindSpeedMS" }, "querydata")).toEqual([["warning", "querydata-unsupported", "direction"]]);
    expect(check({ layer_type: "number", parameter: "Temperature.raw" }, "grid")).toEqual([]);
  });
});
