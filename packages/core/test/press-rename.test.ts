import { describe, expect, it } from "vitest";
import { applyJsonEdits, renameEdits, type JsonValue } from "../src/index.js";

const product: JsonValue = {
  views: [{ qid: "page", layers: [
    { qid: "segment_16", layer_type: "group", layers: [{ qid: "segment_16_table_1", layer_type: "table" }] },
    { qid: "days", layer_type: "repeat", count: 2,
      copies: [{}, { set: { "hours.count": 3, "segment_3_time.format": "%a", "hours.copies.1.set.segment_3_time.day": 2 } }],
      layers: [{ qid: "hours", layer_type: "repeat", count: 2, copies: [{}, { set: { "segment_3_time.format": "%H" } }],
        layers: [{ qid: "segment_3_time", layer_type: "timetext", format: "%a %H" }] }] },
  ] }],
  template: { fields: [
    { label: "Table", qid: "segment_16_table_1", key: "locations", also: [{ qid: "segment_16_table_1", key: "title" }] },
    { label: "Hour format", qid: "days", path: ["copies", 1, "set", "segment_3_time.format"] },
  ] },
};
const apply = (edits: unknown) => {
  const r = applyJsonEdits(JSON.stringify(product, null, 1), edits as never);
  if (!r.ok) throw new Error(r.reason);
  return JSON.parse(r.text) as { views: { layers: { qid: string; copies?: { set?: Record<string, JsonValue> }[]; layers: { qid: string; copies?: { set?: Record<string, JsonValue> }[]; layers: { qid: string }[] }[] }[] }[]; template: { fields: { qid: string; path?: JsonValue[]; also?: { qid: string }[] }[] } };
};

describe("rename a layer", () => {
  it("renames the layer and the template fields naming it", () => {
    const r = renameEdits(product, "segment_16_table_1", "kotimaa");
    expect(r.ok).toBe(true);
    const out = apply(r.ok ? r.edits : []);
    expect(out.views[0]!.layers[0]!.layers[0]!.qid).toBe("kotimaa");
    expect(out.template.fields[0]).toMatchObject({ qid: "kotimaa", also: [{ qid: "kotimaa", key: "title" }] });
  });

  it("follows the set keys of the enclosing repeats, nested ones included, and the field paths into them", () => {
    const r = renameEdits(product, "segment_3_time", "hour_text");
    const out = apply(r.ok ? r.edits : []);
    const days = out.views[0]!.layers[1]!;
    expect(days.copies![1]!.set).toEqual({ "hours.count": 3, "hour_text.format": "%a", "hours.copies.1.set.hour_text.day": 2 });
    expect(days.layers[0]!.copies![1]!.set).toEqual({ "hour_text.format": "%H" });
    expect(days.layers[0]!.layers[0]!.qid).toBe("hour_text");
    expect(out.template.fields[1]!.path).toEqual(["copies", 1, "set", "hour_text.format"]);
  });

  it("an inner repeat's own name in the outer set keys", () => {
    const out = apply((renameEdits(product, "hours", "hour_row") as { edits: unknown }).edits);
    expect(out.views[0]!.layers[1]!.copies![1]!.set).toEqual({ "hour_row.count": 3, "segment_3_time.format": "%a", "hour_row.copies.1.set.segment_3_time.day": 2 });
  });

  it("refuses a name in use, an empty or malformed one, and an unknown layer", () => {
    expect(renameEdits(product, "segment_16", "days")).toEqual({ ok: false, reason: "The name days is already in use in this product" });
    expect(renameEdits(product, "segment_16", "")).toMatchObject({ ok: false });
    expect(renameEdits(product, "segment_16", "a.b")).toEqual({ ok: false, reason: "A name is letters, digits, _ and -, starting with a letter or _" });
    expect(renameEdits(product, "segment_16", "a b")).toMatchObject({ ok: false });
    expect(renameEdits(product, "nope", "x")).toEqual({ ok: false, reason: "nope is not written in the product file" });
    expect(renameEdits(product, "segment_16", "segment_16")).toEqual({ ok: true, edits: [] });
  });
});
