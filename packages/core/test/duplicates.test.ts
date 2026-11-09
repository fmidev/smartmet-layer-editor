import { describe, expect, it } from "vitest";
import { fixture } from "./fixtures.js";
import { buildCheckoutIndex } from "../src/index/checkout-index.js";
import { compactLineCounts, formatCompact } from "../src/format/compact.js";
import { parseJsonDoc } from "../src/jsondoc/parse.js";
import { listProducts, openCheckout } from "../src/tree/tree.js";
import {
  analyseDuplication,
  findDuplicateFiles,
  findRepeatedBlocks,
  findVariantGroups,
  rankSavings,
  readIncludeFiles,
  readProducts,
  suggestionsFor,
} from "../src/refactor/duplicates.js";

const ISO = [
  { qid: "b1", hilimit: 0, attributes: { class: "cold" } },
  { qid: "b2", lolimit: 0, hilimit: 10, attributes: { class: "mild" } },
  { qid: "b3", lolimit: 10, attributes: { class: "warm" } },
];
const CSS = ".cold { fill: #0000ff; }\n.warm { fill: #ff0000; }\n";
const SHARED = { layer_type: "map", map: { lines: true, borders: true }, attributes: { stroke: "#000", "stroke-width": "0.5px" } };
// The same value as SHARED with its keys in another order and a comment: a structural match.
const SHARED_TEXT = `{
  "attributes": { "stroke-width": "0.5px", "stroke": "#000" }, // borders
  "map": { "borders": true, "lines": true },
  "layer_type": "map"
}`;

function wmsProduct(title: string, producer: string, parameter: string, extra: object = {}) {
  return {
    title,
    abstract: "Forecast",
    projection: { crs: "EPSG:3067", xsize: 500, ysize: 500, bbox: [-100000, 6500000, 900000, 7800000] },
    views: [
      {
        layers: [
          { qid: "t", layer_type: "isoband", producer, parameter, isobands: ISO, css: "temp.css" },
          SHARED,
        ],
      },
    ],
    ...extra,
  };
}

function dupFixture() {
  const { fs } = fixture({
    // variant group: p1..p4 differ in title, producer, parameter only
    "wms/customers/fmi/products/temp/p1.json": wmsProduct("P1", "ecmwf", "Temperature"),
    "wms/customers/fmi/products/temp/p2.json": wmsProduct("P2", "hirlam", "Temperature"),
    "wms/customers/fmi/products/temp/p3.json": wmsProduct("P3", "ecmwf", "DewPoint"),
    "wms/customers/fmi/products/temp/p4.json": wmsProduct("P4", "harmonie", "Humidity"),
    // differs from the group in too many values
    "wms/customers/fmi/products/temp/far.json": {
      ...wmsProduct("FAR", "x", "y"),
      abstract: "z",
      projection: { crs: "EPSG:4326", xsize: 1, ysize: 2, bbox: [1, 2, 3, 4] },
    },
    // already has variants: skipped
    "wms/customers/fmi/products/temp/hasvariants.json": wmsProduct("V", "ecmwf", "Temperature", { variants: [{ name: "fmi:v1", title: "V1" }] }),
    // same structure, other customer: not grouped with fmi
    "wms/customers/other/products/q.json": wmsProduct("Q", "ecmwf", "Temperature"),
    "wms/customers/fmi/layers/temp.css": CSS,
    "wms/customers/fmi/layers/sub/temp-copy.css": CSS,
    "wms/customers/other/layers/temp.css": CSS,
    // include files: SHARED in fmi's layers (structurally equal: other key order)
    "wms/customers/fmi/layers/map.json": SHARED_TEXT,
    // identical include copies across customers, one under resources/
    "wms/customers/fmi/layers/iso/temp.json": ISO,
    "wms/customers/other/layers/iso/temp.json": ISO,
    "wms/resources/layers/iso/temp.json": ISO,
    // the same bytes in dali: a separate root, a separate group
    "dali/customers/fmi/layers/iso/temp.json": ISO,
    "dali/customers/fmi/layers/iso/temp2.json": ISO,
    "dali/customers/fmi/products/d.json": { views: [{ layers: [{ layer_type: "isoband", isobands: "json:iso/temp2.json" }] }] },
  });
  return openCheckout(fs, "/conf");
}

