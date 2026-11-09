import * as nodeFsApi from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { describe, expect, it } from "vitest";
import { fixture } from "./fixtures.js";
import { memFs } from "../src/fs.js";
import { nodeFs } from "../src/node.js";
import { openCheckout, symlinksUnder, type Checkout } from "../src/tree/tree.js";
import { buildUsageIndex } from "../src/usage/usage.js";
import { analyseDuplication, findDuplicateFiles } from "../src/refactor/duplicates.js";
import { buildCheckoutIndex } from "../src/index/checkout-index.js";
import {
  planConsolidate,
  planExtractInclude,
  planMergeIntoVariants,
  planUseInclude,
  type PlanResult,
  type RefactorPlan,
} from "../src/refactor/actions.js";
import { overlayFs, planFiles, probeIndex, proveEquivalent } from "../src/refactor/proof.js";

const C = "/conf";
const FMI = `${C}/wms/customers/fmi`;
const ISO = [
  { qid: "b1", hilimit: 0, attributes: { class: "cold" } },
  { qid: "b2", lolimit: 0, hilimit: 10, attributes: { class: "mild" } },
  { qid: "b3", lolimit: 10, attributes: { class: "warm" } },
];
const CSS = ".cold { fill: #0000ff; }\n.warm { fill: #ff0000; }\n";
const ISO_NOQ = ISO.map(({ qid: _q, ...b }) => b);
const SHARED = { layer_type: "map", map: { lines: true, borders: true }, attributes: { stroke: "#000", "stroke-width": "0.5px" } };

function wmsProduct(title: string, producer: string, parameter: string, extra: object = {}, layer: object = {}) {
  return {
    title,
    abstract: "Forecast",
    projection: { crs: "EPSG:3067", xsize: 500, ysize: 500, bbox: [-100000, 6500000, 900000, 7800000] },
    views: [
      {
        layers: [{ qid: "t", layer_type: "isoband", producer, parameter, isobands: "json:iso/temp.json", css: "temp.css", ...layer }, SHARED],
      },
    ],
    ...extra,
  };
}

function base(extra: Record<string, string | object> = {}): Checkout {
  const { fs } = fixture({
    "wms/customers/fmi/layers/temp.css": CSS,
    "wms/customers/fmi/layers/iso/temp.json": ISO,
    "wms/customers/fmi/layers/map.json": SHARED,
    ...extra,
  });
  return openCheckout(fs, C);
}

const must = (r: PlanResult): RefactorPlan => {
  if (!r.ok) throw new Error(`refused: ${r.reason}`);
  return r.plan;
};

describe("planUseInclude", () => {
  it("use include replaces block and proves", () => {
    const co = base({ "wms/customers/fmi/products/a.json": wmsProduct("A", "ecmwf", "Temperature") });
    const file = `${FMI}/products/a.json`;
    const plan = must(planUseInclude(co, { file, path: ["views", 0, "layers", 1] }, `${FMI}/layers/map.json`));
    expect(plan.kind).toBe("use-include");
    expect(plan.edits).toEqual([{ file, json: [{ op: "set", path: ["views", 0, "layers", 1], value: "json:map.json" }] }]);
    expect(plan.creates).toEqual([]);
    expect(plan.deletes).toEqual([]);
    expect(plan.affected).toEqual([file]);
    const text = planFiles(co.fs, plan);
    expect(text.ok && text.files.get(file)).toContain('"json:map.json"');
    const proof = proveEquivalent(co, plan);
    expect(proof).toEqual({ ok: true, checked: 1, differences: [] });
  });

  it("refuses an include whose value differs from the block", () => {
    const co = base({ "wms/customers/fmi/products/a.json": wmsProduct("A", "ecmwf", "Temperature") });
    const r = planUseInclude(co, { file: `${FMI}/products/a.json`, path: ["views", 0, "layers", 0] }, `${FMI}/layers/map.json`);
    expect(r.ok).toBe(false);
  });

  it("uses the shortest name that resolves to the include from the product", () => {
    // a same-named file in the customer's layers shadows resources/layers/map.json for "map.json"
    const co = base({
      "wms/resources/layers/shared/map.json": SHARED,
      "wms/customers/fmi/layers/shared/map.json": { other: true },
      "wms/customers/fmi/products/a.json": wmsProduct("A", "ecmwf", "Temperature"),
    });
    const plan = must(planUseInclude(co, { file: `${FMI}/products/a.json`, path: ["views", 0, "layers", 1] }, `${C}/wms/resources/layers/shared/map.json`));
    expect(plan.edits[0].json![0]).toMatchObject({ value: "json:/shared/map.json" });
    expect(proveEquivalent(co, plan).ok).toBe(true);
  });
});

