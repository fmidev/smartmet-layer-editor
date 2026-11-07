import { describe, expect, it } from "vitest";
import { formatRoute, parseRoute, type Route } from "../src/route";

describe("route", () => {
  it("route round-trips unusual names", () => {
    const r: Route = { view: "product", file: "wms/customers/fmi/products/ä ×#%?+.json", layer: 2, mode: "raw" };
    expect(parseRoute(formatRoute(r))).toEqual(r);
    const f: Route = { view: "file", file: "wms/customers/fmi/layers/a b#c.json", line: 7 };
    expect(parseRoute(formatRoute(f))).toEqual(f);
    expect(parseRoute("#/problems")).toEqual({ view: "problems" });
    expect(formatRoute({ view: "home" })).toBe("#/");
  });

  it("defaults the mode to resolved", () => {
    expect(parseRoute("#/product/a.json")).toEqual({ view: "product", file: "a.json", mode: "resolved" });
  });

  it("unknown hash is home", () => {
    for (const h of ["", "#", "#/nope", "#/product", "#/product/%E0%A4%A", "#/problems/x"]) {
      expect(parseRoute(h)).toEqual({ view: "home" });
    }
  });
});
