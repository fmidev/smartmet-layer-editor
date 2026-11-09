import { describe, expect, it } from "vitest";
import { applyJsonEdits } from "../src/jsondoc/edit.js";
import { addLayer, addQid, deleteLayer, duplicateLayer, moveLayer, suggestQid, type OpResult } from "../src/edit/layers.js";

const apply = (text: string, r: OpResult): any => {
  if (!r.ok) throw new Error(r.reason);
  const a = applyJsonEdits(text, r.edits);
  if (!a.ok) throw new Error(a.reason);
  return { text: a.text, value: JSON.parse(a.text) };
};
const names = (v: any, p: any[] = ["views", 0, "layers"]) => p.reduce((c, s) => c[s], v).map((l: any) => l.n);

const T = `{
  "views": [
    {
      "layers": [
        { "n": "a", "qid": "qa" },
        { "n": "b" },
        { "n": "c", "layers": [ { "n": "c1" }, { "n": "c2" } ] },
        { "n": "d" }
      ]
    }
  ]
}
`;
const L = ["views", 0, "layers"];
const INC = `{ "views": [ { "layers": [ { "n": "a" }, "json:layers/x.json" ] } ] }`;

describe("layer ops", () => {
  it("addLayer inserts, bytes elsewhere intact", () => {
    const r = apply(T, addLayer(T, L, 1, { n: "x" }));
    expect(names(r.value)).toEqual(["a", "x", "b", "c", "d"]);
    expect(r.text.startsWith('{\n  "views": [\n    {\n      "layers": [\n        { "n": "a", "qid": "qa" },\n')).toBe(true);
    expect(r.text).toContain('{ "n": "d" }\n');
    const bad = addLayer(T, L, 9, { n: "x" });
    expect(bad).toMatchObject({ ok: false, code: "invalid-target" });
    expect(addLayer(INC, ["views", 0, "layers", 1, "layers"], 0, { n: "x" })).toMatchObject({ ok: false, code: "not-in-file" });
  });
  it("duplicateLayer copies after original with unique qid", () => {
    let r = apply(T, duplicateLayer(T, [...L, 0]));
    expect(names(r.value)).toEqual(["a", "a", "b", "c", "d"]);
    expect(r.value.views[0].layers[1].qid).toBe("qa_copy");
    r = apply(r.text, duplicateLayer(r.text, [...L, 0]));
    expect(r.value.views[0].layers[1].qid).toBe("qa_copy2");
    expect(duplicateLayer(INC, [...L, 1])).toMatchObject({ ok: false, code: "not-in-file" });
  });
  it("duplicate/move refuse a layer with comments", () => {
    const t = `{ "views": [ { "layers": [ { "n": "a" /* hi */ }, { "n": "b" } ] } ] }`;
    expect(duplicateLayer(t, [...L, 0])).toMatchObject({ ok: false, reason: "This layer contains comments; move it in the file itself" });
    expect(moveLayer(t, [...L, 0], L, 2)).toMatchObject({ ok: false });
    expect(duplicateLayer(t, [...L, 1]).ok).toBe(true);
  });
  it("deleteLayer", () => {
    const r = apply(T, deleteLayer(T, [...L, 1]));
    expect(names(r.value)).toEqual(["a", "c", "d"]);
    expect(deleteLayer(INC, [...L, 1])).toMatchObject({ ok: false, code: "not-in-file" });
    expect(deleteLayer(T, [...L, 7])).toMatchObject({ ok: false, code: "invalid-target", reason: "No layer at this position" });
  });
  it("moveLayer within array, both directions", () => {
    expect(names(apply(T, moveLayer(T, [...L, 0], L, 3)).value)).toEqual(["b", "c", "a", "d"]);
    expect(names(apply(T, moveLayer(T, [...L, 3], L, 0)).value)).toEqual(["d", "a", "b", "c"]);
    expect(names(apply(T, moveLayer(T, [...L, 0], L, 4)).value)).toEqual(["b", "c", "d", "a"]);
    expect(apply(T, moveLayer(T, [...L, 1], L, 2)).text).toBe(T);
  });
  it("moveLayer between arrays, with index shift", () => {
    const g = [...L, 2, "layers"];
    let r = apply(T, moveLayer(T, [...L, 0], g, 1));
    expect(names(r.value, [...L, 1, "layers"])).toEqual(["c1", "a", "c2"]);
    // destination under a later sibling: its index shifts
    expect(names(r.value)).toEqual(["b", "c", "d"]);
    r = apply(T, moveLayer(T, [...L, 2, "layers", 0], L, 0));
    expect(names(r.value)).toEqual(["c1", "a", "b", "c", "d"]);
    expect(names(r.value, [...L, 3, "layers"])).toEqual(["c2"]);
  });
  it("moveLayer refuses into itself or descendant", () => {
    expect(moveLayer(T, [...L, 2], [...L, 2, "layers"], 0)).toMatchObject({ ok: false, code: "invalid-target" });
    expect(moveLayer(INC, [...L, 1], L, 0)).toMatchObject({ ok: false, code: "not-in-file" });
  });
  it("addQid", () => {
    const r = apply(T, addQid(T, [...L, 1], "qb"));
    expect(r.value.views[0].layers[1].qid).toBe("qb");
    expect(addQid(T, [...L, 1], "qa")).toMatchObject({ ok: false, code: "duplicate-qid" });
    expect(addQid(T, [...L, 0], "zz")).toMatchObject({ ok: false });
    expect(addQid(INC, [...L, 1], "q")).toMatchObject({ ok: false, code: "not-in-file" });
  });
  it("suggestQid", () => {
    expect(suggestQid({ layer_type: "wms", parameter: "Temperature-C" }, new Set())).toBe("wms_temperaturec");
    expect(suggestQid({ layer_type: "tag" }, new Set())).toBe("tag");
    expect(suggestQid({ layer_type: "tag" }, new Set(["tag", "tag_2"]))).toBe("tag_3");
  });
});

