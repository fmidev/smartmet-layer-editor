import { describe, expect, it } from "vitest";
import { ciede2000, labOf, scaleReadability, simulateDeficiency } from "../src/index.js";

describe("colour readability", () => {
  it("CIEDE2000 agrees with Sharma's test data", () => {
    // pairs 1 and 7 of Sharma, Wu and Dalal (2005)
    expect(ciede2000({ L: 50, a: 2.6772, b: -79.7751 }, { L: 50, a: 0, b: -82.7485 })).toBeCloseTo(2.0425, 3);
    expect(ciede2000({ L: 50, a: 0, b: 0 }, { L: 50, a: -1, b: 2 })).toBeCloseTo(2.3669, 3);
    expect(ciede2000({ L: 50, a: 2.5, b: 0 }, { L: 50, a: 0, b: -2.5 })).toBeCloseTo(4.3065, 3);
  });
  it("Lab of sRGB", () => {
    expect(labOf("#ffffff")!.L).toBeCloseTo(100, 1);
    expect(labOf("#000000")!.L).toBeCloseTo(0, 1);
    expect(labOf("red")).toBeUndefined();
  });
  it("red and green collapse for deuteranopia", () => {
    const r = labOf(simulateDeficiency("#d62728", "deuteranopia"))!, g = labOf(simulateDeficiency("#2ca02c", "deuteranopia"))!;
    expect(ciede2000(r, g)).toBeLessThan(ciede2000(labOf("#d62728")!, labOf("#2ca02c")!));
    expect(simulateDeficiency("nope", "protanopia")).toBe("nope");
  });
  it("findings of a scale", () => {
    expect(scaleReadability(["#000000", "#010101", "#ffffff"]).map((f) => [f.kind, f.bands])).toEqual([["alike", [0, 1]]]);
    // a sequential grey scale reads well
    expect(scaleReadability(["#202020", "#606060", "#a0a0a0", "#e0e0e0"])).toEqual([]);
    // a diverging one turns once; a rainbow more often
    expect(scaleReadability(["#2050c0", "#e0e0e0", "#c03020"]).filter((f) => f.kind === "lightness")).toEqual([]);
    expect(scaleReadability(["#202020", "#e0e0e0", "#202020", "#e0e0e0"]).some((f) => f.kind === "lightness")).toBe(true);
    // missing colours are skipped
    expect(scaleReadability([undefined, "#000000"])).toEqual([]);
    const cvd = scaleReadability(["#8f7a00", "#6f8a2a"]);
    expect(cvd.every((f) => f.kind !== "alike")).toBe(true);
  });
});
