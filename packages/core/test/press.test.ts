import { describe, expect, it } from "vitest";
import type { JsonValue } from "../src/types.js";
import { applyJsonEdits } from "../src/jsondoc/edit.js";
import { formatTransform, parseTranslate, withTranslate } from "../src/press/transform.js";
import { pressTree, findNode, type PressNode } from "../src/press/model.js";
import { groupEdits, makeShapeEdits, moveEdits, moveKind, resizeEdits, shapeEdits, ungroupEdits, type PressEditResult } from "../src/press/edits.js";

const apply = (text: string, r: PressEditResult): any => {
  if (!r.ok) throw new Error(r.reason);
  const a = applyJsonEdits(text, r.edits);
  if (!a.ok) throw new Error(a.reason);
  return { text: a.text, value: JSON.parse(a.text) };
};

const P = `{
  "title": "test",
  "views": [
    {
      "qid": "page",
      "layers": [
        { "qid": "paper", "layer_type": "background" },
        {
          "qid": "title",
          "tag": "g",
          "attributes": { "transform": "translate(10,20)" },
          "layers": [
            { "qid": "title_text", "layer_type": "textblock", "text": "x" },
            { "qid": "title_box", "tag": "rect", "attributes": { "width": "5" } }
          ]
        },
        { "qid": "logo", "tag": "g", "attributes": { "transform": "translate(1 2) scale(2)" }, "layers": [] },
        { "qid": "free", "layer_type": "image", "symbol": "a" },
        "json:layers/included.json"
      ]
    }
  ]
}
`;

describe("transform", () => {
  it("reads translate in its forms", () => {
    expect(parseTranslate("translate(10,20)")).toEqual([10, 20]);
    expect(parseTranslate("translate(1 2) scale(2)")).toEqual([1, 2]);
    expect(parseTranslate("translate(-3.5)")).toEqual([-3.5, 0]);
    expect(parseTranslate("rotate(4)")).toEqual([0, 0]);
    expect(parseTranslate(undefined)).toEqual([0, 0]);
  });
  it("replaces or prepends translate, keeping the rest", () => {
    expect(withTranslate("translate(1 2) scale(2)", 4, 5)).toBe("translate(4,5) scale(2)");
    expect(withTranslate("rotate(4)", 4, 5)).toBe("translate(4,5) rotate(4)");
    expect(withTranslate(undefined, 0.1 + 0.2, -0)).toBe("translate(0.3,0)");
    expect(formatTransform(12.000001, 3)).toBe("translate(12,3)");
  });
});

describe("press tree", () => {
  it("lists views and nested layers with paths", () => {
    const t = pressTree(JSON.parse(P));
    expect(t.map((v) => v.qid)).toEqual(["page"]);
    const kids = t[0]!.children;
    expect(kids.map((n) => n.qid)).toEqual(["paper", "title", "logo", "free", undefined]);
    expect(kids[1]!.group).toBe(true);
    expect(kids[1]!.translate).toEqual([10, 20]);
    expect(kids[1]!.children.map((n) => n.kind)).toEqual(["textblock", "rect"]);
    expect(kids[1]!.children[0]!.path).toEqual(["views", 0, "layers", 1, "layers", 0]);
    expect(kids[4]!.include).toBe("json:layers/included.json");
    const f = findNode(t, "title_box") as PressNode;
    expect(f.parent?.qid).toBe("title");
  });
});

