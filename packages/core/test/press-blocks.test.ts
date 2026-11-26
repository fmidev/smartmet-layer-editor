import { describe, expect, it } from "vitest";
import { addBlockEdits, conditionOf, intersectOf, itemsOfShow, MAP_BLOCK_TYPE, newMap, newPressProduct, newSuperblock, parseParameter, superblockProblems, type SuperblockParameter } from "../src/index.js";

describe("new blocks", () => {
  it("a map with symbols and temperatures at ten towns, in the area with the symbol set", () => {
    const m = newMap("m", 20, 60, { area: "finland", towns: true, symbols: "fmi_classic" });
    expect(m).toMatchObject({ qid: "m", layer_type: MAP_BLOCK_TYPE, x: 20, y: 60, width: 180, height: 295, area: "finland", symbols: "fmi_classic", show: ["symbol", "temperature"] });
    expect(m.towns).toHaveLength(10);
    expect(m).not.toHaveProperty("contours");
  });
  it("a contour map, and contours under the town items", () => {
    expect(newMap("c", 1, 2, { area: "finland", contours: [{ parameter: "Temperature", isobands: "json:isobands/temperature.json" }] })).toEqual({
      qid: "c", layer_type: MAP_BLOCK_TYPE, x: 1, y: 2, width: 180, height: 295, area: "finland",
      contours: [{ parameter: "Temperature", isobands: "json:isobands/temperature.json" }] });
    const both = newMap("b", 0, 0, { area: "finland", contours: [{ parameter: "Temperature" }], towns: true });
    expect(Object.keys(both)).toEqual(["qid", "layer_type", "x", "y", "width", "height", "area", "contours", "towns", "show", "attributes"]);
    expect(both.attributes).toEqual({ "font-family": "Roboto", "font-size": "9px", "text-anchor": "middle" });
    // no symbol set: no symbol item (Dali would refuse the block)
    expect(both.show).toEqual(["temperature"]);
    expect(MAP_BLOCK_TYPE).not.toBe("map"); // the Dali GIS map layer
  });
  it("a superblock with its defaults", () => {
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

describe("mask conditions", () => {
  it("reads one bound of one parameter; anything more is custom", () => {
    expect(conditionOf(undefined)).toBeUndefined();
    expect(conditionOf({ parameter: "Temperature", hilimit: 0 })).toEqual({ parameter: "Temperature", relation: "below", value: 0 });
    expect(conditionOf({ parameter: "WindSpeedMS", lolimit: 10 })).toEqual({ parameter: "WindSpeedMS", relation: "above", value: 10 });
    expect(conditionOf({ parameter: "T", lolimit: 0, hilimit: 5 })).toBe("custom");
    expect(conditionOf([{ parameter: "T", hilimit: 0 }])).toBe("custom");
    expect(conditionOf({ parameter: "T", hilimit: 0, producer: "x" })).toBe("custom");
  });
  it("writes the Dali Intersection", () => {
    expect(intersectOf({ parameter: "Temperature", relation: "below", value: 0 })).toEqual({ parameter: "Temperature", hilimit: 0 });
    expect(intersectOf({ parameter: "Temperature", relation: "above", value: -5 })).toEqual({ parameter: "Temperature", lolimit: -5 });
  });
  it("turns the show shortcuts into items", () => {
    expect(itemsOfShow(["symbol", "temperature", "wind"])).toEqual([
      { type: "symbol", parameter: "WeatherSymbol3" }, { type: "number", parameter: "Temperature" }, { type: "wind", parameter: "WindSpeedMS" }]);
  });
});
