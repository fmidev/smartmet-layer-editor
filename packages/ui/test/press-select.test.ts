import { describe, expect, it } from "vitest";
import { pressTree, type JsonValue } from "@smartmet-layer-editor/core";
import { copyMarkPattern, hitOfMarks, nodeOfMark, pickTarget, qidIndex, sanitizeSvg } from "../src/press/select";

const product = {
  views: [{ qid: "page", layers: [
    { qid: "bg", layer_type: "background" },
    { qid: "panel", tag: "g", layers: [
      { qid: "inner", tag: "g", layers: [{ qid: "txt", layer_type: "textblock" }] },
      { qid: "items", layer_type: "tag", tags: [] },
    ] },
  ] }],
};
const tree = pressTree(product as unknown as JsonValue);
const ix = qidIndex(tree);
const n = (q: string) => ix.get(q)!;

describe("press selection", () => {
  it("selection tool picks the top-level item", () => {
    expect(pickTarget(n("txt"), "select", undefined, new Set())?.qid).toBe("panel");
    expect(pickTarget(n("bg"), "select", undefined, new Set())?.qid).toBe("bg");
    expect(pickTarget(n("page"), "select", undefined, new Set())).toBeUndefined();
  });
  it("inside an isolated group it picks the group's direct child", () => {
    expect(pickTarget(n("txt"), "select", n("panel"), new Set())?.qid).toBe("inner");
    expect(pickTarget(n("bg"), "select", n("panel"), new Set())).toBeUndefined();
  });
  it("direct selection picks the clicked layer", () => {
    expect(pickTarget(n("txt"), "direct", undefined, new Set())?.qid).toBe("txt");
  });
  it("locked items and their contents are not picked", () => {
    expect(pickTarget(n("txt"), "direct", undefined, new Set([n("panel")]))).toBeUndefined();
  });
  it("a tags entry mark maps to its layer", () => {
    expect(nodeOfMark(ix, "items/3")?.qid).toBe("items");
    expect(nodeOfMark(ix, "nope")).toBeUndefined();
  });
});

describe("sanitizeSvg", () => {
  it("removes scripts, handlers and javascript links", () => {
    const svg = sanitizeSvg(`<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" onload="x()">
      <script>alert(1)</script><foreignObject><div/></foreignObject>
      <a xlink:href="javascript:x()"><rect onclick="y()" data-qid="r" width="1" height="1"/></a></svg>`);
    expect(typeof svg).not.toBe("string");
    const s = new XMLSerializer().serializeToString(svg as SVGSVGElement);
    expect(s).not.toMatch(/script|onload|onclick|foreignObject|javascript/);
    expect(s).toContain('data-qid="r"');
  });
  it("refuses what is not SVG", () => {
    expect(typeof sanitizeSvg("<html/>")).toBe("string");
    expect(typeof sanitizeSvg("not xml")).toBe("string");
  });
});

describe("clicks inside a live partial view", () => {
  const live = pressTree({ views: [{ qid: "page", layers: [
    { qid: "txt", layer_type: "textblock" },
    { qid: "map", tag: "g", layer_type: "tag", attributes: { transform: "translate(5,6) scale(0.3)" }, layers: "ref:refs.m.layers" },
  ] }] } as unknown as JsonValue);
  const lx = qidIndex(live);
  it("the model knows where the inner layers come from", () => {
    expect(lx.get("map")!.layersFrom).toBe("ref:refs.m.layers");
    expect(lx.get("map")!.group).toBe(false);
  });
  it("a mark of the other file, unknown or equal to a qid here, hits the partial layer", () => {
    expect(hitOfMarks(lx, ["isobands", "map", "page"])?.qid).toBe("map");
    expect(hitOfMarks(lx, ["txt", "map", "page"])?.qid).toBe("map");
  });
  it("elsewhere the nearest known mark", () => {
    expect(hitOfMarks(lx, ["txt", "page"])?.qid).toBe("txt");
    expect(hitOfMarks(lx, ["unknown", "txt", "page"])?.qid).toBe("txt");
    expect(hitOfMarks(lx, [])).toBeUndefined();
  });
});

describe("marks of block parts", () => {
  it("a part `<qid>.<part>` (nested too) is its block; an unknown mark is nothing", async () => {
    const { pressTree } = await import("@smartmet-layer-editor/core");
    const { qidIndex, nodeOfMark } = await import("../src/press/select");
    const idx = qidIndex(pressTree({ views: [{ qid: "page", layers: [{ qid: "day2", layer_type: "superblock" }, { qid: "a.b", layer_type: "timetext" }] }] }));
    expect(nodeOfMark(idx, "day2.map.title")?.qid).toBe("day2");
    expect(nodeOfMark(idx, "day2.map/3")?.qid).toBe("day2");
    expect(nodeOfMark(idx, "a.b")?.qid).toBe("a.b");
    expect(nodeOfMark(idx, "x.y")).toBeUndefined();
  });
});

describe("marks of repeat copies", () => {
  const rtree = pressTree({ views: [{ qid: "page", layers: [{ qid: "days", layer_type: "repeat", count: 4, layers: [
    { qid: "map", layer_type: "weathermap" },
    { qid: "g", layer_type: "group", layers: [{ qid: "day", layer_type: "timetext" }] },
  ] }] }] });
  const rix = qidIndex(rtree);
  it("a copy's mark <repeat>.<inner>.<i> (and a block part of it) is the inner layer", () => {
    expect(nodeOfMark(rix, "days.map.2")?.qid).toBe("map");
    expect(nodeOfMark(rix, "days.map.2.legend")?.qid).toBe("map");
    expect(nodeOfMark(rix, "days.day.0")?.qid).toBe("day");
    expect(nodeOfMark(rix, "days")?.qid).toBe("days");
    // not a copy number: the repeat
    expect(nodeOfMark(rix, "days.map.x")?.qid).toBe("days");
  });
  it("the marks of an inner layer are those of all its copies", () => {
    const re = copyMarkPattern(rix.get("day")!)!;
    expect(["days.day.0", "days.day.3", "days.day.3.part", "days.dayx.1", "day"].map((m) => re.test(m))).toEqual([true, true, false, false, false]);
    expect(copyMarkPattern(rix.get("days")!)).toBeUndefined();
  });
  it("selecting on the page: a copy picks the repeat, directly the inner layer", () => {
    const hit = hitOfMarks(rix, ["days.day.1", "days.g.1", "days"])!;
    expect(hit.qid).toBe("day");
    expect(pickTarget(hit, "select", undefined, new Set())?.qid).toBe("days");
    expect(pickTarget(hit, "direct", undefined, new Set())?.qid).toBe("day");
  });
});