describe("layer ops edge cases", () => {
  const two = `{ "views": [ { "layers": [ { "n": "a" }, { "n": "b" } ] }, { "layers": [ { "n": "x" } ] } ] }`;
  const V0 = ["views", 0, "layers"];
  const V1 = ["views", 1, "layers"];
  it("moves between views and back", () => {
    const r = apply(two, moveLayer(two, [...V0, 0], V1, 1));
    expect(names(r.value, V0)).toEqual(["b"]);
    expect(names(r.value, V1)).toEqual(["x", "a"]);
    const back = apply(r.text, moveLayer(r.text, [...V1, 1], V0, 0));
    expect(names(back.value, V0)).toEqual(["a", "b"]);
    expect(names(back.value, V1)).toEqual(["x"]);
  });
  it("moving the sole element leaves a valid []", () => {
    const r = apply(two, moveLayer(two, [...V1, 0], V0, 2));
    expect(r.value.views[1].layers).toEqual([]);
    expect(names(r.value, V0)).toEqual(["a", "b", "x"]);
    const g = `{ "views": [ { "layers": [ { "n": "g", "layers": [ { "n": "s" } ] }, { "n": "z" } ] } ] }`;
    const m = apply(g, moveLayer(g, [...V0, 0, "layers", 0], V0, 0));
    expect(m.value.views[0].layers[1].layers).toEqual([]);
    expect(names(m.value)).toEqual(["s", "g", "z"]);
  });
  it("moves the last element of a nested group", () => {
    const r = apply(T, moveLayer(T, [...L, 2, "layers", 1], L, 0));
    expect(names(r.value)).toEqual(["c2", "a", "b", "c", "d"]);
    expect(names(r.value, [...L, 3, "layers"])).toEqual(["c1"]);
  });
  it("deleteLayer of a sole element", () => {
    const t = `{ "views": [ { "layers": [ { "n": "a" } ] } ] }`;
    expect(apply(t, deleteLayer(t, [...V0, 0])).value.views[0].layers).toEqual([]);
  });
  it("moves out of a nested group to an index after the group", () => {
    const r = apply(T, moveLayer(T, [...L, 2, "layers", 0], L, 4));
    expect(names(r.value)).toEqual(["a", "b", "c", "d", "c1"]);
    expect(names(r.value, [...L, 2, "layers"])).toEqual(["c2"]);
  });
  it("duplicate renames all nested qids uniquely", () => {
    const t = `{ "views": [ { "layers": [ { "qid": "g", "layers": [ { "qid": "g_copy" }, { "qid": "h" } ] } ] } ] }`;
    const r = apply(t, duplicateLayer(t, [...V0, 0]));
    const c = r.value.views[0].layers[1];
    expect(c.qid).toBe("g_copy2");
    expect(c.layers.map((l: any) => l.qid)).toEqual(["g_copy_copy", "h_copy"]);
    const all: string[] = [];
    JSON.stringify(r.value, (k, v) => (k === "qid" ? (all.push(v), v) : v));
    expect(new Set(all).size).toBe(all.length);
  });
});

