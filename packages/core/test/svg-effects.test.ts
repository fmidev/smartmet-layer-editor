import { describe, expect, it } from "vitest";
import { defIds, EFFECT_CATALOGUE, effectDoc, filterParams, filterUrl, parseFilterUrl, type JsonValue } from "../src/index.js";

const halo = `<filter id="halo" x="-10%"><feMorphology radius="$(radius=3)"/><feGaussianBlur stdDeviation="$(sdev=2)"/><feFlood flood-color="$(color=white)"/></filter>`;

describe("SVG filter effects", () => {
  it("a filter file's parameters with their defaults, in order of appearance", () => {
    expect(filterParams(halo)).toEqual([{ name: "radius", default: "3" }, { name: "sdev", default: "2" }, { name: "color", default: "white" }]);
    expect(filterParams("<filter id='x'><feOffset dx='$(dx=1)'/><feOffset dy='$(dx=1)'/></filter>")).toEqual([{ name: "dx", default: "1" }]);
  });

  it("url(#name?k=v) both ways; defaults are left out", () => {
    expect(parseFilterUrl("url(#halo?color=yellow&radius=4)")).toEqual({ name: "halo", args: { color: "yellow", radius: "4" } });
    expect(parseFilterUrl("url(#alphadilation)")).toEqual({ name: "alphadilation", args: {} });
    expect(parseFilterUrl("none")).toBeUndefined();
    expect(filterUrl("halo", { color: "yellow", radius: "3" }, [{ name: "radius", default: "3" }, { name: "color", default: "white" }])).toBe("url(#halo?color=yellow)");
    expect(filterUrl("halo", {}, [])).toBe("url(#halo)");
  });

  it("the filters in use are described; the catalogue adds common effects, each a parameterised filter of its own id", () => {
    expect(effectDoc("alphadilation")).toMatch(/silhouette/i);
    expect(effectDoc("no-such")).toBeUndefined();
    const names = EFFECT_CATALOGUE.map((e) => e.name);
    expect(names).toEqual(expect.arrayContaining(["blur", "glow", "outline", "dropshadow", "sepia", "invert", "brightness", "sharpen",
      "rectbackground", "highlighter", "textshadow", "doubleoutline", "softhalo", "casing", "lineglow"]));
    for (const e of EFFECT_CATALOGUE) {
      expect(e.text).toContain(`id="${e.name}"`);
      expect(filterParams(e.text).map((p) => p.name)).toEqual(e.params);
    }
  });

  it("the ids of masks and clip paths a product defines (defs and its layers)", () => {
    const product: JsonValue = { defs: { layers: [{ tag: "mask", attributes: { id: "legendmask" } }, { tag: "clipPath", attributes: { id: "fi" } }] },
      views: [{ layers: [{ tag: "mask", attributes: { id: "inner" } }, { layer_type: "isoband" }] }] };
    expect(defIds(product)).toEqual({ masks: ["inner", "legendmask"], clipPaths: ["fi"] });
  });
});
