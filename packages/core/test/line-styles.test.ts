import { describe, expect, it } from "vitest";
import { applyJsonEdits, currentLineStyle, LINE_STYLES, lineStyleEdits, type JsonValue } from "../src/index.js";

const roads = { qid: "roads", layer_type: "map", map: { schema: "osm", table: "roads" }, attributes: { stroke: "black", "stroke-width": 1, id: "r" } };
const product = (...layers: JsonValue[]): JsonValue => ({ views: [{ layers: [{ qid: "bg", layer_type: "background" }, ...layers] }] });
const apply = (p: JsonValue, edits: unknown[]) => {
  const r = applyJsonEdits(JSON.stringify(p, null, 1), edits as never);
  if (!r.ok) throw new Error(r.reason);
  return JSON.parse(r.text) as { views: { layers: { qid?: string; attributes?: Record<string, JsonValue>; map?: JsonValue }[] }[] };
};

describe("line styles of map layers", () => {
  it("the styles: roads, railways, waters and borders, each described", () => {
    const names = LINE_STYLES.map((s) => s.name);
    expect(names).toEqual(expect.arrayContaining(["motorway", "mainroad", "minorroad", "railway", "tram", "ferry", "river", "border", "regionborder", "coastline"]));
    for (const s of LINE_STYLES) expect(s.doc.length).toBeGreaterThan(10);
  });

  it("a single style replaces the line attributes and keeps the others", () => {
    const p = product(roads);
    const r = lineStyleEdits(p, ["views", 0, "layers", 1], "river");
    expect(r.ok).toBe(true);
    const out = apply(p, r.ok ? r.edits : []);
    expect(out.views[0]!.layers[1]!.attributes).toEqual({ id: "r", fill: "none", stroke: "#4a90d9", "stroke-width": 1.5, "stroke-linecap": "round", "stroke-linejoin": "round" });
    expect(out.views[0]!.layers).toHaveLength(2);
  });

  it("a cased style inserts a copy of the layer under it; choosing again updates that copy, a single style removes it", () => {
    let p: JsonValue = product(roads);
    let r = lineStyleEdits(p, ["views", 0, "layers", 1], "railway");
    let out = apply(p, r.ok ? r.edits : []);
    const [under, top] = [out.views[0]!.layers[1]!, out.views[0]!.layers[2]!];
    expect(under.qid).toBe("roads_under");
    expect(under.map).toEqual(roads.map);
    expect(under.attributes).toMatchObject({ stroke: "#333333", "stroke-width": 3, fill: "none" });
    expect(under.attributes!.id).toBeUndefined(); // ids are unique: not copied
    expect(top.attributes).toMatchObject({ stroke: "#ffffff", "stroke-dasharray": "6 6", id: "r" });
    expect(currentLineStyle(out as unknown as JsonValue, ["views", 0, "layers", 2])).toBe("railway");

    p = out as unknown as JsonValue;
    r = lineStyleEdits(p, ["views", 0, "layers", 2], "motorway");
    out = apply(p, r.ok ? r.edits : []);
    expect(out.views[0]!.layers.map((l) => l.qid)).toEqual(["bg", "roads_under", "roads"]);
    expect(out.views[0]!.layers[1]!.attributes).toMatchObject({ stroke: "#7a2e0e" });
    expect(out.views[0]!.layers[2]!.attributes!["stroke-dasharray"]).toBeUndefined();

    p = out as unknown as JsonValue;
    r = lineStyleEdits(p, ["views", 0, "layers", 2], "ferry");
    out = apply(p, r.ok ? r.edits : []);
    expect(out.views[0]!.layers.map((l) => l.qid)).toEqual(["bg", "roads"]);
    r = lineStyleEdits(out as unknown as JsonValue, ["views", 0, "layers", 1], "");
    expect(apply(out as unknown as JsonValue, r.ok ? r.edits : []).views[0]!.layers[1]!.attributes).toEqual({ id: "r" });
  });

  it("a layer without a qid gets one for its copy; one not in a layers array is refused", () => {
    const p = product({ layer_type: "wkt", wkt: "LINESTRING(0 0,1 1)" });
    const r = lineStyleEdits(p, ["views", 0, "layers", 1], "mainroad");
    const out = apply(p, r.ok ? r.edits : []);
    expect(out.views[0]!.layers.map((l) => l.qid)).toEqual(["bg", "wkt_under", "wkt"]);
    expect(lineStyleEdits(p, ["views", 0], "mainroad")).toEqual({ ok: false, reason: "Only a layer of a layers array can get a line style" });
  });
});
