import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import { fixture } from "./fixtures.js";
import { openCheckout } from "../src/tree/tree.js";
import { buildUsageIndex } from "../src/usage/usage.js";
import { sha256Hex } from "../src/util/sha256.js";

const C = "wms/customers/fmi";
const P = `/conf/${C}/products`;
const L = `/conf/${C}/layers`;

function setup() {
  const { fs } = fixture({
    [`${C}/products/a.json`]: { views: [{ layers: ["json:common.json"] }] },
    [`${C}/products/sub/b.json`]: { views: [{ layers: ["json:common.json", { layer_type: "isoband", css: "temp.css" }] }] },
    [`${C}/products/c.json`]: {
      views: [{ layers: [{ qid: "l1", layer_type: "map" }] }],
      variants: [{ name: "fmi:c1", title: "C1" }, { name: "fmi:c2", title: "C2", "l1.layers": "json:only-variant.json" }],
    },
    [`${C}/products/d.json`]: { views: [{ layers: [{ layer_type: "map", css: "/resources/shared.css" }] }] },
    [`${C}/products/f.json`]: { views: [{ layers: [{ layer_type: "legend", symbols: { symbol: "dot", css: "legend.css" } }] }] },
    [`${C}/layers/legend.css`]: ".l { fill: green; }\n",
    [`${C}/layers/common.json`]: { layer_type: "map", layers: "json:inner.json" },
    [`${C}/layers/inner.json`]: [],
    [`${C}/layers/only-variant.json`]: [],
    [`${C}/layers/temp.css`]: ".a { fill: red; }\n",
    [`${C}/layers/temp-copy.css`]: ".a { fill: red; }\n",
    [`wms/resources/shared.css`]: ".b { fill: blue; }\n",
    [`dali/customers/x/products/e.json`]: { views: [{ layers: ["json:x.json"] }] },
    [`dali/customers/x/layers/x.json`]: { layer_type: "map" },
    [`dali/customers/x/layers/x-copy.json`]: JSON.stringify({ layer_type: "map" }, null, 2) + "\n",
    [`dali/customers/x/layers/other.json`]: "{}\n",
  });
  return buildUsageIndex(openCheckout(fs, "/conf"));
}

const names = (refs: { root: string; name: string }[]) => refs.map((r) => `${r.root}:${r.name}`);

describe("buildUsageIndex", () => {
  const index = setup();

  it("usedBy lists the products that include a file, transitively", () => {
    expect(names(index.usedBy(`${L}/common.json`))).toEqual(["wms:a", "wms:sub/b"]);
    expect(names(index.usedBy(`${L}/inner.json`))).toEqual(["wms:a", "wms:sub/b"]);
    expect(names(index.usedBy(`/conf/dali/customers/x/layers/x.json`))).toEqual(["dali:e"]);
  });

  it("usedBy counts an include of any variant", () => {
    expect(names(index.usedBy(`${L}/only-variant.json`))).toEqual(["wms:c"]);
  });

  it("usedBy lists the products using a CSS file", () => {
    expect(names(index.usedBy(`${L}/temp.css`))).toEqual(["wms:sub/b"]);
    expect(names(index.usedBy(`/conf/wms/resources/shared.css`))).toEqual(["wms:d"]);
    expect(names(index.usedBy(`/conf//wms/resources/shared.css`))).toEqual(["wms:d"]);
    expect(names(index.usedBy(`${L}/legend.css`))).toEqual(["wms:f"]);
  });

  it("usedBy is empty for an unused or unknown file", () => {
    expect(index.usedBy(`${L}/temp-copy.css`)).toEqual([]);
    expect(index.usedBy(`/nowhere.json`)).toEqual([]);
    expect(index.usedBy(`${P}/a.json`)).toEqual([]);
  });

  it("duplicates groups JSON and CSS files with identical bytes", () => {
    expect(index.duplicates()).toEqual([
      ["/conf/dali/customers/x/layers/x-copy.json", "/conf/dali/customers/x/layers/x.json"],
      [`${L}/inner.json`, `${L}/only-variant.json`],
      [`${L}/temp-copy.css`, `${L}/temp.css`],
    ]);
  });

  it("hash is the sha256 of the file", () => {
    expect(index.hash(`${L}/temp.css`)).toBe(createHash("sha256").update(".a { fill: red; }\n").digest("hex"));
    expect(index.hash(`/conf/missing.css`)).toBeUndefined();
  });

  it("hash uses the file bytes", () => {
    const bytes = new Uint8Array([0xef, 0xbb, 0xbf, 0x7b, 0x7d]);
    const { fs } = fixture({ [`${C}/layers/bom.json`]: bytes, [`${C}/layers/bad.json`]: new Uint8Array([0x7b, 0xe4]) });
    const idx = buildUsageIndex(openCheckout(fs, "/conf"));
    expect(idx.hash(`${L}/bom.json`)).toBe(sha256Hex(bytes));
    expect(idx.hash(`${L}/bad.json`)).toBeDefined();
    expect(idx.usedBy(`${L}/bad.json`)).toEqual([]);
  });

  it("a file that is not valid UTF-8 is hashed from its exact bytes", () => {
    const bytes = new Uint8Array([0x2e, 0x61, 0x7b, 0x7d, 0xe4]);
    const { fs } = fixture({ [`${C}/layers/latin1.css`]: bytes });
    expect(buildUsageIndex(openCheckout(fs, "/conf")).hash(`${L}/latin1.css`)).toBe(createHash("sha256").update(bytes).digest("hex"));
  });
});
