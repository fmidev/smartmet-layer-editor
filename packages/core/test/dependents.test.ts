import { describe, expect, it } from "vitest";
import { fixture } from "./fixtures.js";
import { openCheckout, type ProductRef } from "../src/tree/tree.js";
import { blockingRefs, layerDependents, productDependents, type LayerOp } from "../src/edit/dependents.js";
import { fromJson } from "../src/resolve/rnode.js";
import type { JsonValue } from "../src/types.js";

const C = "wms/customers/fmi";
const PF = `/conf/${C}/products/p.json`;

function setup(product: object, extra: Record<string, string | object> = {}) {
  const { fs } = fixture({ [`${C}/products/p.json`]: product, ...extra });
  const co = openCheckout(fs, "/conf");
  const p: ProductRef = { root: "wms", customer: "fmi", file: PF, name: "p", layerName: "fmi:p" };
  return { co, p };
}

const L = ["views", 0, "layers"];

describe("layerDependents", () => {
  const masked = {
    views: [
      {
        layers: [
          { tag: "mask", attributes: { id: "labelmask" }, layers: [{ layer_type: "isolabel", attributes: { id: "inner", mask: "url(#inner)" } }] },
          { layer_type: "isoline", attributes: { mask: "url(#labelmask)", "clip-path": "url(#other)" } },
          { layer_type: "isoband", attributes: { filter: "url(#labelmask?x=1)", stroke: "url(#inner)" } },
          { tag: "g", attributes: { id: "other" } },
        ],
      },
    ],
  };

  it("mask id users found", () => {
    const { co, p } = setup(masked);
    const d = productDependents(co, p, [...L, 0], { kind: "delete" });
    expect(d.ids.map((i) => i.id).sort()).toEqual(["inner", "labelmask"]);
    const lm = d.ids.find((i) => i.id === "labelmask")!;
    expect(lm.users).toEqual([
      expect.objectContaining({ path: [...L, 1, "attributes", "mask"], attr: "mask", file: PF }),
      expect.objectContaining({ path: [...L, 2, "attributes", "filter"], attr: "filter", file: PF }),
    ]);
    expect(lm.users[0].offset).toBeTypeOf("number");
    expect(d.ids.find((i) => i.id === "inner")!.users.map((u) => u.attr)).toEqual(["stroke"]);
  });

  it("no false users inside the layer itself", () => {
    const { co, p } = setup(masked);
    const d = productDependents(co, p, [...L, 0], { kind: "delete" });
    // layer 0's own child uses url(#inner): not a dependent
    expect(d.ids.flatMap((i) => i.users).some((u) => u.path.slice(0, 4).join() === [...L, 0].join())).toBe(false);
    // the last layer defines "other", used by layer 1
    const o = productDependents(co, p, [...L, 3], { kind: "delete" });
    expect(o.ids).toEqual([{ id: "other", users: [expect.objectContaining({ attr: "clip-path" })] }]);
    // an id defined only once with no users: listed without users is noise, so left out
    expect(productDependents(co, p, [...L, 1], { kind: "delete" }).ids).toEqual([]);
  });

  it("href users, also of a qid used as an id", () => {
    const { co, p } = setup({
      views: [
        {
          layers: [
            { layer_type: "isoband", isobands: [{ qid: "precipitation_any", lolimit: 0.01 }] },
            { tag: "clipPath", attributes: { id: "clip" }, layers: [{ tag: "use", attributes: { "xlink:href": "#precipitation_any" } }] },
            { tag: "use", attributes: { href: "#clip" } },
          ],
        },
      ],
    });
    const d = productDependents(co, p, [...L, 0], { kind: "delete" });
    expect(d.ids).toEqual([
      { id: "precipitation_any", users: [expect.objectContaining({ attr: "xlink:href", path: [...L, 1, "layers", 0, "attributes", "xlink:href"] })] },
    ]);
    expect(productDependents(co, p, [...L, 1], { kind: "delete" }).ids).toEqual([
      { id: "clip", users: [expect.objectContaining({ attr: "href" })] },
    ]);
  });

  it("users in an included file carry that file", () => {
    const { co, p } = setup(
      { views: [{ layers: [{ tag: "mask", attributes: { id: "m" } }, "json:user.json"] }] },
      { [`${C}/layers/user.json`]: { layer_type: "isoline", attributes: { mask: "url(#m)" } } },
    );
    const d = productDependents(co, p, [...L, 0], { kind: "delete" });
    expect(d.ids[0].users).toEqual([expect.objectContaining({ file: `/conf/${C}/layers/user.json`, path: ["attributes", "mask"] })]);
  });

  const reffed = {
    defs: { styles: { a: "ref:views[0].layers[1].attributes", b: "ref:views[0].layers[2]", c: "ref:views[0].layers[0]" } },
    views: [
      {
        layers: [
          { tag: "g", attributes: { id: "zero" } },
          { tag: "g", attributes: { id: "one", class: "x" } },
          { tag: "g", attributes: { id: "two" } },
        ],
      },
      { layers: [] },
    ],
  };

  it("ref inside/shifted/removed for delete", () => {
    const { co, p } = setup(reffed);
    const d = productDependents(co, p, [...L, 1], { kind: "delete" });
    const eff = Object.fromEntries(d.refs.map((r) => [r.ref, r.effect]));
    expect(eff).toEqual({ "ref:views[0].layers[1].attributes": "inside", "ref:views[0].layers[2]": "shifted" });
    expect(d.refs[0]).toMatchObject({ file: PF, at: ["defs", "styles", "a"] });
    // layer 2 slides into index 1: the ref into the deleted layer would silently copy layer 2's attributes
    expect(blockingRefs(d).map((r) => r.ref).sort()).toEqual(["ref:views[0].layers[1].attributes", "ref:views[0].layers[2]"]);

    // the last layer: its ref just fails (ref-missing), so the delete is allowed
    const last = productDependents(co, p, [...L, 2], { kind: "delete" });
    expect(last.refs.map((r) => [r.ref, r.effect, r.blocks])).toEqual([["ref:views[0].layers[2]", "removed", false]]);
    expect(blockingRefs(last)).toEqual([]);
  });

  it("ref shifted by move and insert", () => {
    const { co, p } = setup(reffed);
    const up: LayerOp = { kind: "move", toParent: L, toIndex: 0 };
    const m = productDependents(co, p, [...L, 2], up);
    expect(m.refs.map((r) => [r.ref, r.effect]).sort()).toEqual([
      ["ref:views[0].layers[0]", "shifted"],
      ["ref:views[0].layers[1].attributes", "shifted"],
      ["ref:views[0].layers[2]", "inside"],
    ]);
    expect(blockingRefs(m)).toHaveLength(3);
    // a no-op move changes nothing
    expect(productDependents(co, p, [...L, 2], { kind: "move", toParent: L, toIndex: 3 }).refs).toEqual([]);
    // moving the last layer to another view: only the ref to it
    const out = productDependents(co, p, [...L, 2], { kind: "move", toParent: ["views", 1, "layers"], toIndex: 0 });
    expect(out.refs.map((r) => r.effect)).toEqual(["inside"]);
    const ins = productDependents(co, p, [...L, 0], { kind: "insert", parent: L, index: 2 });
    expect(ins.refs.map((r) => [r.ref, r.effect])).toEqual([["ref:views[0].layers[2]", "shifted"]]);
    expect(productDependents(co, p, [...L, 0], { kind: "insert", parent: L, index: 3 }).refs).toEqual([]);
  });

  it("refs from an included file, and refs located in the deleted layer are not dependents", () => {
    const { co, p } = setup(
      { views: [{ layers: [{ tag: "g", own: "ref:views[0].layers[1]" }, { tag: "h" }, "json:r.json"] }] },
      { [`${C}/layers/r.json`]: { tag: "x", copy: "ref:views[0].layers[1]" } },
    );
    const d = productDependents(co, p, [...L, 0], { kind: "delete" });
    expect(d.refs).toEqual([expect.objectContaining({ ref: "ref:views[0].layers[1]", effect: "shifted", file: `/conf/${C}/layers/r.json`, at: ["copy"] })]);
  });

  it("qid style and variant users", () => {
    const { co, p } = setup({
      variants: [
        { name: "a", title: "A", "Temp.attributes.class": "x", other: 1 },
        { name: "b", title: "B", "temp.layers": [] },
      ],
      views: [{ layers: [{ qid: "temp", layer_type: "isoband", layers: [{ qid: "inner", layer_type: "isoline" }] }, { qid: "z", layer_type: "map" }] }],
      styles: [{ name: "warm", layers: [{ qid: "temp", css: "x.css" }, { qid: "inner", css: "y.css" }, { qid: "z" }] }],
    });
    const d = productDependents(co, p, [...L, 0], { kind: "delete" });
    expect(d.qidUsers.map(({ qid, kind, where }) => ({ qid, kind, where }))).toEqual([
      { qid: "temp", kind: "style", where: 'style "warm"' },
      { qid: "inner", kind: "style", where: 'style "warm"' },
      { qid: "temp", kind: "variant", where: 'variant "a": Temp.attributes.class' },
      { qid: "temp", kind: "variant", where: 'variant "b": temp.layers' },
    ]);
    expect(d.qidUsers[0]).toMatchObject({ file: PF, at: ["styles", 0, "layers", 0] });
  });

  it("works on given trees (raw and resolved), without a ref source", () => {
    const raw: JsonValue = { a: "ref:views[0].layers[1]", views: [{ layers: [{ attributes: { id: "m" } }, { attributes: { mask: "url(#m)" } }] }] };
    const resolved = fromJson(raw, { file: "/p.json", path: [] });
    const d = layerDependents({ raw, resolved, layerPath: [...L, 0] });
    expect(d.ids).toEqual([{ id: "m", users: [{ path: [...L, 1, "attributes", "mask"], attr: "mask", file: "/p.json" }] }]);
    expect(d.refs).toEqual([{ ref: "ref:views[0].layers[1]", at: ["a"], file: "/p.json", effect: "shifted", blocks: true }]);
  });
});

