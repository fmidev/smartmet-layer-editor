// Spec §8.1: the duplication analysis over the real checkout, its counts (logged, compared with the
// spec's measurements in the phase notes) and its running time (under 30 s).
import { expect, it } from "vitest";
import { analyseDuplication, buildCheckoutIndex, compactLineCounts, formatCompact, openCheckout, readProducts } from "../../src/index.js";
import { nodeFs } from "../../src/node.js";
import { checkoutSuite } from "./setup.js";

checkoutSuite("whole checkout: duplication analysis (§8.1)", (dir) => {
  it("compactLineCounts agrees with formatCompact for every product", () => {
    const co = openCheckout(nodeFs, dir());
    const bad: string[] = [];
    for (const p of readProducts(co)) {
      const lines = compactLineCounts(p.text, p.tree).get(p.tree);
      // formatCompact also prints comments before and after the root value
      const all = formatCompact(p.text).split("\n").length;
      const bare = /^\uFEFF?\s*[[{]/.test(p.text) && /[\]}]\s*$/.test(p.text);
      if (lines === undefined || (bare ? lines !== all : lines > all)) bad.push(p.product.file);
    }
    expect(bad).toEqual([]);
  });

  it("finds duplicate files, repeated blocks and variant groups in under 30 s", async () => {
    const co = openCheckout(nodeFs, dir());
    const index = await buildCheckoutIndex(co);
    let pauses = 0;
    const t0 = performance.now();
    const r = await analyseDuplication(co, index.usage, { pause: async () => void pauses++ });
    const seconds = (performance.now() - t0) / 1000;

    const css = r.files.filter((g) => g.files[0].endsWith(".css"));
    const json = r.files.filter((g) => g.files[0].endsWith(".json"));
    const copies = (gs: typeof r.files) => gs.reduce((n, g) => n + g.files.length - 1, 0);
    const largest = Math.max(...r.variants.map((g) => g.products.length));
    console.log(
      [
        `analysis: ${seconds.toFixed(1)} s, ${pauses} pauses`,
        `include JSON: ${copies(json)} redundant copies (${json.reduce((n, g) => n + g.files.length, 0)} files) in ${json.length} groups`,
        `CSS: ${copies(css)} redundant copies (${css.reduce((n, g) => n + g.files.length, 0)} files) in ${css.length} groups`,
        `repeated blocks (>= 3 product files): ${r.blocks.length}, ${r.blocks.filter((b) => b.existingInclude).length} already include files, most files ${Math.max(...r.blocks.map((b) => new Set(b.occurrences.map((o) => o.file)).size))}`,
        `variant groups: ${r.variants.length} with ${r.variants.reduce((n, g) => n + g.products.length, 0)} products, largest ${largest}`,
        `products with a use-include suggestion: ${r.includeMatches.size}`,
      ].join("\n"),
    );
    expect(seconds).toBeLessThan(30);
    expect(pauses).toBeGreaterThan(100);
    expect(r.files.length).toBeGreaterThan(0);
    expect(r.blocks.length).toBeGreaterThan(0);
    expect(r.variants.length).toBeGreaterThan(0);
  });
});
