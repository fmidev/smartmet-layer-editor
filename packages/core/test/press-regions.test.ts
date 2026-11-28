import { describe, expect, it } from "vitest";
import { extentArea, fitArea, regionWhere } from "../src/index.js";

describe("fitting a map's area to its towns", () => {
  // page x = 0.001·e − 400, y = −0.001·n + 7090 (y down): the area x1 400000, x2 600000, y1 6850000, y2 7090000 in 200 × 240
  const place = (e: number, n: number) => ({ e, n, x: 0.001 * e - 400, y: -0.001 * n + 7090 });
  it("hand-placed towns give the area that puts each where it is", () => {
    const r = fitArea([place(450000, 7000000), place(520000, 7050000), place(480000, 6960000)], 200, 240);
    if ("problem" in r) throw new Error(r.problem);
    expect(r.x1).toBeCloseTo(400000, 3);
    expect(r.x2).toBeCloseTo(600000, 3);
    expect(r.y1).toBeCloseTo(6850000, 3);
    expect(r.y2).toBeCloseTo(7090000, 3);
    expect(r.residual).toBeLessThan(1e-6);
  });
  it("the residual is the largest distance of a town from its fitted place", () => {
    const towns = [place(450000, 7000000), place(520000, 7050000), place(480000, 6960000)];
    towns[0] = { ...towns[0]!, x: towns[0]!.x + 3 };
    const r = fitArea(towns, 200, 240);
    if ("problem" in r) throw new Error(r.problem);
    expect(r.residual).toBeGreaterThan(1);
    expect(r.residual).toBeLessThan(3);
  });
  it("towns that do not span an area cannot fit one", () => {
    const why = { problem: "The towns do not span an area: at least two towns apart in both directions are needed" };
    expect(fitArea([place(450000, 7000000)], 200, 240)).toEqual(why);
    expect(fitArea([place(450000, 7000000), place(450000, 7050000)], 200, 240)).toEqual(why);
  });
});

describe("the area of a region's extent", () => {
  it("widened by the margin and to the block's aspect, centred", () => {
    const a = extentArea({ x1: 0, y1: 0, x2: 100, y2: 50 }, 200, 200);
    expect(a.x2 - a.x1).toBeCloseTo(105, 6);
    expect(a.y2 - a.y1).toBeCloseTo(105, 6);
    expect((a.x1 + a.x2) / 2).toBeCloseTo(50, 6);
    expect((a.y1 + a.y2) / 2).toBeCloseTo(25, 6);
  });
});

describe("the where clause of a region", () => {
  it("numbers as they are, text quoted", () => {
    expect(regionWhere("kuntano", [140, 239])).toBe("kuntano IN (140, 239)");
    expect(regionWhere("adm1_code", ["SOM-1", "O'X"])).toBe("adm1_code IN ('SOM-1', 'O''X')");
  });
  it("refuses a column that is not a name, no keys, and keys that are not finite numbers", () => {
    expect(regionWhere("x; drop", [1])).toEqual({ problem: "x; drop is not a column name" });
    expect(regionWhere("kuntano", [])).toEqual({ problem: "No areas chosen" });
    expect(regionWhere("kuntano", [Number.NaN])).toEqual({ problem: "NaN is not a key" });
  });
});