describe("layerDependents with ref copies", () => {
  it("a ref: copy of the layer does not count as another definition of its ids", () => {
    const { co, p } = setup({
      defs: { copy: "ref:views[0].layers[0]" },
      views: [{ layers: [{ tag: "clipPath", attributes: { id: "c" } }, { attributes: { "clip-path": "url(#c)" } }] }],
    });
    const d = productDependents(co, p, [...L, 0], { kind: "delete" });
    expect(d.ids.map((i) => i.id)).toEqual(["c"]);
    expect(d.refs.map((r) => r.effect)).toEqual(["removed"]);
  });
});

describe("layerDependents: server ids, copies and chained refs", () => {
  it("band ids are <layer qid>.<band qid>; qids the layer type does not write are not ids", () => {
    const { co, p } = setup({
      views: [{ layers: [
        { qid: "t", layer_type: "isoband", isobands: [{ qid: "t1" }] },
        { layer_type: "group", qid: "grp", layers: [] },
        { tag: "use", attributes: { "xlink:href": "#t.t1" } },
        { tag: "use", attributes: { "xlink:href": "#t1" } },
        { tag: "use", attributes: { "xlink:href": "#grp" } },
      ] }],
    });
    expect(productDependents(co, p, [...L, 0]).ids).toEqual([{ id: "t.t1", users: [expect.objectContaining({ path: [...L, 2, "attributes", "xlink:href"] })] }]);
    expect(productDependents(co, p, [...L, 1]).ids).toEqual([]);
  });

  it("users inside a ref: copy of the layer are not dependents", () => {
    const { co, p } = setup({
      defs: { copy: "ref:views[0].layers[0]" },
      views: [{ layers: [{ tag: "mask", attributes: { id: "m" }, layers: [{ attributes: { mask: "url(#m)" } }] }] }],
    });
    expect(productDependents(co, p, [...L, 0]).ids).toEqual([]);
  });

  it("copiedIds: ids from includes and ref: copies, not those a duplicate renames", () => {
    const { co, p } = setup(
      {
        defs: { m: { tag: "mask", attributes: { id: "refd" } } },
        views: [{ layers: [
          { tag: "g", attributes: { id: "own" }, layers: ["json:inc.json", "ref:defs.m"] },
          { qid: "t", layer_type: "isoband", isobands: "json:bands.json" },
          { layer_type: "isoband", isobands: "json:bands.json" },
        ] }],
      },
      { [`${C}/layers/inc.json`]: { tag: "g", attributes: { id: "x" } }, [`${C}/layers/bands.json`]: [{ qid: "b1" }] },
    );
    expect(productDependents(co, p, [...L, 0], { kind: "insert", parent: L, index: 1 }).copiedIds).toEqual([
      expect.objectContaining({ id: "x", file: `/conf/${C}/layers/inc.json`, via: "include" }),
      expect.objectContaining({ id: "refd", file: PF, via: "ref" }),
    ]);
    // the layer qid is in the file and gets renamed: t_copy.b1 is new
    expect(productDependents(co, p, [...L, 1]).copiedIds).toEqual([]);
    expect(productDependents(co, p, [...L, 2]).copiedIds).toEqual([expect.objectContaining({ id: "b1", via: "include" })]);
  });

  it("chained refs: through a ref target, and a ref inside the target", () => {
    const { co, p } = setup({
      defs: { a: "ref:defs.b", b: "ref:views[0].layers[2]", c: "ref:defs.b.attributes", d: "ref:defs.e", e: { x: "ref:views[0].layers[2].attributes" } },
      views: [{ layers: [{ tag: "g" }, { tag: "g" }, { tag: "g", attributes: { id: "two" } }] }],
    });
    const d = productDependents(co, p, [...L, 1]);
    const by = Object.fromEntries(d.refs.map((r) => [r.ref, [r.effect, r.via]]));
    expect(by).toEqual({
      "ref:defs.b": ["shifted", "ref:views[0].layers[2]"],
      "ref:views[0].layers[2]": ["shifted", undefined],
      "ref:defs.b.attributes": ["shifted", "ref:views[0].layers[2]"],
      "ref:defs.e": ["shifted", "ref:views[0].layers[2].attributes"],
      "ref:views[0].layers[2].attributes": ["shifted", undefined],
    });
    expect(d.refs.every((r) => r.blocks)).toBe(true);
  });
});

describe("layerDependents: numbered and generated ids", () => {
  it("users of a styled map's <qid>N ids and of generated isoline ids", () => {
    const { co, p } = setup({
      views: [{ layers: [
        { layer_type: "map", qid: "areas", styles: { field: "name" } },
        { layer_type: "isoline", qid: "g", isolines: { startvalue: 0, endvalue: 10, interval: 10 } },
        { tag: "use", attributes: { "xlink:href": "#areas3" } },
        { tag: "use", attributes: { "xlink:href": "#g.isoline_10" } },
      ] }],
    });
    expect(productDependents(co, p, [...L, 0]).ids).toEqual([{ id: "areas3", users: [expect.objectContaining({ attr: "xlink:href" })] }]);
    expect(productDependents(co, p, [...L, 1]).ids.map((i) => i.id)).toEqual(["g.isoline_10"]);
  });
});
