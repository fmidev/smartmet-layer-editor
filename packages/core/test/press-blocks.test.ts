import { describe, expect, it } from "vitest";
import { addBlockEdits, newContourmap, newPressProduct, newSuperblock, newWeathermap, parseParameter, superblockProblems, type SuperblockParameter } from "../src/index.js";

describe("new blocks", () => {
  it("a weather map: symbols and temperatures at ten towns, in the area with the symbol set", () => {
    const w = newWeathermap("wm", 20, 60, { area: "finland", symbols: "fmi_classic" });
    expect(w).toMatchObject({ qid: "wm", layer_type: "weathermap", x: 20, y: 60, width: 180, height: 295, area: "finland", symbols: "fmi_classic", show: ["symbol", "temperature"] });
    expect(w.towns).toHaveLength(10);
    expect(newWeathermap("w", 0, 0)).not.toHaveProperty("area");
  });
  it("a contour map of the temperature, a superblock with its defaults", () => {
    expect(newContourmap("c", 1, 2, { area: "finland", isobands: "json:isobands/temperature.json" }))
      .toEqual({ qid: "c", layer_type: "contourmap", x: 1, y: 2, width: 180, height: 295, area: "finland", parameter: "Temperature", isobands: "json:isobands/temperature.json" });
    expect(newSuperblock("day2", 0, 300, "mappanel")).toEqual({ qid: "day2", layer_type: "superblock", definition: "mappanel", x: 0, y: 300, settings: {} });
  });
  it("is added like a layer, with a fresh qid", () => {
    const p = newPressProduct({ title: "x", language: "fi", width: 148, height: 210, unit: "mm" });
    const r = addBlockEdits(p, "superblock", {}, (q) => newSuperblock(q, 0, 0, "mappanel"), "mappanel");
    expect(r).toMatchObject({ ok: true, qid: "mappanel", edits: [{ op: "insert", path: ["views", 0, "layers"], index: 1 }] });
  });
});

describe("superblock parameters", () => {
  const params: Record<string, SuperblockParameter> = {
    day: { type: "int", default: 1, min: 0, max: 9 }, area: { type: "string", choices: ["finland", "south"] },
    big: { type: "bool" }, scale: { type: "number" }, style: { type: "object" },
  };
  it("checks the settings of an instance", () => {
    expect(superblockProblems(params, { day: 2, area: "south", big: true, scale: 0.5, style: { a: 1 } })).toEqual([]);
    expect(superblockProblems(params, { day: 1.5, area: "north", big: "yes", other: 1, style: [1] })).toEqual([
      { name: "day", problem: "must be a whole number" }, { name: "area", problem: 'must be one of "finland", "south"' },
      { name: "big", problem: "must be true or false" }, { name: "other", problem: "is not a parameter of the definition" },
      { name: "style", problem: "must be a JSON object" }]);
    expect(superblockProblems(params, { day: 10 })).toEqual([{ name: "day", problem: "must be at most 9" }]);
    expect(superblockProblems(params, undefined)).toEqual([]);
  });
  it("turns form input into typed values; empty is the default", () => {
    expect(parseParameter(params.day!, "3")).toEqual({ value: 3 });
    expect(parseParameter(params.day!, "")).toEqual({ value: undefined });
    expect(parseParameter(params.day!, "x")).toEqual({ problem: "must be a whole number" });
    expect(parseParameter(params.big!, "true")).toEqual({ value: true });
    expect(parseParameter(params.style!, '{"a": 1}')).toEqual({ value: { a: 1 } });
    expect(parseParameter(params.area!, "finland")).toEqual({ value: "finland" });
    expect(parseParameter(params.area!, "x")).toMatchObject({ problem: expect.stringMatching(/one of/) });
  });
});