describe("press edits", () => {
  it("moves a group by changing only its translate", () => {
    const r = apply(P, moveEdits(JSON.parse(P), ["title"], 5, -2));
    expect(r.value.views[0].layers[1].attributes.transform).toBe("translate(15,18)");
    expect(r.text.replace("translate(15,18)", "translate(10,20)")).toBe(P);
  });
  it("keeps the other parts of the transform", () => {
    const r = apply(P, moveEdits(JSON.parse(P), ["logo"], 1, 1));
    expect(r.value.views[0].layers[2].attributes.transform).toBe("translate(2,3) scale(2)");
  });
  it("moves press layers by x and y, adding them when missing", () => {
    const r = apply(P, moveEdits(JSON.parse(P), ["free", "title_text"], 3, 4));
    expect(r.value.views[0].layers[3]).toMatchObject({ x: 3, y: 4 });
    expect(r.value.views[0].layers[1].layers[0]).toMatchObject({ x: 3, y: 4 });
  });
  it("adds attributes to a g group without them", () => {
    const p = JSON.parse(P);
    delete p.views[0].layers[1].attributes;
    const text = JSON.stringify(p, null, 2);
    const r = apply(text, moveEdits(p, ["title"], 3, 4));
    expect(r.value.views[0].layers[1].attributes).toEqual({ transform: "translate(3,4)" });
  });
  it("refuses to move a layer without a position of its own", () => {
    const r = moveEdits(JSON.parse(P), ["title_box"], 1, 1);
    expect(r.ok).toBe(false);
    expect(!r.ok && r.reason).toContain("group it");
  });
  it("moves a child with its selected group only once", () => {
    const r = moveEdits(JSON.parse(P), ["title", "title_text"], 1, 1);
    expect(r.ok && r.edits.length).toBe(1);
  });
  it("refuses unknown qids", () => {
    const r = moveEdits(JSON.parse(P), ["nope"], 1, 1);
    expect(r.ok).toBe(false);
  });
  it("groups siblings in place with a fresh qid", () => {
    const r = apply(P, groupEdits(JSON.parse(P), ["free", "logo"]));
    const ls = r.value.views[0].layers;
    expect(ls.map((l: any) => l.qid ?? l)).toEqual(["paper", "title", "group", "json:layers/included.json"]);
    expect(ls[2]).toEqual({ qid: "group", layer_type: "group", layers: expect.any(Array) });
    expect(ls[2].layers.map((l: any) => l.qid)).toEqual(["logo", "free"]);
  });
  it("picks a qid not in use", () => {
    const p = JSON.parse(P);
    p.views[0].layers[0].qid = "group";
    const r = groupEdits(p, ["free"]);
    expect(r.ok && JSON.stringify(r.edits)).toContain("group_2");
  });
  it("refuses to group layers of different parents", () => {
    const r = groupEdits(JSON.parse(P), ["free", "title_text"]);
    expect(r.ok).toBe(false);
  });
  it("ungroups at the origin as is", () => {
    const p = JSON.parse(P);
    p.views[0].layers[1].attributes.transform = "translate(0,0)";
    const text = JSON.stringify(p, null, 2);
    const r = apply(text, ungroupEdits(p, "title"));
    const ls = r.value.views[0].layers;
    expect(ls.map((l: any) => l.qid ?? l)).toEqual(["paper", "title_text", "title_box", "logo", "free", "json:layers/included.json"]);
    expect(ls[2]).toEqual(p.views[0].layers[1].layers[1]);
  });
  it("ungroups, passing the group's position to the children", () => {
    const p = JSON.parse(P);
    p.views[0].layers[1].layers[1] = { qid: "inner", tag: "g", attributes: { transform: "translate(1,1)" }, layers: [] };
    const text = JSON.stringify(p, null, 2);
    const r = apply(text, ungroupEdits(p, "title"));
    const ls = r.value.views[0].layers;
    expect(ls[1]).toMatchObject({ qid: "title_text", x: 10, y: 20 });
    expect(ls[2].attributes).toEqual({ transform: "translate(11,21)" });
  });
  it("refuses to ungroup a moved group with a layer that has no position", () => {
    const r = ungroupEdits(JSON.parse(P), "title");
    expect(!r.ok && r.reason).toContain("title_box");
  });
  it("refuses to ungroup a group with other attributes or a non-translate transform", () => {
    expect(ungroupEdits(JSON.parse(P), "logo").ok).toBe(false);
    const p = JSON.parse(P);
    p.views[0].layers[1].attributes.class = "x";
    expect(ungroupEdits(p, "title").ok).toBe(false);
  });
  it("refuses to ungroup what is not a g group", () => {
    expect(ungroupEdits(JSON.parse(P), "free").ok).toBe(false);
  });
});

