import { describe, expect, it } from "vitest";
import { capabilitiesChecks, productMeta, type CapsLayerInfo } from "../src/index.js";

const NOW = Date.parse("2026-11-29T12:00:00Z");
const good: CapsLayerInfo = {
  name: "fmi:t", title: "Temperature", abstract: "2 m temperature", keywords: ["temperature"], queryable: true,
  crs: ["EPSG:3857", "EPSG:4326", "EPSG:3067"], geographic: [-10, 30, 40, 70],
  dimensions: [{ name: "time", count: 3, first: "2026-11-29T00:00:00Z", last: "2026-11-30T00:00:00Z" }],
  styles: [{ name: "default", title: "Colours", legend: { width: 200, height: 50 } }],
};
const texts = (l: CapsLayerInfo, p: unknown = { title: "Temperature", abstract: "2 m temperature", keyword: ["temperature"] }) =>
  capabilitiesChecks(l, p as never, NOW).map((c) => `${c.level}: ${c.text}`);

describe("checks of a layer's capabilities", () => {
  it("a complete layer has nothing to report", () => {
    expect(texts(good)).toEqual([]);
  });

  it("missing metadata: title an error, abstract a warning, keywords a note; a title equal to the name a warning", () => {
    expect(texts({ ...good, title: undefined, abstract: undefined, keywords: [] } as never, {})).toEqual([
      "error: No title: clients list the layer by its name only. Set title in the product.",
      "warning: No abstract: catalogues and clients have nothing to describe the layer with. Set abstract in the product.",
      "note: No keywords: catalogue searches do not find the layer by subject. Set keyword in the product (a list).",
    ]);
    expect(texts({ ...good, title: "fmi:t" }, {})[0]).toBe("warning: The title is the layer's name: give it a title people understand.");
  });

  it("a saved product the server has not read yet", () => {
    expect(texts(good, { title: "Temperature 2 m", keyword: ["temperature", "2m"] })).toEqual(["note: The server still advertises the old title, keywords: it reads a saved product about 30 s later."]);
  });

  it("web CRS, the geographic box, empty and old times", () => {
    const t = texts({ ...good, crs: ["EPSG:3067"], geographic: undefined, dimensions: [{ name: "time", count: 0 }] });
    expect(t).toEqual([
      "error: The time dimension lists no times: is the data on the server?",
      "warning: EPSG:3857 is not offered: web map clients use it.",
      "warning: EPSG:4326 is not offered: web map clients use it.",
      "warning: No EX_GeographicBoundingBox: clients cannot zoom to the layer.",
    ]);
    expect(texts({ ...good, dimensions: [{ name: "time", count: 2, last: "2008-08-05T12:00:00Z" }] })[0]).toMatch(/^note: The newest time 2008-08-05T12:00:00Z is \d+ days old/);
  });

  it("styles: untitled, without a legend, titled alike; not queryable", () => {
    expect(texts({ ...good, queryable: false, styles: [{ name: "a", title: "X", legend: {} }, { name: "b", title: "X" }, { name: "c" }] })).toEqual([
      "warning: Style c has no title: clients show its name.",
      "warning: Several styles are titled \"X\": users cannot tell them apart.",
      "note: Style b has no legend (LegendURL): set legend_url_layer, or the server's legend settings.",
      "note: Style c has no legend (LegendURL): set legend_url_layer, or the server's legend settings.",
      "note: Not queryable: GetFeatureInfo does not answer for this layer.",
    ]);
  });

  it("the product's metadata: keyword as a string or a list, hidden", () => {
    expect(productMeta({ title: "T", keyword: "k", hidden: true })).toEqual({ title: "T", keywords: ["k"], hidden: true });
    expect(productMeta(null)).toEqual({ hidden: false });
  });
});