describe("planExtractInclude", () => {
  it("extract include", () => {
    const co = base({
      "wms/customers/fmi/products/a.json": wmsProduct("A", "ecmwf", "Temperature"),
      "wms/customers/fmi/products/b.json": wmsProduct("B", "ecmwf", "DewPoint"),
      "wms/customers/fmi/products/sub/c.json": wmsProduct("C", "hirlam", "Temperature"),
    });
    const files = ["a.json", "b.json", "sub/c.json"].map((f) => `${FMI}/products/${f}`);
    const occ = files.map((file) => ({ file, path: ["projection"] }));
    const newFile = `${FMI}/layers/projections/finland.json`;
    const plan = must(planExtractInclude(co, occ, newFile));
    expect(plan.kind).toBe("extract-include");
    expect(plan.creates).toEqual([
      { file: newFile, text: JSON.stringify(wmsProduct("", "", "").projection, null, 2) + "\n" },
    ]);
    expect(plan.edits.map((e) => e.file)).toEqual(files);
    for (const e of plan.edits) expect(e.json).toEqual([{ op: "set", path: ["projection"], value: "json:projections/finland.json" }]);
    expect(plan.affected).toEqual(files);
    expect(proveEquivalent(co, plan)).toEqual({ ok: true, checked: 3, differences: [] });
  });

  it("keeps the block's comments, dedented", () => {
    const text = `{
  "title": "A",
  "views": [
    {
      "layers": [
        {
          // the map
          "layer_type": "map",
          "map": { "lines": true }
        }
      ]
    }
  ]
}
`;
    const co = base({ "wms/customers/fmi/products/a.json": text, "wms/customers/fmi/products/b.json": text });
    const occ = ["a", "b"].map((f) => ({ file: `${FMI}/products/${f}.json`, path: ["views", 0, "layers", 0] }));
    const plan = must(planExtractInclude(co, occ, `${FMI}/layers/map2.json`));
    expect(plan.creates[0].text).toBe(`{
  // the map
  "layer_type": "map",
  "map": { "lines": true }
}
`);
    expect(proveEquivalent(co, plan).ok).toBe(true);
  });

  it("refuses an existing file, differing blocks and an unreachable place", () => {
    const co = base({
      "wms/customers/fmi/products/a.json": wmsProduct("A", "ecmwf", "Temperature"),
      "wms/customers/fmi/products/b.json": wmsProduct("B", "ecmwf", "DewPoint"),
      "wms/customers/other/products/q.json": wmsProduct("Q", "ecmwf", "Temperature"),
    });
    const a = { file: `${FMI}/products/a.json`, path: ["projection"] };
    const b = { file: `${FMI}/products/b.json`, path: ["projection"] };
    const q = { file: `${C}/wms/customers/other/products/q.json`, path: ["projection"] };
    expect(planExtractInclude(co, [a, b], `${FMI}/layers/map.json`).ok).toBe(false);
    expect(planExtractInclude(co, [a, { ...b, path: ["views", 0, "layers", 0] }], `${FMI}/layers/x.json`).ok).toBe(false);
    expect(planExtractInclude(co, [a, q], `${FMI}/layers/x.json`).ok).toBe(false);
    const shared = must(planExtractInclude(co, [a, q], `${C}/wms/resources/layers/x.json`));
    expect(shared.edits.flatMap((e) => e.json)).toEqual([
      { op: "set", path: ["projection"], value: "json:x.json" },
      { op: "set", path: ["projection"], value: "json:x.json" },
    ]);
    expect(proveEquivalent(co, shared).ok).toBe(true);
  });
});

