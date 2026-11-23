import { describe, expect, it } from "vitest";
import { findLocations, groupLocations, locationEdits, spreadNames } from "../src/press/locations.js";

const a = { views: [{ layers: [
  { layer_type: "table", locations: [{ name: "Oulu", longitude: 25.47, latitude: 65.01 }, { name: "Kemi", longitude: 24.56, latitude: 65.74 }] },
  { layer_type: "pointgrid", locations: [{ name: "Oulu", longitude: 25.47, latitude: 65.01, place: { longitude: 25, latitude: 65 } }] },
  { layer_type: "image", condition: { data: { location: { longitude: 25.47, latitude: 65.01 } } } },
] }] };
const b = { views: [{ layers: [{ layer_type: "chart", location: { name: "Oulu", longitude: 25.47, latitude: 65.01 } }] }] };

describe("press locations", () => {
  it("finds locations arrays and location objects, not places", () => {
    expect(findLocations(a as never).map((l) => [l.name, l.path.join(".")])).toEqual([
      ["Oulu", "views.0.layers.0.locations.0"], ["Kemi", "views.0.layers.0.locations.1"],
      ["Oulu", "views.0.layers.1.locations.0"], ["", "views.0.layers.2.condition.data.location"],
    ]);
  });
  it("groups by name and coordinates across products", () => {
    const g = groupLocations([{ file: "a.json", value: a as never }, { file: "b.json", value: b as never }]);
    expect(g.map((x) => [x.name, x.uses.length])).toEqual([["", 1], ["Kemi", 1], ["Oulu", 3]]);
  });
  it("renames and moves every use, per file", () => {
    const g = groupLocations([{ file: "a.json", value: a as never }, { file: "b.json", value: b as never }]).find((x) => x.name === "Oulu")!;
    const e = locationEdits(g, { name: "Oulu (Oulunsalo)", latitude: 64.93 });
    expect(e.get("a.json")).toEqual([
      { op: "set", path: ["views", 0, "layers", 0, "locations", 0, "name"], value: "Oulu (Oulunsalo)" },
      { op: "set", path: ["views", 0, "layers", 0, "locations", 0, "latitude"], value: 64.93 },
      { op: "set", path: ["views", 0, "layers", 1, "locations", 0, "name"], value: "Oulu (Oulunsalo)" },
      { op: "set", path: ["views", 0, "layers", 1, "locations", 0, "latitude"], value: 64.93 },
    ]);
    expect(e.get("b.json")).toHaveLength(2);
  });
});

describe("spread of a name", () => {
  it("flags names more than 0.3 degrees apart", () => {
    const g = (name: string, longitude: number, latitude: number) => ({ name, longitude, latitude, uses: [] });
    const s = spreadNames([g("Oslo", 10.45, 59.55), g("Oslo", 10.75, 59.91), g("Oulu", 25.47, 65.01), g("Oulu", 25.5, 65.0)]);
    expect([...s]).toEqual([["Oslo", { lat: 0.36, lon: 0.3 }]]);
  });
});