describe("pointgrid stations", () => {
  const G = `{
  "views": [
    {
      "qid": "map",
      "layers": [
        {
          "qid": "pg",
          "layer_type": "pointgrid",
          "locations": [
            { "name": "A", "longitude": 25, "latitude": 60 },
            { "name": "B", "longitude": 24, "latitude": 61, "place": { "longitude": 24.5, "latitude": 61, "dx": 2 } },
            { "name": "C", "longitude": 23, "latitude": 62, "place": { "x": 10, "y": 20 } }
          ]
        },
        { "qid": "ex", "layer_type": "extreme", "x": 1, "y": 1 }
      ]
    }
  ]
}
`;
  const p = () => JSON.parse(G);
  it("a station without a place gets a pixel offset", () => {
    const r = apply(G, moveEdits(p(), ["pg/0"], 3, -4));
    expect(r.value.views[0].layers[0].locations[0].place).toEqual({ dx: 3, dy: -4 });
  });
  it("a lon/lat place moves by its offset, a pixel place by x/y", () => {
    const r = apply(G, moveEdits(p(), ["pg/1", "pg/2"], 1, 1));
    expect(r.value.views[0].layers[0].locations[1].place).toEqual({ longitude: 24.5, latitude: 61, dx: 3, dy: 1 });
    expect(r.value.views[0].layers[0].locations[2].place).toEqual({ x: 11, y: 21 });
  });
  it("stations and layers move together; extreme moves by x/y", () => {
    const r = apply(G, moveEdits(p(), ["pg/0", "ex"], 1, 0));
    expect(r.value.views[0].layers[1]).toMatchObject({ x: 2, y: 1 });
    expect(r.value.views[0].layers[0].locations[0].place).toEqual({ dx: 1, dy: 0 });
  });
  it("a station index out of range is not a station", () => {
    expect(moveEdits(p(), ["pg/7"], 1, 1).ok).toBe(false);
  });
});

describe("weather map towns", () => {
  const W = JSON.stringify({ views: [{ qid: "page", layers: [{ qid: "m", layer_type: "weathermap", x: 0, y: 0, towns: [
    { name: "Iisalmi", longitude: 27.2, latitude: 63.6 },
    { name: "Keitele", longitude: 26.4, latitude: 63.2, dx: 2 },
    { name: "Vieremä", longitude: 27, latitude: 63.8, place: { x: 10, y: 20 } },
  ] }] }] }, null, 2);
  const p = () => JSON.parse(W);
  it("a town moves by its own dx and dy; a hand-placed one by x and y", () => {
    const r = apply(W, moveEdits(p(), ["m/0", "m/1", "m/2"], 3, -4));
    expect(r.value.views[0].layers[0].towns).toEqual([
      { name: "Iisalmi", longitude: 27.2, latitude: 63.6, dx: 3, dy: -4 },
      { name: "Keitele", longitude: 26.4, latitude: 63.2, dx: 5, dy: -4 },
      { name: "Vieremä", longitude: 27, latitude: 63.8, place: { x: 13, y: 16 } },
    ]);
  });
  it("a town index out of range is not a town", () => {
    expect(moveEdits(p(), ["m/3"], 1, 1).ok).toBe(false);
  });
});

describe("resize", () => {
  const R = `{ "views": [ { "qid": "v", "layers": [
    { "qid": "c", "layer_type": "chart", "x": 0, "y": 0, "width": 100, "height": 50 },
    { "qid": "t", "layer_type": "textblock", "width": 80 },
    { "qid": "m", "layer_type": "symbol" }
  ] } ] }`;
  it("sets the size keys of the layer type", () => {
    const r = resizeEdits(JSON.parse(R), "c", 120.04, 49.96);
    expect(r.ok && r.edits).toEqual([{ op: "set", path: ["views", 0, "layers", 0, "width"], value: 120 }]);
    const t = resizeEdits(JSON.parse(R), "t", 60, 999);
    expect(t.ok && t.edits).toEqual([{ op: "set", path: ["views", 0, "layers", 1, "width"], value: 60 }]);
    expect(resizeEdits(JSON.parse(R), "m", 1, 1).ok).toBe(false);
  });
});

describe("shaped textblocks", () => {
  const S = `{ "views": [ { "qid": "v", "layers": [
    { "qid": "g", "tag": "g", "attributes": { "transform": "translate(10,5)" }, "layers": [
      { "qid": "s", "layer_type": "textblock", "text": "x", "shape": [[0, 0], [50, 0], [25, 40]] }
    ] }
  ] } ] }`;
  it("moves the polygon, not x and y", () => {
    const r = apply(S, moveEdits(JSON.parse(S), ["s"], 2, -1));
    expect(r.value.views[0].layers[0].layers[0]).toEqual({ qid: "s", layer_type: "textblock", text: "x", shape: [[2, -1], [52, -1], [27, 39]] });
  });
  it("ungrouping passes the group's position to the polygon", () => {
    const r = apply(S, ungroupEdits(JSON.parse(S), "g"));
    expect(r.value.views[0].layers[0].shape).toEqual([[10, 5], [60, 5], [35, 45]]);
    expect(r.value.views[0].layers[0].x).toBeUndefined();
  });
  it("has no wrap width to resize", () => {
    expect(resizeEdits(JSON.parse(S), "s", 60, 10).ok).toBe(false);
  });
  it("sets a new polygon, rounded, of at least 3 points", () => {
    const r = apply(S, shapeEdits(JSON.parse(S), "s", [[0, 0], [50.04, 0], [50, 30], [-0.01, 40]]));
    expect(r.value.views[0].layers[0].layers[0].shape).toEqual([[0, 0], [50, 0], [50, 30], [0, 40]]);
    expect(shapeEdits(JSON.parse(S), "s", [[0, 0], [1, 1]]).ok).toBe(false);
    expect(shapeEdits(JSON.parse(S), "s", [[0, 0], [1, NaN], [2, 2]]).ok).toBe(false);
    expect(shapeEdits(JSON.parse(S), "g", [[0, 0], [1, 1], [2, 2]]).ok).toBe(false);
    const same = shapeEdits(JSON.parse(S), "s", [[0, 0], [50, 0], [25, 40]]);
    expect(same.ok && same.edits).toEqual([]);
  });
});

