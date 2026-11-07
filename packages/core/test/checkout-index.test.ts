import { describe, expect, it } from "vitest";
import { indexFixture } from "./index-fixture.js";
import { buildUsageIndex } from "../src/usage/usage.js";
import { buildCheckoutIndex } from "../src/index/checkout-index.js";

describe("buildCheckoutIndex", () => {
  it("usage matches buildUsageIndex", async () => {
    const co = indexFixture();
    const idx = await buildCheckoutIndex(co);
    const ref = buildUsageIndex(co);
    const files = [...new Set([...idx.usage.duplicates().flat(), "/conf/wms/customers/fmi/layers/common.json", "/conf/wms/customers/fmi/layers/only-variant.json", "/conf/wms/customers/fmi/layers/temp.css", "/conf/dali/customers/fmi/layers/temp.css", "/conf/wms/resources/shared.css"])];
    for (const f of files) {
      expect(idx.usage.usedBy(f).map((p) => p.file), f).toEqual(ref.usedBy(f).map((p) => p.file));
      expect(idx.usage.hash(f)).toBe(ref.hash(f));
    }
    expect(idx.usage.usedBy("/conf/wms/customers/fmi/layers/only-variant.json")).toHaveLength(1);
    expect(idx.usage.duplicates()).toEqual(ref.duplicates());
    expect(idx.usage.duplicates().length).toBeGreaterThan(0);
  });

  it("problems counts issues per product", async () => {
    const idx = await buildCheckoutIndex(indexFixture());
    const gap = idx.problems().find((p) => p.product.name === "gap");
    expect(gap).toBeDefined();
    expect(gap!.warnings).toBeGreaterThanOrEqual(1);
    expect(gap!.codes["scale-gap"]).toBe(1);
    expect(idx.problemsOf("/conf/dali/customers/fmi/products/gap.json")).toBe(gap);
    expect(idx.problems().find((p) => p.product.name === "x")).toBeUndefined();
    expect(idx.problemsOf("/conf/wms/customers/other/products/x.json")).toBeUndefined();
  });

  it("yields while building", async () => {
    const co = indexFixture();
    let pauses = 0;
    const progress: [number, number][] = [];
    await buildCheckoutIndex(co, { batch: 1, pause: async () => void pauses++, onProgress: (d, t) => progress.push([d, t]) });
    expect(pauses).toBe(4);
    expect(progress.at(-1)).toEqual([4, 4]);
  });
});