describe("duplicateLayer ids", () => {
  const V0 = ["views", 0, "layers"];
  it("renames copied ids and the references to them inside the copy", () => {
    const t = `{ "views": [ { "layers": [ { "tag": "mask", "attributes": { "id": "m" }, "layers": [ { "attributes": { "id": "m_copy", "mask": "url(#m)", "filter": "url(#outside)" } }, { "tag": "use", "attributes": { "xlink:href": "#m_copy" } } ] }, { "attributes": { "mask": "url(#m)" } } ] } ] }`;
    const r = apply(t, duplicateLayer(t, [...V0, 0]));
    const c = r.value.views[0].layers[1];
    expect(c.attributes.id).toBe("m_copy2");
    expect(c.layers[0].attributes).toEqual({ id: "m_copy_copy", mask: "url(#m_copy2)", filter: "url(#outside)" });
    expect(c.layers[1].attributes["xlink:href"]).toBe("#m_copy_copy");
    // the original and its users are untouched
    expect(r.value.views[0].layers[0].attributes.id).toBe("m");
    expect(r.value.views[0].layers[2].attributes.mask).toBe("url(#m)");
  });
  it("taken names (product-wide qids and ids) are avoided, case-insensitively", () => {
    const t = `{ "views": [ { "layers": [ { "qid": "q", "attributes": { "id": "i" } } ] } ] }`;
    const r = apply(t, duplicateLayer(t, [...V0, 0], ["Q_copy", "i_copy", "i_copy2"]));
    expect(r.value.views[0].layers[1].qid).toBe("q_copy2");
    expect(r.value.views[0].layers[1].attributes.id).toBe("i_copy3");
  });
  it("a qid and an id share one namespace (both become SVG ids)", () => {
    const t = `{ "views": [ { "layers": [ { "qid": "a_copy" }, { "attributes": { "id": "a" } } ] } ] }`;
    expect(apply(t, duplicateLayer(t, [...V0, 1])).value.views[0].layers[2].attributes.id).toBe("a_copy2");
  });
});

describe("duplicateLayer generated band ids", () => {
  const V0 = ["views", 0, "layers"];
  it("refuses a layer without qid whose band ids come from autoqid or an isolines generator", () => {
    const auto = `{ "views": [ { "layers": [ { "layer_type": "isoband", "autoqid": "t_{}_{}", "isobands": [ { "lolimit": 0 } ] } ] } ] }`;
    expect(duplicateLayer(auto, [...V0, 0])).toMatchObject({ ok: false, reason: expect.stringContaining("add a qid to the layer first") });
    const gen = `{ "views": [ { "layers": [ { "layer_type": "group", "layers": [ { "layer_type": "isoline", "isolines": { "startvalue": 0, "endvalue": 10, "interval": 5 } } ] } ] } ] }`;
    expect(duplicateLayer(gen, [...V0, 0])).toMatchObject({ ok: false });
    // with a layer qid the copy's ids are <qid_copy>.<band>: allowed
    const withQid = `{ "views": [ { "layers": [ { "qid": "t", "layer_type": "isoband", "autoqid": "t_{}_{}", "isobands": [ { "lolimit": 0 } ] } ] } ] }`;
    expect(duplicateLayer(withQid, [...V0, 0]).ok).toBe(true);
  });
});
