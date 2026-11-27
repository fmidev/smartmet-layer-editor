import { describe, expect, it } from "vitest";
import { formatRoute, gitHandoff, MAX_URL_FILES, parseRoute, stashedFiles, type Route } from "../src/route";

describe("route", () => {
  it("route round-trips unusual names", () => {
    const r: Route = { view: "product", file: "wms/customers/fmi/products/ä ×#%?+.json", layer: 2, mode: "raw" };
    expect(parseRoute(formatRoute(r))).toEqual(r);
    const f: Route = { view: "file", file: "wms/customers/fmi/layers/a b#c.json", line: 7 };
    expect(parseRoute(formatRoute(f))).toEqual(f);
    expect(parseRoute("#/problems")).toEqual({ view: "problems" });
    expect(parseRoute(formatRoute({ view: "git" }))).toEqual({ view: "git" });
    expect(parseRoute("#/git/x")).toEqual({ view: "home" });
    expect(parseRoute(formatRoute({ view: "duplicates" }))).toEqual({ view: "duplicates" });
    const preset = { view: "git" as const, files: ["wms/a b.json", "wms/c&d.json"], title: "Use x & y" };
    expect(parseRoute(formatRoute(preset))).toEqual(preset);
    expect(parseRoute("#/git?file=&title=")).toEqual({ view: "git" });
    expect(formatRoute({ view: "home" })).toBe("#/");
  });

  it("defaults the mode to resolved", () => {
    expect(parseRoute("#/product/a.json")).toEqual({ view: "product", file: "a.json", mode: "resolved" });
  });

  it("styles and variants modes; a raw line", () => {
    for (const r of [
      { view: "product" as const, file: "a.json", mode: "styles" as const },
      { view: "product" as const, file: "a.json", mode: "variants" as const, layer: 2 },
      { view: "product" as const, file: "a.json", mode: "raw" as const, line: 12 },
    ]) expect(parseRoute(formatRoute(r))).toEqual(r);
    expect(parseRoute("#/product/a.json?mode=resolved&line=3")).toEqual({ view: "product", file: "a.json", mode: "resolved" });
    expect(parseRoute("#/product/a.json?mode=zap")).toEqual({ view: "product", file: "a.json", mode: "resolved" });
  });

  it("unknown hash is home", () => {
    for (const h of ["", "#", "#/nope", "#/product", "#/product/%E0%A4%A", "#/problems/x"]) {
      expect(parseRoute(h)).toEqual({ view: "home" });
    }
  });

  it("a long file list goes to the git panel through the page, not the URL", () => {
    const few = ["wms/a.json", "wms/b.json"];
    expect(gitHandoff(few, "T")).toEqual({ view: "git", files: few, title: "T" });
    const many = Array.from({ length: MAX_URL_FILES + 1 }, (_, i) => `wms/f${i}.json`);
    const r = gitHandoff(many, "T");
    expect(r).toMatchObject({ view: "git", title: "T" });
    if (r.view !== "git" || r.handoff === undefined) throw new Error("no handoff");
    expect(r.files).toBeUndefined();
    const hash = formatRoute(r);
    expect(hash.length).toBeLessThan(200);
    expect(parseRoute(hash)).toEqual(r);
    expect(stashedFiles(r.handoff)).toEqual(many);
    expect(stashedFiles("unknown")).toBeUndefined();
  });
  it("new press product, with or without a customer", () => {
    for (const r of [{ view: "press-new" as const }, { view: "press-new" as const, customer: "press" }]) expect(parseRoute(formatRoute(r))).toEqual(r);
    expect(formatRoute({ view: "press-new", customer: "press" })).toBe("#/press-new?customer=press");
    expect(parseRoute("#/press-new?customer=../x")).toEqual({ view: "press-new" });
    for (const r of [{ view: "press-browse" as const }, { view: "press-browse" as const, customer: "press" }]) expect(parseRoute(formatRoute(r))).toEqual(r);
    expect(formatRoute({ view: "press-browse", customer: "press" })).toBe("#/press-browse?customer=press");
    expect(parseRoute("#/press-browse?customer=../x")).toEqual({ view: "press-browse" });
  });
});