describe("planConsolidate", () => {
  it("consolidate prefers resources and repoints", async () => {
    const co = base({
      "wms/customers/fmi/layers/iso/temp-copy.json": ISO,
      "wms/customers/other/layers/iso/temp.json": ISO,
      "wms/resources/layers/iso/temp.json": ISO,
      // an include file referring to a copy: repointed in the include
      "wms/customers/fmi/layers/layer.json": { layer_type: "isoband", isobands: "json:iso/temp-copy.json" },
      "wms/customers/fmi/products/a.json": wmsProduct("A", "ecmwf", "Temperature"),
      "wms/customers/fmi/products/b.json": wmsProduct("B", "ecmwf", "Temperature", {}, { isobands: "json:iso/temp-copy.json" }),
      "wms/customers/fmi/products/c.json": { title: "C", views: [{ layers: ["json:layer.json"] }] },
      "wms/customers/other/products/q.json": wmsProduct("Q", "ecmwf", "Temperature", {}, { css: "/resources/style.css" }),
      "wms/resources/style.css": CSS,
    });
    const groups = findDuplicateFiles(co, buildUsageIndex(co));
    const iso = groups.find((g) => g.files.some((f) => f.endsWith("iso/temp.json")))!;
    expect(iso.keep).toBe(`${C}/wms/resources/layers/iso/temp.json`);
    const plan = must(planConsolidate(co, iso));
    expect(must(planConsolidate(co, iso, { probes: await probeIndex(co) }))).toEqual(plan);
    expect(plan.kind).toBe("consolidate");
    expect([...plan.deletes].sort()).toEqual(
      [`${FMI}/layers/iso/temp-copy.json`, `${FMI}/layers/iso/temp.json`, `${C}/wms/customers/other/layers/iso/temp.json`].sort(),
    );
    // "iso/temp.json" now falls through to resources/layers: unchanged; temp-copy is repointed
    expect(plan.edits).toEqual([
      { file: `${FMI}/layers/layer.json`, json: [{ op: "set", path: ["isobands"], value: "json:iso/temp.json" }] },
      { file: `${FMI}/products/b.json`, json: [{ op: "set", path: ["views", 0, "layers", 0, "isobands"], value: "json:iso/temp.json" }] },
    ]);
    expect([...plan.affected].sort()).toEqual(["a", "b", "c"].map((p) => `${FMI}/products/${p}.json`).concat(`${C}/wms/customers/other/products/q.json`).sort());
    expect(proveEquivalent(co, plan)).toMatchObject({ ok: true, checked: 4, differences: [] });

    // CSS: the copy under resources/ is kept; fmi's css "temp.css" is repointed
    const css = groups.find((g) => g.files[0].endsWith(".css"))!;
    expect(css.keep).toBe(`${C}/wms/resources/style.css`);
    const cssPlan = must(planConsolidate(co, css));
    expect(cssPlan.deletes).toEqual([`${FMI}/layers/temp.css`]);
    expect(cssPlan.edits.map((e) => [e.file, e.json])).toEqual(
      ["a", "b"].map((p) => [`${FMI}/products/${p}.json`, [{ op: "set", path: ["views", 0, "layers", 0, "css"], value: "style.css" }]]),
    );
    expect(proveEquivalent(co, cssPlan).ok).toBe(true);
  });

  it("refuses files that are not identical", () => {
    const co = base({ "wms/customers/fmi/layers/iso/other.json": [1] });
    const r = planConsolidate(co, { files: [`${FMI}/layers/iso/temp.json`, `${FMI}/layers/iso/other.json`], keep: `${FMI}/layers/iso/temp.json` });
    expect(r.ok).toBe(false);
  });
});

