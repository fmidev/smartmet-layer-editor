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
    const blocks = findRepeatedBlocks(products, { includes, checkout: co });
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
    // views of p1, hasvariants and q are equal, but they name a css file, which resolves per
    // customer: two fmi files are not enough
    const containers = ["views", "views/0", "views/0/layers", "views/0/layers/0"];
    expect(blocks.some((b) => containers.includes(b.occurrences[0].path.join("/")))).toBe(false);
    // the projection object is repeated in 6 files (not far's)
    const proj = blocks.find((b) => b.occurrences[0].path.join("/") === "projection")!;
    expect(proj.occurrences).toHaveLength(6);

    // below minCount nothing is reported
    expect(findRepeatedBlocks(products, { includes, checkout: co, minCount: 8 })).toEqual([]);
    // without a checkout no include can be verified as reachable
    expect(findRepeatedBlocks(products, { includes }).some((b) => b.existingInclude !== undefined)).toBe(false);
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

  it("variant groups: no untitled products, qid-needing and blocked groups ranked last with reasons (R9)", () => {
    const layer = (producer: string, extra: object = {}) => ({ layer_type: "isoband", producer, parameter: "T", ...extra });
    const prod = (title: string | undefined, l: object, extra: object = {}) => ({ ...(title !== undefined ? { title } : {}), views: [{ layers: [l] }], ...extra });
    const { fs } = fixture({
      // a qid on the layer: mergeable
      "wms/customers/c/products/ok/a1.json": prod("A1", layer("e", { qid: "t" })),
      "wms/customers/c/products/ok/a2.json": prod("A2", layer("h", { qid: "t" })),
      // no qid: a merge adds one
      "wms/customers/c/products/qid/b1.json": prod("B1", layer("e"), { x: 1 }),
      "wms/customers/c/products/qid/b2.json": prod("B2", layer("h"), { x: 1 }),
      // a difference inside a top-level array of arrays: blocked
      "wms/customers/c/products/blocked/c1.json": prod("C1", layer("e"), { s: [["a"]] }),
      "wms/customers/c/products/blocked/c2.json": prod("C2", layer("e"), { s: [["b"]] }),
      // no title: never a candidate
      "wms/customers/c/products/legend/d1.json": prod(undefined, layer("e"), { y: 1 }),
      "wms/customers/c/products/legend/d2.json": prod(undefined, layer("h"), { y: 1 }),
    });
    const co = openCheckout(fs, "/conf");
    const groups = findVariantGroups(readProducts(co, listProducts(co, "wms")));
    expect(groups.map((g) => [g.products.map((f) => f.split("/").pop()), g.addsQids, g.blockers.length])).toEqual([
      [["a1.json", "a2.json"], 0, 0],
      [["b1.json", "b2.json"], 1, 0],
      [["c1.json", "c2.json"], 0, 1],
    ]);
    expect(groups[2].blockers[0]).toMatch(/top-level array/);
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
      // fmi's own iso/temp.json shadows the shared copy for "iso/temp.json"; resources/ + "/layers/..." reaches it
      { path: ["views", 0, "layers", 0, "isobands"], include: "/conf/wms/resources/layers/iso/temp.json", name: "layers/iso/temp.json" },
      { path: ["views", 0, "layers", 1], include: "/conf/wms/customers/fmi/layers/map.json", name: "map.json" },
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
      ["use-include", { path: ["views", 0, "layers", 0, "isobands"], include: "/conf/wms/resources/layers/iso/temp.json", name: "layers/iso/temp.json" }],
    ]);
    expect(suggestionsFor(report, "/conf/nope.json")).toEqual([]);

    const ranked = rankSavings(report);
    expect(ranked.length).toBe(report.files.length + report.blocks.length + report.variants.length);
    for (let i = 1; i < ranked.length; i++) expect(ranked[i - 1].savingLines).toBeGreaterThanOrEqual(ranked[i].savingLines);
  });
});

