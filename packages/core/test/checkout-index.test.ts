import { describe, expect, it } from "vitest";
import { indexFixture } from "./index-fixture.js";
import { buildUsageIndex } from "../src/usage/usage.js";
import { buildCheckoutIndex } from "../src/index/checkout-index.js";
import { openCheckout } from "../src/tree/tree.js";
import type { Fs } from "../src/fs.js";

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
    // 4 products, then the 10 data files hashed for duplicates
    expect(pauses).toBe(14);
    expect(progress.at(-1)).toEqual([4, 4]);
  });

  it("hashes for duplicates while building, yielding between batches", async () => {
    const co = indexFixture();
    let reads = 0;
    const count = <T>(f: (abs: string) => T) => (abs: string) => {
      if (/\.(json|css)$/.test(abs)) reads++;
      return f(abs);
    };
    const fs: Fs = { ...co.fs, readText: count(co.fs.readText.bind(co.fs)) };
    if (co.fs.readBytes) fs.readBytes = count(co.fs.readBytes.bind(co.fs));
    const counted = openCheckout(fs, co.path);
    const atPause: number[] = [];
    let productsDone = false;
    const idx = await buildCheckoutIndex(counted, {
      batch: 2,
      onProgress: (d, t) => void (productsDone = d === t),
      pause: async () => void (productsDone && atPause.push(reads)),
    });
    // pauses after the products, while hashing: the read count grows between them
    expect(atPause.length).toBeGreaterThanOrEqual(3);
    expect(new Set(atPause).size).toBe(atPause.length);
    const before = reads;
    expect(idx.usage.duplicates().length).toBeGreaterThan(0);
    expect(reads).toBe(before); // complete when ready: no hashing on first use
  });

  it("a product that throws is recorded as failed; the rest is indexed", async () => {
    const co = indexFixture();
    const bad = "/conf/wms/customers/fmi/products/a.json";
    const fs: Fs = {
      ...co.fs,
      readText: (abs) => {
        if (abs === bad) throw new Error("disk on fire");
        return co.fs.readText(abs);
      },
      ...(co.fs.readBytes
        ? {
            readBytes: (abs: string) => {
              if (abs === bad) throw new Error("disk on fire");
              return co.fs.readBytes!(abs);
            },
          }
        : {}),
    };
    const idx = await buildCheckoutIndex(openCheckout(fs, co.path));
    const failed = idx.problemsOf(bad);
    expect(failed).toMatchObject({ errors: 1, codes: { "index-failed": 1 } });
    expect(failed!.failure).toBe("Indexing this product failed: disk on fire");
    expect(idx.problems().map((p) => p.product.name)).toEqual(expect.arrayContaining(["a", "gap"]));
    expect(idx.search("ECMWF").length).toBeGreaterThan(0);
  });
});