describe("planMergeIntoVariants", () => {
  const group = (co: Checkout, names: string[]) => ({ products: names.map((n) => `${FMI}/products/temp/${n}.json`) });

  it("merge into variants proves equal", () => {
    const co = base({
      "wms/customers/fmi/layers/iso/dew.json": ISO.slice(0, 2),
      "wms/customers/fmi/products/temp/p1.json": wmsProduct("P1", "ecmwf", "Temperature"),
      "wms/customers/fmi/products/temp/p2.json": wmsProduct("P2", "hirlam", "Temperature", { abstract: "Analysis" }),
      "wms/customers/fmi/products/temp/p3.json": wmsProduct("P3", "ecmwf", "DewPoint", {}, { isobands: "json:iso/dew.json" }),
      "wms/customers/fmi/products/temp/pp.json": wmsProduct("P4", "ecmwf", "Temperature", { projection: { crs: "EPSG:3067", xsize: 600, ysize: 500, bbox: [-100000, 6500000, 900000, 7800000] } }),
    });
    const g = group(co, ["p1", "p2", "p3", "pp"]);
    const plan = must(planMergeIntoVariants(co, g));
    expect(plan.kind).toBe("merge-variants");
    const newFile = `${FMI}/products/temp/p-variants.json`;
    expect(plan.creates.map((c) => c.file)).toEqual([newFile]);
    expect(plan.deletes).toEqual(g.products);
    expect(plan.affected).toEqual([...g.products, newFile]);
    const merged = JSON.parse(plan.creates[0].text);
    expect(merged.variants).toEqual([
      { name: "fmi:temp:p1", title: "P1", abstract: "Forecast", "projection.xsize": 500, "t.isobands": "json:iso/temp.json", "t.parameter": "Temperature", "t.producer": "ecmwf" },
      { name: "fmi:temp:p2", title: "P2", abstract: "Analysis", "projection.xsize": 500, "t.isobands": "json:iso/temp.json", "t.parameter": "Temperature", "t.producer": "hirlam" },
      { name: "fmi:temp:p3", title: "P3", abstract: "Forecast", "projection.xsize": 500, "t.isobands": "json:iso/dew.json", "t.parameter": "DewPoint", "t.producer": "ecmwf" },
      { name: "fmi:temp:pp", title: "P4", abstract: "Forecast", "projection.xsize": 600, "t.isobands": "json:iso/temp.json", "t.parameter": "Temperature", "t.producer": "ecmwf" },
    ]);
    // the rest of the file is the first product as written
    expect({ ...merged, variants: undefined }).toEqual({ ...wmsProduct("P1", "ecmwf", "Temperature"), variants: undefined });
    expect(proveEquivalent(co, plan)).toEqual({ ok: true, checked: 4, differences: [] });
  });

  it("overrides the whole array member below the qid for a difference inside an array (R6)", () => {
    const co = base({
      "wms/customers/fmi/products/temp/a1.json": wmsProduct("A1", "ecmwf", "T", {}, { isobands: ISO_NOQ }),
      "wms/customers/fmi/products/temp/a2.json": wmsProduct("A2", "ecmwf", "T", {}, { isobands: [ISO_NOQ[0], ISO_NOQ[1], { ...ISO_NOQ[2], lolimit: 20 }] }),
      // an existing file of the default name: the next free one is taken
      "wms/customers/fmi/products/temp/a-variants.json": wmsProduct("X", "x", "x"),
    });
    const plan = must(planMergeIntoVariants(co, group(co, ["a1", "a2"])));
    expect(plan.creates[0].file).toBe(`${FMI}/products/temp/a-variants-2.json`);
    const merged = JSON.parse(plan.creates[0].text);
    expect(merged.variants.map((v: Record<string, unknown>) => Object.keys(v))).toEqual([
      ["name", "title", "abstract", "t.isobands"],
      ["name", "title", "abstract", "t.isobands"],
    ]);
    expect(merged.variants[1]["t.isobands"][2].lolimit).toBe(20);
    expect(proveEquivalent(co, plan).ok).toBe(true);
  });

  it("adds a qid where needed (the proof shows the change in the output)", () => {
    const co = base({
      "wms/customers/fmi/products/temp/m1.json": wmsProduct("M1", "e", "T", {}, { qid: undefined }),
      "wms/customers/fmi/products/temp/m2.json": wmsProduct("M2", "h", "T", {}, { qid: undefined }),
    });
    const plan = must(planMergeIntoVariants(co, group(co, ["m1", "m2"])));
    const merged = JSON.parse(plan.creates[0].text);
    expect(merged.views[0].layers[0].qid).toBe("isoband_t");
    expect(merged.variants[0]).toMatchObject({ "isoband_t.producer": "e" });
    const proof = proveEquivalent(co, plan);
    expect(proof.ok).toBe(false);
    expect(proof.differences.map((d) => [d.variant, d.what])).toEqual([
      ["fmi:temp:m1", "stage4"],
      ["fmi:temp:m2", "stage4"],
    ]);
    expect(proof.differences[0].detail).toContain("qid");
  });

  it("merge refused for array difference", () => {
    // a difference inside a top-level array of arrays: no layer object to address it from
    const co = base({
      "wms/customers/fmi/products/temp/s1.json": wmsProduct("S1", "e", "T", { styles: [["a", "b"]] }),
      "wms/customers/fmi/products/temp/s2.json": wmsProduct("S2", "e", "T", { styles: [["a", "c"]] }),
    });
    const r = planMergeIntoVariants(co, group(co, ["s1", "s2"]));
    expect(r.ok).toBe(false);
    expect(!r.ok && r.reason).toMatch(/array/);
  });

  it("overrides a top-level array of scalars whole (R7)", () => {
    const co = base({
      "wms/customers/fmi/products/temp/k1.json": wmsProduct("K1", "e", "T", { keyword: ["fmi", "temperature"] }),
      "wms/customers/fmi/products/temp/k2.json": wmsProduct("K2", "e", "T", { keyword: ["fmi", "dewpoint"] }),
    });
    const plan = must(planMergeIntoVariants(co, group(co, ["k1", "k2"])));
    const merged = JSON.parse(plan.creates[0].text);
    expect(merged.variants.map((v: Record<string, unknown>) => v.keyword)).toEqual([
      ["fmi", "temperature"],
      ["fmi", "dewpoint"],
    ]);
    expect(proveEquivalent(co, plan)).toMatchObject({ ok: true, checked: 2 });
  });

  it("refuses products of other customers, other roots or with variants", () => {
    const co = base({
      "wms/customers/fmi/products/temp/v1.json": wmsProduct("V1", "e", "T"),
      "wms/customers/other/products/v2.json": wmsProduct("V2", "h", "T"),
      "wms/customers/fmi/products/temp/v3.json": wmsProduct("V3", "h", "T", { variants: [{ name: "x", title: "X" }] }),
    });
    expect(planMergeIntoVariants(co, { products: [`${FMI}/products/temp/v1.json`, `${C}/wms/customers/other/products/v2.json`] }).ok).toBe(false);
    expect(planMergeIntoVariants(co, group(co, ["v1", "v3"])).ok).toBe(false);
  });
});