describe("context-dependent blocks", () => {
  const LEGEND = (extra: object) => ({ layer_type: "legend", x: 10, y: 20, dx: 30, dy: 40, attributes: { "font-size": "12px", fill: "black" }, ...extra });
  // the second layer differs per product, so the legend layer itself is the repeated block
  let serial = 0;
  const product = (block: object) => ({ views: [{ layers: [block, { layer_type: "map", parameter: `P${serial++}` }] }] });

  it("blocks with a ref: string are never reported", () => {
    const files: Record<string, object> = {};
    for (const n of ["a", "b", "c"]) files[`wms/customers/fmi/products/${n}.json`] = product(LEGEND({ isobands: "ref:refs.isobands" }));
    const co = openCheckout(fixture(files).fs, "/conf");
    const blocks = findRepeatedBlocks(readProducts(co), { checkout: co });
    expect(blocks.filter((b) => b.occurrences[0].path.length === 4)).toEqual([]);
    // the attributes inside it carry no ref: and form a block only when they span 3 lines: none here
    expect(blocks.flatMap((b) => b.occurrences).some((o) => o.path.join("/").startsWith("views/0/layers/0"))).toBe(false);
  });

  it("blocks with json: or file names group per customer", () => {
    const files: Record<string, object> = {};
    for (const n of ["a", "b"]) files[`wms/customers/fmi/products/${n}.json`] = product(LEGEND({ isobands: "json:iso/temp.json" }));
    files["wms/customers/other/products/c.json"] = product(LEGEND({ isobands: "json:iso/temp.json" }));
    for (const n of ["a", "b"]) files[`wms/customers/fmi/products/css-${n}.json`] = product(LEGEND({ css: "legend.css" }));
    files["wms/customers/other/products/css-c.json"] = product(LEGEND({ css: "legend.css" }));
    // without a reference the same three customers' blocks do group
    for (const n of ["a", "b"]) files[`wms/customers/fmi/products/plain-${n}.json`] = product(LEGEND({ plain: true }));
    files["wms/customers/other/products/plain-c.json"] = product(LEGEND({ plain: true }));
    const co = openCheckout(fixture(files).fs, "/conf");
    const blocks = findRepeatedBlocks(readProducts(co), { checkout: co });
    expect(blocks.map((b) => b.occurrences.map((o) => o.file.replace(/.*\/products\//, "")))).toEqual([["plain-a.json", "plain-b.json", "plain-c.json"]]);
    // a third fmi product makes the json: block a group of fmi's only
    files["wms/customers/fmi/products/d.json"] = product(LEGEND({ isobands: "json:iso/temp.json" }));
    const co2 = openCheckout(fixture(files).fs, "/conf");
    const iso = findRepeatedBlocks(readProducts(co2), { checkout: co2 }).find((b) => b.text.includes("json:"))!;
    expect(iso.occurrences.map((o) => o.file.replace(/.*\/products\//, ""))).toEqual(["a.json", "b.json", "d.json"]);
  });

  it("an include is offered only by a name that resolves to it", () => {
    const block = LEGEND({ plain: true });
    const files: Record<string, object | string> = {};
    for (const n of ["a", "b", "c"]) files[`wms/customers/fmi/products/${n}.json`] = product(block);
    files["wms/resources/layers/legend.json"] = block;
    // other's own legend.json (different) shadows "legend.json"; "layers/legend.json" still reaches the shared one
    files["wms/customers/other/products/o.json"] = product(block);
    files["wms/customers/other/layers/legend.json"] = { different: true };
    // only another customer has the block as a file: never offered to fmi, so no existingInclude
    files["wms/customers/third/layers/only.json"] = { x: 1, y: [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20, 21, 22, 23, 24, 25, 26, 27, 28, 29, 30] };
    const co = openCheckout(fixture(files).fs, "/conf");
    const products = readProducts(co);
    const includes = readIncludeFiles(co);
    const blocks = findRepeatedBlocks(products, { checkout: co, includes });
    expect(blocks).toHaveLength(1);
    expect(blocks[0].existingInclude).toBe("/conf/wms/resources/layers/legend.json");

    const idx = { duplicates: () => [], hash: () => undefined, usedBy: () => [] };
    return analyseDuplication(co, idx).then((r) => {
      expect(suggestionsFor(r, "/conf/wms/customers/fmi/products/a.json")[0].target).toMatchObject({ name: "legend.json" });
      expect(suggestionsFor(r, "/conf/wms/customers/other/products/o.json")[0].target).toMatchObject({ name: "layers/legend.json" });
    });
  });

  it("existingInclude only when some occurrence can reach it", () => {
    const block = LEGEND({ plain: true });
    const files: Record<string, object> = {};
    for (const n of ["a", "b", "c"]) files[`wms/customers/fmi/products/${n}.json`] = product(block);
    files["wms/customers/third/layers/legend.json"] = block;
    const co = openCheckout(fixture(files).fs, "/conf");
    const blocks = findRepeatedBlocks(readProducts(co), { checkout: co, includes: readIncludeFiles(co) });
    expect(blocks).toHaveLength(1);
    expect(blocks[0].existingInclude).toBeUndefined();
  });
});