describe("compactLineCounts", () => {
  it("agrees with formatCompact", () => {
    const text = JSON.stringify(wmsProduct("P1", "ecmwf", "Temperature"), null, 2);
    const doc = parseJsonDoc(text);
    const counts = compactLineCounts(text, doc.tree!);
    expect(counts.get(doc.tree!)).toBe(formatCompact(text).split("\n").length);
    const withComment = SHARED_TEXT;
    const d2 = parseJsonDoc(withComment);
    expect(compactLineCounts(withComment, d2.tree!).get(d2.tree!)).toBe(formatCompact(withComment).split("\n").length);
  });
});

describe("duplication analysis", () => {
  it("duplicate files grouped and keep chosen", async () => {
    const co = dupFixture();
    const idx = await buildCheckoutIndex(co);
    const groups = findDuplicateFiles(co, idx.usage);
    const iso = groups.find((g) => g.files.includes("/conf/wms/resources/layers/iso/temp.json"))!;
    expect(iso.files).toEqual([
      "/conf/wms/customers/fmi/layers/iso/temp.json",
      "/conf/wms/customers/other/layers/iso/temp.json",
      "/conf/wms/resources/layers/iso/temp.json",
    ]);
    expect(iso.keep).toBe("/conf/wms/resources/layers/iso/temp.json");
    expect(iso.reason).toMatch(/resources/);
    expect(iso.bytes).toBe(JSON.stringify(ISO, null, 2).length + 1);
    expect(iso.savingBytes).toBe(2 * iso.bytes);

    // dali copies form their own group; the referenced one is kept
    const dali = groups.find((g) => g.files.includes("/conf/dali/customers/fmi/layers/iso/temp.json"))!;
    expect(dali.files).toHaveLength(2);
    expect(dali.keep).toBe("/conf/dali/customers/fmi/layers/iso/temp2.json");
    expect(dali.reason).toMatch(/referenced/);

    // css: spans customers, no resources copy: the most referenced (fmi's temp.css, used by 6 products)
    const css = groups.find((g) => g.files.includes("/conf/wms/customers/fmi/layers/temp.css"))!;
    expect(css.files).toHaveLength(3);
    expect(css.keep).toBe("/conf/wms/customers/fmi/layers/temp.css");

    // product files are never in a duplicate-file group
    expect(groups.flatMap((g) => g.files).some((f) => f.includes("/products/"))).toBe(false);
  });

  it("repeated block found with existing include", () => {
    const co = dupFixture();
    const products = readProducts(co);
    const includes = readIncludeFiles(co);
    const blocks = findRepeatedBlocks(products, { includes });
    const shared = blocks.find((b) => b.existingInclude === "/conf/wms/customers/fmi/layers/map.json")!;
    expect(shared).toBeDefined();
    // six fmi products plus other's q; dali has no such block
    expect(shared.occurrences).toHaveLength(7);
    expect(shared.occurrences[0]).toEqual({ file: "/conf/wms/customers/fmi/products/temp/far.json", path: ["views", 0, "layers", 1] });
    expect(JSON.parse(shared.text)).toEqual(SHARED);
    expect(shared.hash).toMatch(/^[0-9a-f]{64}$/);

    // the isobands array is repeated too, but only reported once: not again for each band inside it
    const iso = blocks.find((b) => b.occurrences[0].path.join("/") === "views/0/layers/0/isobands")!;
    expect(iso.occurrences).toHaveLength(7);
    // three identical include files hold it: the one under resources/ is named
    expect(iso.existingInclude).toBe("/conf/wms/resources/layers/iso/temp.json");
    expect(blocks.some((b) => b.occurrences[0].path.join("/") === "views/0/layers/0/isobands/0")).toBe(false);
    // views of p1, hasvariants and q are equal: reported once at "views", not again for each container inside
    const views = blocks.find((b) => b.occurrences[0].path.join("/") === "views")!;
    expect(views.occurrences.map((o) => o.file)).toEqual([
      "/conf/wms/customers/fmi/products/temp/hasvariants.json",
      "/conf/wms/customers/fmi/products/temp/p1.json",
      "/conf/wms/customers/other/products/q.json",
    ]);
    expect(blocks.some((b) => b.occurrences[0].path.join("/") === "views/0/layers/0")).toBe(false);
    // the projection object is repeated in 6 files (not far's)
    const proj = blocks.find((b) => b.occurrences[0].path.join("/") === "projection")!;
    expect(proj.occurrences).toHaveLength(6);

    // below minCount nothing is reported
    expect(findRepeatedBlocks(products, { includes, minCount: 8 })).toEqual([]);
  });

  it("variant group within maxDiff", () => {
    const co = dupFixture();
    const wms = readProducts(co, listProducts(co, "wms"));
    const groups = findVariantGroups(wms);
    expect(groups).toHaveLength(1);
    const g = groups[0];
    expect(g.products).toEqual([1, 2, 3, 4].map((i) => `/conf/wms/customers/fmi/products/temp/p${i}.json`));
    expect(g.differing.map((d) => d.path)).toEqual([["title"], ["views", 0, "layers", 0, "producer"], ["views", 0, "layers", 0, "parameter"]]);
    expect(g.differing[1].values["/conf/wms/customers/fmi/products/temp/p2.json"]).toBe("hirlam");
    expect(g.savingLines).toBeGreaterThan(0);
    // with maxDiff 2 the four products cannot form one group
    expect(findVariantGroups(wms, 2).every((x) => x.products.length < 4)).toBe(true);
  });

  it("products with variants skipped", () => {
    const co = dupFixture();
    const groups = findVariantGroups(readProducts(co, listProducts(co, "wms")), 20);
    const all = groups.flatMap((g) => g.products);
    expect(all).not.toContain("/conf/wms/customers/fmi/products/temp/hasvariants.json");
    expect(all).not.toContain("/conf/wms/customers/other/products/q.json");
    // with a large maxDiff, far joins the fmi group
    expect(all).toContain("/conf/wms/customers/fmi/products/temp/far.json");
  });

  it("suggestions for product", async () => {
    const co = dupFixture();
    const idx = await buildCheckoutIndex(co);
    let pauses = 0;
    const report = await analyseDuplication(co, idx.usage, { pause: async () => void pauses++, batch: 2 });
    expect(pauses).toBeGreaterThan(3);

    const s = suggestionsFor(report, "/conf/wms/customers/fmi/products/temp/p2.json");
    const variant = s.find((x) => x.kind === "variant-of")!;
    expect(variant.message).toBe(
      "This product differs from `wms/customers/fmi/products/temp/p1.json` only in `title`, `producer` — add it as a variant there instead",
    );
    expect(variant.target).toMatchObject({ product: "/conf/wms/customers/fmi/products/temp/p1.json" });
    expect(s.filter((x) => x.kind === "use-include").map((x) => x.target)).toEqual([
      { path: ["views", 0, "layers", 0, "isobands"], include: "/conf/wms/resources/layers/iso/temp.json" },
      { path: ["views", 0, "layers", 1], include: "/conf/wms/customers/fmi/layers/map.json" },
    ]);
    const use = s.find((x) => x.kind === "use-include" && x.target.include.endsWith("map.json"))!;
    expect(use.message).toBe(
      "This block is identical to `wms/customers/fmi/layers/map.json` (used by 0 products) — use `json:` instead",
    );
    expect(use.target).toMatchObject({ path: ["views", 0, "layers", 1], include: "/conf/wms/customers/fmi/layers/map.json" });
    expect(use.savingLines).toBeGreaterThan(0);
    // sorted by savings
    expect([...s].sort((a, b) => b.savingLines - a.savingLines)).toEqual(s);

    // p1 is offered as a variant of p2
    expect(suggestionsFor(report, "/conf/wms/customers/fmi/products/temp/p1.json").find((x) => x.kind === "variant-of")!.message).toMatch(/differs from `wms\/customers\/fmi\/products\/temp\/p2\.json`/);
    // q (customer "other"): no variant group; fmi's map.json is not offered across customers, the
    // shared resources/ copy of the isobands is
    expect(suggestionsFor(report, "/conf/wms/customers/other/products/q.json").map((x) => [x.kind, x.target])).toEqual([
      ["use-include", { path: ["views", 0, "layers", 0, "isobands"], include: "/conf/wms/resources/layers/iso/temp.json" }],
    ]);
    expect(suggestionsFor(report, "/conf/nope.json")).toEqual([]);

    const ranked = rankSavings(report);
    expect(ranked.length).toBe(report.files.length + report.blocks.length + report.variants.length);
    for (let i = 1; i < ranked.length; i++) expect(ranked[i - 1].savingLines).toBeGreaterThanOrEqual(ranked[i].savingLines);
  });
});
