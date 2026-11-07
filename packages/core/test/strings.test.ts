import { describe, expect, it } from "vitest";
import { asString, fmiToString } from "../src/util/strings.js";
import type { RNode } from "../src/resolve/rnode.js";

const scalar = (value: null | boolean | number | string): RNode => ({ kind: "scalar", value, origin: { file: "f", path: [] } });

describe("asString (Json::Value::asString)", () => {
  it.each([
    [0.1, "0.10000000000000001"],
    [2.5, "2.5"],
    [3, "3"],
    [-7, "-7"],
    [1e-7, "9.9999999999999995e-08"],
    [0.00001, "1.0000000000000001e-05"],
    [0.0001, "0.0001"],
    [true, "true"],
    [false, "false"],
    [null, ""],
    ["x.y", "x.y"],
  ] as const)("%s → %s", (v, s) => {
    expect(asString(scalar(v))).toBe(s);
  });

  it("absent is empty; an array or object throws in jsoncpp (undefined)", () => {
    expect(asString(undefined)).toBe("");
    expect(asString({ kind: "array", items: [], origin: { file: "f", path: [] } })).toBeUndefined();
    expect(asString({ kind: "object", entries: new Map(), origin: { file: "f", path: [] } })).toBeUndefined();
  });
});

describe("fmiToString (Fmi::to_string(double), printf %g)", () => {
  it.each([
    [0.1, "0.1"],
    [0.123456789, "0.123457"],
    [2.5, "2.5"],
    [100, "100"],
    [123456, "123456"],
    [1234567, "1.23457e+06"],
    [0.0001, "0.0001"],
    [0.00001, "1e-05"],
    [-0.5, "-0.5"],
    [1e100, "1e+100"],
    [0, "0"],
    [-0, "-0"],
    [Infinity, "inf"],
    [-Infinity, "-inf"],
    [NaN, "nan"],
  ])("%s → %s", (x, s) => {
    expect(fmiToString(x)).toBe(s);
  });
});
