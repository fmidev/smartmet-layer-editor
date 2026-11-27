import { describe, expect, it } from "vitest";
import { fromJson, type RObject } from "../src/resolve/rnode.js";
import { checkLayerSettings } from "../src/schema/schema.js";
import { addLayerEdits, applyJsonEdits, demoCopyEdits, fromTemplateEdits, NEW_LAYER_KINDS, newLayer, newPressProduct, newPressProductText, pageProblem, parseJsonDoc, productNameProblem, type JsonValue } from "../src/index.js";

const apply = (product: JsonValue, edits: Parameters<typeof applyJsonEdits>[1]): JsonValue => {
  const r = applyJsonEdits(`${JSON.stringify(product, null, 1)}\n`, edits);
  if (!r.ok) throw new Error(r.reason);
  return parseJsonDoc(r.text).value!;
};

describe("new press product", () => {
  it("is a page-only product: press.page sets the size, a white rect in points is the paper", () => {
    const p = newPressProduct({ title: "Sää", language: "fi", width: 210, height: 297, unit: "mm", bleed: 3, cropMarks: true });
    expect(p).toEqual({
      title: "Sää", language: "fi",
      press: { tz: "Europe/Helsinki", page: { width: 210, height: 297, unit: "mm", bleed: 3, crop_marks: true } },
      views: [{ qid: "page", layers: [{ qid: "paper", layer_type: "tag", tag: "rect", attributes: { x: 0, y: 0, width: 595.2756, height: 841.8898, fill: "white" } }] }],
    });
    expect(p).not.toHaveProperty("width");
    expect(p).not.toHaveProperty("projection");
  });
  it("keeps points as they are and writes a producer when given", () => {
    const p = newPressProduct({ title: "x", language: "sv", width: 400, height: 600, unit: "pt", producer: "kap" });
    expect(p.producer).toBe("kap");
    expect((p.views as { layers: { attributes: { width: number } }[] }[])[0]!.layers[0]!.attributes.width).toBe(400);
  });
  it("is written with a trailing newline and parses back", () => {
    const t = newPressProductText({ title: "x", language: "fi", width: 148, height: 210, unit: "mm" });
    expect(t.endsWith("}\n")).toBe(true);
    expect(parseJsonDoc(t).value).toEqual(newPressProduct({ title: "x", language: "fi", width: 148, height: 210, unit: "mm" }));
  });
  it("checks names and page sizes", () => {
    expect(productNameProblem("saa_etela-1")).toBeUndefined();
    expect(productNameProblem("")).toBeDefined();
    expect(productNameProblem("a/b")).toBeDefined();
    expect(productNameProblem("x.json")).toMatch(/json/);
    expect(productNameProblem("../x")).toBeDefined();
    expect(pageProblem({ width: 210, height: 297, bleed: 3 })).toBeUndefined();
    expect(pageProblem({ width: 0, height: 297 })).toBeDefined();
    expect(pageProblem({ width: 210, height: 297, bleed: -1 })).toBeDefined();
  });
  it("from a template: a new title and template.from", () => {
    const tpl = { title: "Old", template: { title: "Weather page", fields: [] }, views: [] };
    expect(apply(tpl, fromTemplateEdits("New", "dali/customers/c/products/tpl.json"))).toEqual({
      title: "New", template: { title: "Weather page", fields: [], from: "dali/customers/c/products/tpl.json" }, views: [],
    });
  });
});

describe("add layer", () => {
  const page = (): JsonValue => newPressProduct({ title: "x", language: "fi", width: 210, height: 297, unit: "mm" });

  it("appends to the first view by default, with a fresh qid", () => {
    const r = addLayerEdits(page(), "textblock", {}, [30, 40]);
    expect(r.ok && r.qid).toBe("textblock");
    const p = apply(page(), r.ok ? r.edits : []) as { views: { layers: JsonValue[] }[] };
    expect(p.views[0]!.layers[1]).toMatchObject({ qid: "textblock", layer_type: "textblock", x: 30, y: 40, text: { fi: "Teksti" }, width: 100 });
    const again = addLayerEdits(p, "textblock", {});
    expect(again.ok && again.qid).toBe("textblock_2");
  });
  it("writes texts in the product language", () => {
    const sv = apply(page(), [{ op: "set", path: ["language"], value: "sv" }]);
    const r = addLayerEdits(sv, "textblock", {});
    expect(r.ok && r.edits[0]).toMatchObject({ value: { text: { sv: "Text" }, attributes: { "font-family": "Roboto", "font-size": "10px" } } });
  });
  it("goes right after a selected layer, or into a group", () => {
    const g = apply(page(), [{ op: "insert", path: ["views", 0, "layers"], index: 1, value: { qid: "g", tag: "g", layers: [{ qid: "a", layer_type: "timetext" }] } }]);
    const after = addLayerEdits(g, "timetext", { after: "paper" });
    expect(after.ok && after.edits[0]).toMatchObject({ op: "insert", path: ["views", 0, "layers"], index: 1 });
    const into = addLayerEdits(g, "timetext", { into: "g" });
    expect(into.ok && into.edits[0]).toMatchObject({ op: "insert", path: ["views", 0, "layers", 1, "layers"], index: 1 });
    expect(addLayerEdits(g, "timetext", { into: "a" })).toMatchObject({ ok: false });
    expect(addLayerEdits(g, "timetext", { after: "nope" })).toMatchObject({ ok: false });
  });
  it("refuses an image without a symbol and layers that come from another file", () => {
    expect(addLayerEdits(page(), "image", {})).toMatchObject({ ok: false });
    expect(addLayerEdits(page(), "image", {}, [0, 0], "press/legend")).toMatchObject({ ok: true });
    const ref = { views: [{ qid: "v", layers: "json:x.json" }] };
    expect(addLayerEdits(ref, "textblock", { into: "v" })).toMatchObject({ ok: false });
  });
  it("places a time text by its baseline, one font size below the given top", () => {
    expect(newLayer("timetext", "t", 20, 40)).toMatchObject({ x: 20, y: 50 });
    expect(newLayer("textblock", "b", 20, 40)).toMatchObject({ x: 20, y: 40 });
  });
  it("creates the views of an empty product", () => {
    const r = addLayerEdits({ title: "x" }, "timetext", {});
    expect(r.ok && r.edits[0]).toMatchObject({ op: "set", path: ["views"] });
  });
  it("every fresh layer has only documented settings and its required ones", () => {
    for (const k of NEW_LAYER_KINDS) {
      const v = newLayer(k, "q", 0, 0, "press/legend");
      const issues = checkLayerSettings(fromJson(v, { file: "/p.json", path: [] }) as RObject).filter((i) => i.severity === "error" || /unknown/.test(i.code));
      expect(issues, `${k}: ${JSON.stringify(issues)}`).toEqual([]);
    }
  });

  it("a demo copy: its own title; a copy of a template or of a template copy points at its source", () => {
    const src = "dali/customers/p/products/tpl/front.json";
    expect(demoCopyEdits({ title: "a", template: { from: "x.json", fields: [] } }, "b", src)).toEqual([
      { op: "set", path: ["title"], value: "b" },
      { op: "set", path: ["template", "from"], value: src },
    ]);
    // a template's copy keeps its fields but stays out of the template list
    expect(demoCopyEdits({ title: "a", template: { title: "Front", fields: [] } }, "b", src)).toEqual([
      { op: "set", path: ["title"], value: "b" },
      { op: "set", path: ["template", "from"], value: src },
    ]);
    expect(demoCopyEdits({ title: "a" }, "b", src)).toEqual([{ op: "set", path: ["title"], value: "b" }]);
  });
});
