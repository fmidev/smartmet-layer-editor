import { describe, expect, it } from "vitest";
import { substitutions } from "../src/preview.js";

describe("probe substitutions", () => {
  it("qid members with JSON values", () => {
    expect(substitutions(undefined)).toEqual([]);
    expect(substitutions(JSON.stringify({ "map.contours": [{ parameter: "T" }], "iso.smoother": null, "map.width": 200 })))
      .toEqual([["map.contours", '[{"parameter":"T"}]'], ["iso.smoother", "null"], ["map.width", "200"]]);
  });
  it("refuses plain request parameters, includes and bad JSON", () => {
    expect(() => substitutions(JSON.stringify({ product: "x" }))).toThrow(/Bad subst key/);
    expect(() => substitutions(JSON.stringify({ "a.b c": 1 }))).toThrow(/Bad subst key/);
    expect(() => substitutions(JSON.stringify({ "map.isobands": "json:isobands/t.json" }))).toThrow(/cannot include/);
    expect(() => substitutions(JSON.stringify({ "map.x": { y: "ref:refs.a" } }))).toThrow(/cannot include/);
    expect(() => substitutions("[1]")).toThrow(/JSON object/);
    expect(() => substitutions("{")).toThrow(/JSON object/);
    expect(() => substitutions(JSON.stringify({ "a.b": "x".repeat(70000) }))).toThrow(/too large/);
  });
});
