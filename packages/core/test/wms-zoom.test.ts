import { describe, expect, it } from "vitest";
import { applyJsonEdits, resolutionOf, toggleZoomLimits, visibleAt, wmsForm, zoomLayers, zoomLimitEdits, zoomStrip, type JsonValue } from "../src/index.js";

const product: JsonValue = {
  views: [{ qid: "v1", layers: [
    { qid: "bg", layer_type: "background" },
    { qid: "t", layer_type: "isoband", minresolution: 2 },
    { layer_type: "map", maxresolution: 5, layers: [{ qid: "inner", layer_type: "symbol", minresolution: 1, maxresolution: 4 }] },
  ] }],
};

describe("zoom levels of a WMS product", () => {
  it("the resolution of a Mercator box: km per pixel", () => {
    expect(resolutionOf([0, 0, 800_000, 600_000], 800)).toBe(1);
  });

  it("a strip of boxes around the centre of the view, coarse to fine, each a factor 2 apart", () => {
    const s = zoomStrip([0, 0, 800_000, 600_000], 800, 5);
    expect(s.map((l) => l.resolution)).toEqual([4, 2, 1, 0.5, 0.25]);
    expect(s[2]!.bbox).toEqual([0, 0, 800_000, 600_000]);
    expect(s[0]!.bbox).toEqual([-1_200_000, -900_000, 2_000_000, 1_500_000]);
    expect(s[2]!.current).toBe(true);
  });

  it("the layers with their limits and paths, nested ones included", () => {
    expect(zoomLayers(product)).toEqual([
      { path: ["views", 0, "layers", 0], qid: "bg", layerType: "background" },
      { path: ["views", 0, "layers", 1], qid: "t", layerType: "isoband", min: 2 },
      { path: ["views", 0, "layers", 2], layerType: "map", max: 5 },
      { path: ["views", 0, "layers", 2, "layers", 0], qid: "inner", layerType: "symbol", min: 1, max: 4 },
    ]);
  });

  it("visible when minresolution <= resolution < maxresolution, as the plugin decides", () => {
    expect(visibleAt({ min: 2 }, 2)).toBe(true);
    expect(visibleAt({ min: 2 }, 1.9)).toBe(false);
    expect(visibleAt({ max: 5 }, 5)).toBe(false);
    expect(visibleAt({ max: 5 }, 4.9)).toBe(true);
    expect(visibleAt({}, 1000)).toBe(true);
  });

  const res = [4, 2, 1, 0.5, 0.25];
  it("hiding the finest level visible sets minresolution between it and the next coarser one", () => {
    expect(toggleZoomLimits({}, res, 4)).toEqual({ ok: true, min: 0.35 });
  });

  it("hiding the coarsest sets maxresolution; showing it again removes the limit", () => {
    const r = toggleZoomLimits({}, res, 0);
    expect(r).toEqual({ ok: true, max: 2.8 });
    expect(toggleZoomLimits({ max: 2.8 }, res, 0)).toEqual({ ok: true });
  });

  it("a limit beyond the strip is kept when the strip's end stays visible", () => {
    expect(toggleZoomLimits({ min: 0.1, max: 100 }, res, 4)).toEqual({ ok: true, min: 0.35, max: 100 });
  });

  it("refused: a gap in the middle, and hiding every level", () => {
    expect(toggleZoomLimits({}, res, 2)).toEqual({ ok: false, reason: "A layer is drawn at one range of zoom levels: hide the coarsest or the finest level drawn first" });
    expect(toggleZoomLimits({ min: 3 }, res, 0)).toEqual({ ok: false, reason: "The layer would be hidden at every level: remove it or its limits instead" });
  });

  it("the edits set and remove the limits", () => {
    const text = JSON.stringify(product, null, 1);
    const r = zoomLimitEdits(product, ["views", 0, "layers", 1], { max: 2.8 });
    const out = applyJsonEdits(text, r);
    expect(out.ok && JSON.parse(out.text).views[0].layers[1]).toEqual({ qid: "t", layer_type: "isoband", maxresolution: 2.8 });
  });

  it("the settings form shows the limits in a group of their own, in km per pixel", () => {
    const g = wmsForm("isoband", {}, false).find((x) => x.id === "zoom");
    expect(g?.settings.map((s) => [s.name, s.unit])).toEqual([["minresolution", "km/pixel"], ["maxresolution", "km/pixel"]]);
  });
});