describe("proveEquivalent", () => {
  it("proof fails on changed title", () => {
    const co = base({
      "wms/customers/fmi/products/temp/p1.json": wmsProduct("P1", "ecmwf", "Temperature"),
      "wms/customers/fmi/products/temp/p2.json": wmsProduct("P2", "hirlam", "Temperature"),
    });
    const plan = must(planMergeIntoVariants(co, { products: [`${FMI}/products/temp/p1.json`, `${FMI}/products/temp/p2.json`] }));
    const tampered: RefactorPlan = { ...plan, creates: plan.creates.map((c) => ({ ...c, text: c.text.replace('"title": "P2"', '"title": "P2 changed"') })) };
    const proof = proveEquivalent(co, tampered);
    expect(proof.ok).toBe(false);
    expect(proof.checked).toBe(2);
    expect(proof.differences.map((d) => [d.product, d.variant, d.what])).toEqual([
      [`${FMI}/products/temp/p2.json`, "fmi:temp:p2", "title"],
      [`${FMI}/products/temp/p2.json`, "fmi:temp:p2", "stage4"],
    ]);

    // a lost layer and a changed setting in another plan
    const use = must(planUseInclude(co, { file: `${FMI}/products/temp/p1.json`, path: ["views", 0, "layers", 1] }, `${FMI}/layers/map.json`));
    const broken: RefactorPlan = { ...use, edits: [{ file: use.edits[0].file, json: [{ op: "set", path: ["views", 0, "layers", 1], value: "json:iso/temp.json" }] }] };
    expect(proveEquivalent(co, broken).differences.map((d) => d.what)).toEqual(["stage4"]);
    const dropped: RefactorPlan = { ...plan, creates: plan.creates.map((c) => ({ ...c, text: c.text.replace('"name": "fmi:temp:p2"', '"name": "fmi:temp:p2b"') })) };
    expect(proveEquivalent(co, dropped).differences.map((d) => [d.variant, d.what])).toEqual([
      ["fmi:temp:p2", "name"],
      ["fmi:temp:p2b", "name"],
    ]);
  });

  it("overlay never touches disk", () => {
    const dir = nodeFsApi.mkdtempSync(path.join(os.tmpdir(), "slayer-refactor-"));
    try {
      const files: Record<string, string> = {
        "wms/customers/fmi/layers/temp.css": CSS,
        "wms/customers/fmi/layers/iso/temp.json": JSON.stringify(ISO, null, 2),
        "wms/customers/fmi/layers/map.json": JSON.stringify(SHARED, null, 2),
        "wms/customers/fmi/products/temp/p1.json": JSON.stringify(wmsProduct("P1", "ecmwf", "Temperature"), null, 2),
        "wms/customers/fmi/products/temp/p2.json": JSON.stringify(wmsProduct("P2", "hirlam", "Temperature"), null, 2),
      };
      for (const [rel, text] of Object.entries(files)) {
        nodeFsApi.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
        nodeFsApi.writeFileSync(path.join(dir, rel), text);
      }
      const snapshot = () => {
        const out: Record<string, string> = {};
        const walk = (d: string) => {
          for (const e of nodeFsApi.readdirSync(d, { withFileTypes: true })) {
            const p = path.join(d, e.name);
            if (e.isDirectory()) walk(p);
            else out[path.relative(dir, p)] = nodeFsApi.readFileSync(p, "utf8");
          }
        };
        walk(dir);
        return out;
      };
      const before = snapshot();
      const co = openCheckout(nodeFs, dir);
      const products = ["p1", "p2"].map((p) => `${dir}/wms/customers/fmi/products/temp/${p}.json`);
      const merge = must(planMergeIntoVariants(co, { products }));
      expect(proveEquivalent(co, merge).ok).toBe(true);
      const extract = must(planExtractInclude(co, products.map((file) => ({ file, path: ["projection"] })), `${dir}/wms/resources/layers/proj.json`));
      expect(proveEquivalent(co, extract).ok).toBe(true);
      expect(snapshot()).toEqual(before);
    } finally {
      nodeFsApi.rmSync(dir, { recursive: true, force: true });
    }
  });

  it("probe keys and the overlay normalise . and .. segments (json:../x.json)", async () => {
    const dir = nodeFsApi.realpathSync(nodeFsApi.mkdtempSync(path.join(os.tmpdir(), "slayer-refactor-")));
    try {
      const files: Record<string, string> = {
        "wms/customers/fmi/shared/x.json": JSON.stringify(SHARED, null, 2),
        "wms/customers/fmi/products/p.json": JSON.stringify({ title: "P", views: [{ layers: ["json:../shared/x.json"] }] }, null, 2),
        "wms/customers/fmi/products/q.json": JSON.stringify({ title: "Q", views: [{ layers: [SHARED] }] }, null, 2),
      };
      for (const [rel, text] of Object.entries(files)) {
        nodeFsApi.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
        nodeFsApi.writeFileSync(path.join(dir, rel), text);
      }
      const co = openCheckout(nodeFs, dir);
      const x = `${dir}/wms/customers/fmi/shared/x.json`;
      const p = `${dir}/wms/customers/fmi/products/p.json`;
      const probes = await probeIndex(co);
      expect(probes.productsProbing([x])).toEqual([p]);
      // the overlay answers a path with ".." for the canonical changed path
      const o = overlayFs(co.fs, new Map([[x, "{}"]]));
      expect(o.readText(`${dir}/wms/customers/fmi/layers/../shared/x.json`)).toBe("{}");
      expect(o.readText(`${dir}/wms/customers/fmi/./shared/x.json`)).toBe("{}");
      expect(o.isFile(`${dir}/wms/customers/fmi/layers/../shared/x.json`)).toBe(true);
      // a change of the include is seen by the proof through the probe index
      const plan: RefactorPlan = {
        kind: "consolidate",
        title: "t",
        edits: [{ file: x, json: [{ op: "set", path: ["map", "lines"], value: false }] }],
        creates: [],
        deletes: [],
        affected: [],
      };
      const proof = proveEquivalent(co, plan, { probes });
      expect(proof.ok).toBe(false);
      expect(proof.differences.map((d) => d.product)).toEqual([p]);
    } finally {
      nodeFsApi.rmSync(dir, { recursive: true, force: true });
    }
  });

  it("overlay Fs: creates, edits and deletes are seen consistently", () => {
    const fs = memFs({ "/r/a/x.json": "1", "/r/a/y.json": "2", "/r/b.json": "3" });
    const o = overlayFs(fs, new Map([["/r/a/x.json", null], ["/r/b.json", "4"], ["/r/c/d/e.json", "5"]]));
    expect(o.readText("/r/a/x.json")).toBeUndefined();
    expect(o.isFile("/r/a/x.json")).toBe(false);
    expect(o.readText("/r/b.json")).toBe("4");
    expect(o.readText("/r/c/d/e.json")).toBe("5");
    expect(o.isDir("/r/c")).toBe(true);
    expect(o.isDir("/r/c/d/e.json")).toBe(false);
    expect(o.list("/r")).toEqual([
      { name: "a", isDir: true },
      { name: "b.json", isDir: false },
      { name: "c", isDir: true },
    ]);
    expect(o.list("/r/a")).toEqual([{ name: "y.json", isDir: false }]);
    expect(new TextDecoder().decode(o.readBytes!("/r/b.json"))).toBe("4");
    expect(fs.readText("/r/b.json")).toBe("3");
  });

  // Review regressions: the proof derives the products to resolve from the change, not from the
  // planner's `affected`.
  const prod = (t: string, projection: unknown = { crs: "EPSG:3067", xsize: 10, ysize: 10, bbox: [0, 0, 1, 1] }) => ({
    title: t,
    projection,
    views: [{ layers: ["json:shared.json"] }],
  });

  it("consolidate keeps a shared include's target for other customers (C1)", async () => {
    const { fs } = fixture({
      "wms/resources/layers/shared.json": { layer_type: "map", map: "json:x.json" },
      "wms/customers/a/layers/x.json": { lines: true },
      "wms/resources/layers/y.json": { lines: true },
      "wms/customers/b/layers/x.json": { lines: false },
      "wms/customers/a/products/pa.json": prod("A"),
      "wms/customers/b/products/pb.json": prod("B"),
    });
    const co = openCheckout(fs, C);
    const pa = `${C}/wms/customers/a/products/pa.json`;
    const pb = `${C}/wms/customers/b/products/pb.json`;
    const r = planConsolidate(co, { files: [`${C}/wms/customers/a/layers/x.json`, `${C}/wms/resources/layers/y.json`], keep: `${C}/wms/resources/layers/y.json` });
    expect(r.ok).toBe(false);
    expect(!r.ok && r.reason).toMatch(/keeps its target/);
    // the repointing a planner trusting its own `affected` would make: the proof finds pb
    const bad: RefactorPlan = {
      kind: "consolidate",
      title: "bad",
      edits: [{ file: `${C}/wms/resources/layers/shared.json`, json: [{ op: "set", path: ["map"], value: "json:y.json" }] }],
      creates: [],
      deletes: [`${C}/wms/customers/a/layers/x.json`],
      affected: [pa],
    };
    const probes = await probeIndex(co);
    expect(planConsolidate(co, { files: [`${C}/wms/customers/a/layers/x.json`, `${C}/wms/resources/layers/y.json`], keep: `${C}/wms/resources/layers/y.json` }, { probes }).ok).toBe(false);
    expect(probes.productsProbing([`${C}/wms/resources/layers/shared.json`])).toEqual([pa, pb]);
    for (const proof of [proveEquivalent(co, bad), proveEquivalent(co, bad, { probes })]) {
      expect(proof.ok).toBe(false);
      expect(proof.checked).toBe(2);
      expect(proof.differences.map((d) => [d.product, d.what])).toEqual([[pb, "stage4"]]);
    }
  });

  it("a created include that shadows another product's include is refused and fails the proof (C2)", async () => {
    const { fs } = fixture({
      "wms/resources/layers/shared.json": { layer_type: "map", map: { lines: true } },
      "wms/resources/layers/proj.json": { crs: "EPSG:4326", xsize: 5, ysize: 5, bbox: [0, 0, 2, 2] },
      "wms/customers/a/products/p1.json": prod("1"),
      "wms/customers/a/products/p2.json": prod("2"),
      "wms/customers/a/products/p3.json": prod("3", "json:proj.json"),
      "wms/customers/b/products/q.json": prod("Q"),
    });
    const co = openCheckout(fs, C);
    const occ = ["p1", "p2"].map((n) => ({ file: `${C}/wms/customers/a/products/${n}.json`, path: ["projection"] }));
    const r = planExtractInclude(co, occ, `${C}/wms/customers/a/layers/proj.json`);
    expect(r.ok).toBe(false);
    expect(!r.ok && r.reason).toMatch(/shadow/);
    const p3 = `${C}/wms/customers/a/products/p3.json`;
    const ok = must(planExtractInclude(co, occ, `${C}/wms/customers/a/layers/proj-3067.json`));
    const bad: RefactorPlan = {
      ...ok,
      creates: [{ ...ok.creates[0], file: `${C}/wms/customers/a/layers/proj.json` }],
      edits: ok.edits.map((e) => ({ ...e, json: e.json!.map((j) => ({ ...j, value: "json:proj.json" })) })),
    };
    const probes = await probeIndex(co);
    // p3 probed customers/a/layers/proj.json (missing) before finding resources/layers/proj.json
    const touched = probes.productsProbing([`${C}/wms/customers/a/layers/proj.json`]);
    expect(touched).toContain(p3);
    expect(touched).not.toContain(`${C}/wms/customers/b/products/q.json`);
    const proof = proveEquivalent(co, bad, { probes });
    expect(proof.differences.map((d) => [d.product, d.what])).toEqual([[p3, "stage4"]]);
    expect(proveEquivalent(co, ok, { probes })).toMatchObject({ ok: true, checked: 2 });
    // without the index every product of the root is resolved
    expect(proveEquivalent(co, ok)).toMatchObject({ ok: true, checked: 4 });
  });
});

