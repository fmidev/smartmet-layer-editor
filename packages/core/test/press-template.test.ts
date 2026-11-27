import { describe, expect, it } from "vitest";
import { applyJsonEdits } from "../src/jsondoc/edit.js";
import { exposeEdits, isExposed, linkedEdits, templateFields, templateInfo } from "../src/press/template.js";

const P: any = {
  title: "x",
  language: "fi",
  press: { page: { width: 148, height: 210 } },
  template: {
    title: "City table",
    description: "Five cities",
    fields: [
      { label: "Language", key: "language" },
      { label: "Page width", key: "press.page.width" },
      { label: "Cities", qid: "tbl", key: "locations" },
      { label: "First parameter", qid: "tbl", key: "cells.0.parameter" },
      { label: "Lost", qid: "gone", key: "x" },
    ],
  },
  views: [{ qid: "v", layers: [{ qid: "tbl", layer_type: "table", locations: [{ name: "A", longitude: 1, latitude: 2 }], cells: [{ parameter: "Temperature" }] }] }],
};

describe("press templates", () => {
  it("reads the template metadata", () => {
    expect(templateInfo(P)).toEqual({ title: "City table", description: "Five cities", fieldCount: 5 });
    expect(templateInfo({ views: [] })).toBeUndefined();
  });
  it("resolves fields to paths, values and documentation", () => {
    const f = templateFields(P);
    expect(f.map((x) => [x.label, x.path?.join("."), x.problem])).toEqual([
      ["Language", "language", undefined],
      ["Page width", "press.page.width", undefined],
      ["Cities", "views.0.layers.0.locations", undefined],
      ["First parameter", "views.0.layers.0.cells.0.parameter", undefined],
      ["Lost", undefined, "No layer has the qid gone"],
    ]);
    expect(f[1]!.value).toBe(148);
    expect(f[1]!.doc?.name).toBe("width");
    expect(f[2]!.doc?.type).toBe("[Press table locations]");
    expect(f[3]!.doc?.name).toBe("parameter");
  });
  it("exposes and hides a setting as a template field", () => {
    const text = JSON.stringify(P, null, 2);
    expect(isExposed(P, ["views", 0, "layers", 0, "locations"])).toBe(true);
    const add = exposeEdits(P, ["views", 0, "layers", 0, "cells", 0, "parameter"], "Parameter");
    expect(add.ok).toBe(false); // already exposed as "First parameter"
    const add2 = exposeEdits(P, ["press", "page", "height"], "Page height");
    const a = applyJsonEdits(text, add2.ok ? add2.edits : []);
    expect(a.ok && JSON.parse(a.text).template.fields.at(-1)).toEqual({ label: "Page height", key: "press.page.height" });
    const rm = exposeEdits(P, ["views", 0, "layers", 0, "locations"], undefined);
    const b = applyJsonEdits(text, rm.ok ? rm.edits : []);
    expect(b.ok && JSON.parse(b.text).template.fields.map((x: { label: string }) => x.label)).not.toContain("Cities");
  });
  it("refuses labels the server would expand", () => {
    expect(exposeEdits(P, ["press", "page", "height"], "json:x").ok).toBe(false);
    expect(exposeEdits(P, ["press", "page", "height"], "ref:a").ok).toBe(false);
  });
  it("creates the template block when exposing the first field", () => {
    const q: any = { views: [{ qid: "v", layers: [{ qid: "t", layer_type: "timetext", format: "%A" }] }] };
    const r = exposeEdits(q, ["views", 0, "layers", 0, "format"], "Date format");
    expect(r.ok && r.edits).toEqual([{ op: "set", path: ["template"], value: { fields: [{ label: "Date format", qid: "t", key: "format" }] } }]);
  });
  it("a setting of a layer without a qid is exposed by its product path", () => {
    const q: any = { views: [{ layers: [{ layer_type: "timetext", format: "%A" }] }] };
    const r = exposeEdits(q, ["views", 0, "layers", 0, "format"], "F");
    expect(r.ok && r.edits[0]).toMatchObject({ value: { fields: [{ label: "F", key: "views.0.layers.0.format" }] } });
  });
  it("a field linked to the same setting of other layers writes them all", () => {
    const maps: any = {
      template: { fields: [
        { label: "Towns", qid: "m1", key: "towns", also: [{ qid: "m2" }, { qid: "m3", key: "points" }] },
        { label: "Broken", qid: "m1", key: "area", also: [{ qid: "nope" }] },
      ] },
      views: [{ qid: "v", layers: [
        { qid: "m1", layer_type: "weathermap", towns: [{ name: "A", longitude: 1, latitude: 2 }] },
        { qid: "m2", layer_type: "weathermap", towns: [{ name: "A", longitude: 1, latitude: 2 }] },
        { qid: "m3", layer_type: "weathermap", points: [] },
      ] }],
    };
    const [towns, broken] = templateFields(maps);
    expect(towns!.linked).toEqual([["views", 0, "layers", 1, "towns"], ["views", 0, "layers", 2, "points"]]);
    expect(broken!.problem).toMatch(/nope/);
    const edits = linkedEdits(towns!, [{ op: "set", path: ["views", 0, "layers", 0, "towns", 0, "name"], value: "B" }, { op: "set", path: ["title"], value: "t" }]);
    expect(edits).toEqual([
      { op: "set", path: ["views", 0, "layers", 0, "towns", 0, "name"], value: "B" },
      { op: "set", path: ["views", 0, "layers", 1, "towns", 0, "name"], value: "B" },
      { op: "set", path: ["views", 0, "layers", 2, "points", 0, "name"], value: "B" },
      { op: "set", path: ["title"], value: "t" },
    ]);
  });
  describe("a field named by a path array (a set key of a repeat copy has dots)", () => {
    const loc = (name: string) => ({ name, longitude: 1, latitude: 2 });
    const rep: any = {
      template: { fields: [
        { label: "Areas 2", qid: "seas", path: ["copies", 1, "set", "wind.locations"], also: [{ qid: "seas", path: ["copies", 1, "set", "waves.locations"] }] },
        { label: "Areas 1", qid: "wind", key: "locations", also: [{ qid: "waves" }] },
        { label: "Nothing", qid: "seas" },
        { label: "Bad path", qid: "seas", path: ["copies", { x: 1 }] },
      ] },
      views: [{ qid: "v", layers: [{ qid: "seas", layer_type: "repeat", count: 2, grid: { dy: 100 },
        copies: [{}, { set: { "wind.locations": [loc("B")], "waves.locations": [loc("B")] } }],
        layers: [{ qid: "wind", layer_type: "table", locations: [loc("A")] }, { qid: "waves", layer_type: "table", locations: [loc("A")] }] }] }],
    };
    it("resolves the path, the value and the inner layer's documentation", () => {
      const [a2, a1, none, bad] = templateFields(rep);
      expect(a2!.path).toEqual(["views", 0, "layers", 0, "copies", 1, "set", "wind.locations"]);
      expect(a2!.value).toEqual([loc("B")]);
      expect(a2!.doc?.type).toBe("[Press table locations]");
      expect(a2!.key).toBe("copies.1.set.wind.locations");
      expect(a2!.linked).toEqual([["views", 0, "layers", 0, "copies", 1, "set", "waves.locations"]]);
      expect(a1!.path).toEqual(["views", 0, "layers", 0, "layers", 0, "locations"]);
      expect(none!.problem).toBe("The field has no key");
      expect(bad!.problem).toBe("The field's path must be strings and indices");
    });
    it("linked edits write the copy's set of the other table too", () => {
      const [a2] = templateFields(rep);
      expect(linkedEdits(a2!, [{ op: "set", path: [...a2!.path!, 0, "name"], value: "C" }])).toEqual([
        { op: "set", path: ["views", 0, "layers", 0, "copies", 1, "set", "wind.locations", 0, "name"], value: "C" },
        { op: "set", path: ["views", 0, "layers", 0, "copies", 1, "set", "waves.locations", 0, "name"], value: "C" },
      ]);
    });
    it("exposing a setting whose path has a key with dots writes the path form", () => {
      const q = structuredClone(rep);
      q.template.fields = [];
      const r = exposeEdits(q, ["views", 0, "layers", 0, "copies", 1, "set", "waves.locations"], "Waves 2");
      expect(r.ok && r.edits).toEqual([{ op: "insert", path: ["template", "fields"], index: 0, value: { label: "Waves 2", qid: "seas", path: ["copies", 1, "set", "waves.locations"] } }]);
      expect(isExposed(rep, ["views", 0, "layers", 0, "copies", 1, "set", "wind.locations"])).toBe(true);
    });
  });
});