describe("group layers and blocks (press blocks design 2026-11-26)", () => {
  const prod = (): JsonValue => ({ views: [{ qid: "page", layers: [
    { qid: "g", layer_type: "group", x: 10, y: 20, layers: [
      { qid: "t", layer_type: "timetext", x: 1, y: 2 },
      { qid: "old", tag: "g", attributes: { transform: "translate(3,4)" }, layers: [] } ] },
    { qid: "wm", layer_type: "weathermap", x: 5, y: 6, width: 100, height: 150 },
    { qid: "sb", layer_type: "superblock", definition: "mappanel", x: 0, y: 300, settings: { day: 2 } },
  ] }] });
  const node = (q: string) => findNode(pressTree(prod()), q)!;

  it("a group layer is a container moved by x/y; a legacy tag g by its translate", () => {
    expect(node("g").group).toBe(true);
    expect(moveKind(node("g"))).toBe("xy");
    expect(moveKind(node("old"))).toBe("translate");
    expect(moveEdits(prod(), ["g"], 2, -1)).toEqual({ ok: true, edits: [{ op: "set", path: ["views", 0, "layers", 0, "x"], value: 12 }, { op: "set", path: ["views", 0, "layers", 0, "y"], value: 19 }] });
  });
  it("blocks move by x/y; map blocks resize by width/height, a superblock does not", () => {
    expect(moveEdits(prod(), ["wm", "sb"], 1, 1).ok).toBe(true);
    expect(resizeEdits(prod(), "wm", 120, 160)).toEqual({ ok: true, edits: [
      { op: "set", path: ["views", 0, "layers", 1, "width"], value: 120 }, { op: "set", path: ["views", 0, "layers", 1, "height"], value: 160 }] });
    expect(resizeEdits(prod(), "sb", 10, 10)).toMatchObject({ ok: false });
  });
  it("ungrouping a group layer passes its x/y to the layers", () => {
    const r = ungroupEdits(prod(), "g");
    expect(r.ok && r.edits.slice(1)).toEqual([
      { op: "insert", path: ["views", 0, "layers"], index: 0, value: { qid: "t", layer_type: "timetext", x: 11, y: 22 } },
      { op: "insert", path: ["views", 0, "layers"], index: 1, value: { qid: "old", tag: "g", attributes: { transform: "translate(13,24)" }, layers: [] } },
    ]);
  });
});

describe("making a shape of a text block", () => {
  const prod = (): JsonValue => ({ views: [{ qid: "page", layers: [{ qid: "t", layer_type: "textblock", x: 10, y: 20, width: 100, text: "x" }, { qid: "s", layer_type: "textblock", shape: [[0, 0], [1, 0], [0, 1]] }] }] });
  it("the box becomes four corners; x, y and width go", () => {
    expect(makeShapeEdits(prod(), "t", 40)).toEqual({ ok: true, edits: [
      { op: "set", path: ["views", 0, "layers", 0, "shape"], value: [[10, 20], [110, 20], [110, 60], [10, 60]] },
      { op: "remove", path: ["views", 0, "layers", 0, "x"] }, { op: "remove", path: ["views", 0, "layers", 0, "y"] }, { op: "remove", path: ["views", 0, "layers", 0, "width"] }] });
  });
  it("refuses a shaped block and other layers", () => {
    expect(makeShapeEdits(prod(), "s", 40)).toMatchObject({ ok: false });
    expect(makeShapeEdits(prod(), "page", 40)).toMatchObject({ ok: false });
  });
});
