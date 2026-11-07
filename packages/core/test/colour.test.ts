import { describe, expect, it } from "vitest";
import { formatColour, interpolatePalette, parseColour, type Colour } from "../src/colour/colour.js";

const rgba = (c: Colour) => {
  if (c.kind !== "rgba") throw new Error("not rgba: " + c.kind);
  return [c.r, c.g, c.b, c.a];
};

describe("parseColour", () => {
  it("parses named colours", () => {
    expect(rgba(parseColour("white"))).toEqual([255, 255, 255, 1]);
    expect(rgba(parseColour("red"))).toEqual([255, 0, 0, 1]);
    expect(rgba(parseColour("orange"))).toEqual([255, 165, 0, 1]);
    expect(rgba(parseColour("Orange"))).toEqual([255, 165, 0, 1]);
  });
  it("parses hex forms", () => {
    expect(rgba(parseColour("#abc"))).toEqual([170, 187, 204, 1]);
    expect(rgba(parseColour("#aabbcc"))).toEqual([170, 187, 204, 1]);
    const c = rgba(parseColour("#aabbcc80"));
    expect(c.slice(0, 3)).toEqual([170, 187, 204]);
    expect(c[3]).toBeCloseTo(0.502, 3);
  });
  it("parses rgb, rgba and hsl", () => {
    expect(rgba(parseColour("rgb(238,238,238)"))).toEqual([238, 238, 238, 1]);
    expect(rgba(parseColour("rgba(255,248,115,1.00)"))).toEqual([255, 248, 115, 1]);
    expect(rgba(parseColour("hsl(0, 100%, 50%)"))).toEqual([255, 0, 0, 1]);
  });
  it("handles keywords case-insensitively", () => {
    expect(parseColour("none").kind).toBe("none");
    expect(parseColour("transparent").kind).toBe("transparent");
    expect(parseColour("currentcolor").kind).toBe("currentColor");
    expect(parseColour("CURRENTCOLOR").kind).toBe("currentColor");
  });
  it("keeps unparseable values opaque, never black", () => {
    const c = parseColour("url(#frontpage_below_zero)");
    expect(c.kind).toBe("opaque");
    expect(formatColour(c, "hex")).toBe("url(#frontpage_below_zero)");
    expect(parseColour("notacolour").kind).toBe("opaque");
    expect(parseColour("").kind).toBe("opaque");
  });
});

describe("formatColour", () => {
  it("returns source byte-for-byte when unchanged", () => {
    for (const s of ["rgba(255,248,115,1.00)", "RGB( 1, 2, 3 )", "#BFBDBE", "White", "none", "currentColor"]) {
      expect(formatColour(parseColour(s), "keep")).toBe(s);
    }
  });
  it("keeps rgb notation when changed", () => {
    const c = parseColour("rgb(1,2,3)");
    if (c.kind !== "rgba") throw new Error();
    expect(formatColour({ ...c, r: 9 }, "keep")).toBe("rgb(9,2,3)");
  });
  it("keeps alpha precision", () => {
    const c = parseColour("rgba(1,2,3,0.35)");
    if (c.kind !== "rgba") throw new Error();
    expect(formatColour({ ...c, r: 9 }, "keep")).toBe("rgba(9,2,3,0.35)");
    expect(formatColour({ ...c, a: 0.123456 }, "keep")).toBe("rgba(1,2,3,0.123)");
    expect(formatColour({ ...c, a: 0.4 }, "keep")).toBe("rgba(1,2,3,0.40)");
    for (const [src, a, out] of [
      ["rgba(1,2,3,1)", 0.5, "rgba(1,2,3,0.5)"],
      ["rgba(1,2,3,1)", 0.3, "rgba(1,2,3,0.3)"],
      ["rgba(1,2,3,0)", 0.35, "rgba(1,2,3,0.35)"],
      ["rgba(255,248,115,1.00)", 0.5, "rgba(255,248,115,0.50)"],
    ] as const) {
      const x = parseColour(src);
      if (x.kind !== "rgba") throw new Error();
      expect(formatColour({ ...x, a }, "keep")).toBe(out);
    }
    const d = parseColour("rgba(1,2,3,1.00)");
    if (d.kind !== "rgba") throw new Error();
    expect(formatColour({ ...d, a: 0.5 }, "keep")).toBe("rgba(1,2,3,0.50)");
    const e = parseColour("rgb(1,2,3)");
    if (e.kind !== "rgba") throw new Error();
    expect(formatColour({ ...e, a: 0.3333333 }, "keep")).toBe("rgba(1,2,3,0.333)");
  });
  it("keeps hex notation and maps named to hex", () => {
    const h = parseColour("#aabbcc");
    if (h.kind !== "rgba") throw new Error();
    expect(formatColour({ ...h, r: 0 }, "keep")).toBe("#00bbcc");
    expect(formatColour({ ...h, a: 0.5 }, "keep")).toBe("#aabbcc80");
    const n = parseColour("red");
    if (n.kind !== "rgba") throw new Error();
    expect(formatColour({ ...n, g: 255 }, "keep")).toBe("#ffff00");
    expect(formatColour(n, "hex")).toBe("#ff0000");
    expect(formatColour(n, "rgb")).toBe("rgb(255,0,0)");
  });
  it("writes hex for a changed hsl source", () => {
    const h = parseColour("hsl(0, 100%, 50%)");
    if (h.kind !== "rgba") throw new Error();
    expect(formatColour({ ...h, a: 0.5 }, "keep")).toBe("#ff000080");
  });
  it("hex/rgb styles for others return source for non-rgba", () => {
    expect(formatColour(parseColour("none"), "rgb")).toBe("none");
  });
});

describe("interpolatePalette", () => {
  it("has endpoints equal to inputs", () => {
    const p = interpolatePalette([parseColour("blue"), parseColour("red")], 5);
    expect(p).toHaveLength(5);
    expect(rgba(p[0]!)).toEqual([0, 0, 255, 1]);
    expect(rgba(p[4]!)).toEqual([255, 0, 0, 1]);
  });
  it("has a grey midpoint", () => {
    const p = interpolatePalette([parseColour("black"), parseColour("white")], 3);
    const m = rgba(p[1]!);
    expect(m[0]).toBe(m[1]);
    expect(m[1]).toBe(m[2]);
    expect(m[0]).toBeGreaterThan(0);
    expect(m[0]).toBeLessThan(255);
  });
  it("accepts transparent and returns new objects", () => {
    const stops = [parseColour("transparent"), parseColour("red")];
    const p = interpolatePalette(stops, 2);
    expect(rgba(p[0]!)).toEqual([0, 0, 0, 0]);
    expect(p[1]).not.toBe(stops[1]);
  });
  it("throws on bad input", () => {
    const b = parseColour("blue");
    expect(() => interpolatePalette([b, b], 1)).toThrow(/n >= 2/);
    expect(() => interpolatePalette([b], 3)).toThrow(/2 stops/);
    expect(() => interpolatePalette([b, parseColour("none")], 3)).toThrow(/rgba/);
  });
});