describe("symbolic links below the roots (the proof keys paths lexically)", () => {
  it("are recorded by the probe index and the duplication report", async () => {
    const dir = nodeFsApi.realpathSync(nodeFsApi.mkdtempSync(path.join(os.tmpdir(), "slayer-refactor-")));
    try {
      const product = (inc: string) =>
        JSON.stringify({ title: "T", abstract: "A", projection: { crs: "EPSG:3067", xsize: 10, ysize: 10, bbox: [0, 0, 1, 1] }, views: [{ layers: [{ layer_type: "map", map: `json:${inc}` }] }] });
      for (const [rel, text] of Object.entries({
        "wms/customers/a/products/p.json": product("m1.json"),
        "wms/customers/a/layers/m1.json": '{"lines":true}',
        "wms/customers/a/layers/m2.json": '{"lines":true}',
        "wms/customers/b/products/q.json": product("m1.json"),
        "dali/customers/c/products/r.json": "{}",
      })) {
        nodeFsApi.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
        nodeFsApi.writeFileSync(path.join(dir, rel), text);
      }
      // The final review's repro: customer b's layers are customer a's.
      nodeFsApi.symlinkSync("../a/layers", path.join(dir, "wms/customers/b/layers"));
      nodeFsApi.symlinkSync("r.json", path.join(dir, "dali/customers/c/products/s.json"));
      nodeFsApi.symlinkSync("missing.json", path.join(dir, "dali/customers/c/products/dangling.json"));
      const co = openCheckout(nodeFs, dir);
      const expected = [
        `${dir}/dali/customers/c/products/dangling.json`,
        `${dir}/dali/customers/c/products/s.json`,
        `${dir}/wms/customers/b/layers`,
      ];
      expect(await symlinksUnder(co)).toEqual(expected);
      const probes = await probeIndex(co);
      expect(probes.symlinks).toEqual(expected);
      const report = await analyseDuplication(co, (await buildCheckoutIndex(co)).usage);
      expect(report.symlinks).toEqual(expected);
      // Why they must refuse refactoring: the proof alone would pass a plan that breaks q.json.
      const A = `${dir}/wms/customers/a/layers`;
      const r = planConsolidate(co, { files: [`${A}/m1.json`, `${A}/m2.json`], keep: `${A}/m2.json` }, { probes });
      expect(r.ok).toBe(true);
      if (r.ok) expect(proveEquivalent(co, r.plan, { probes }).ok).toBe(true);
    } finally {
      nodeFsApi.rmSync(dir, { recursive: true, force: true });
    }
  });

  it("none in an ordinary checkout", async () => {
    const co = openCheckout(memFs({ [`${C}/wms/customers/a/products/p.json`]: "{}" }), C);
    expect((await probeIndex(co)).symlinks).toEqual([]);
  });
});
