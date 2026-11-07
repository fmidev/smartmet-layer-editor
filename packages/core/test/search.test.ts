import { describe, expect, it } from "vitest";
import { indexFixture } from "./index-fixture.js";
import { buildCheckoutIndex } from "../src/index/checkout-index.js";

const idx = await buildCheckoutIndex(indexFixture());

describe("search", () => {
  it("finds a product by parameter", () => {
    const hits = idx.search("Temperature");
    expect(hits).toContainEqual(expect.objectContaining({ kind: "product", field: "parameter", value: "Temperature", file: "/conf/wms/customers/other/products/x.json" }));
    expect(hits).toContainEqual(expect.objectContaining({ field: "parameter", value: "Temperature", file: "/conf/wms/customers/fmi/products/c.json" }));
  });

  it("all terms must match", () => {
    const hits = idx.search("fmi temp");
    expect(hits.length).toBeGreaterThan(0);
    expect(hits.every((h) => h.customer === "fmi")).toBe(true);
    expect(hits.some((h) => h.field === "parameter")).toBe(true);
  });

  it("exact before prefix before substring", () => {
    const hits = idx.search("temp");
    const values = hits.map((h) => h.value);
    // no exact; prefix "Temperature" before the substring "wms/customers/fmi/layers/temp.css"
    expect(values.indexOf("Temperature")).toBeLessThan(values.indexOf("wms/customers/fmi/layers/temp.css"));
    expect(idx.search("fmi:c1")[0]).toMatchObject({ field: "layerName", value: "fmi:c1" });
    // exact value matches (customer field) come first, in label byte order
    expect(idx.search("fmi").slice(0, 3).map((h) => h.label)).toEqual(["dali/fmi", "dali/fmi/gap", "wms/fmi"]);
  });

  it("variant names are layerName hits", () => {
    const hits = idx.search("fmi:c2");
    expect(hits).toContainEqual(expect.objectContaining({ kind: "product", field: "layerName", value: "fmi:c2", label: "wms/fmi/c" }));
  });

  it("finds layer files by name", () => {
    const hits = idx.search("temp-copy");
    expect(hits).toEqual([{ kind: "file", root: "wms", customer: "fmi", file: "/conf/wms/customers/fmi/layers/temp-copy.css", label: "wms/customers/fmi/layers/temp-copy.css", field: "file", value: "wms/customers/fmi/layers/temp-copy.css" }]);
    expect(idx.search("shared.css")[0]).toMatchObject({ kind: "file", root: "wms", customer: "" });
  });

  it("empty query returns [] and limit applies", () => {
    expect(idx.search("")).toEqual([]);
    expect(idx.search("   ")).toEqual([]);
    expect(idx.search("fmi", 3)).toHaveLength(3);
  });
});
