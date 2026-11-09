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
    expect(deleteLayer(T, [...L, 7])).toMatchObject({ ok: false, code: "not-in-file" });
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
