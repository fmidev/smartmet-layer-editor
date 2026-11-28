import { describe, expect, it } from "vitest";
import { producerUses, type JsonValue } from "../src/index.js";

const product: JsonValue = {
  producer: "pal_skandinavia",
  views: [{ qid: "page", layers: [
    { qid: "m", layer_type: "weathermap", towns: [] },
    { qid: "t", layer_type: "table", producer: "press_pointforecast", cells: [{ type: "number", parameter: "Temperature" }, { type: "number", producer: "ecmwf", parameter: "Precipitation1h" }] },
    { qid: "g", layer_type: "group", condition: { data: { producer: "kriging_suomi_snow", require: "time" } },
      layers: [{ layer_type: "image", symbol: "x", producer: "kriging_suomi_snow" }] },
  ] }],
};

describe("the producers a product uses", () => {
  it("each producer with where it is named: the product's default, layers, cells and conditions, by the nearest qid", () => {
    expect(producerUses(product)).toEqual([
      { producer: "ecmwf", uses: [{ qid: "t", role: "cell", path: ["views", 0, "layers", 1, "cells", 1, "producer"] }] },
      { producer: "kriging_suomi_snow", uses: [
        { qid: "g", role: "condition", path: ["views", 0, "layers", 2, "condition", "data", "producer"] },
        { qid: "g", role: "layer", path: ["views", 0, "layers", 2, "layers", 0, "producer"] },
      ] },
      { producer: "pal_skandinavia", uses: [{ role: "default", path: ["producer"] }] },
      { producer: "press_pointforecast", uses: [{ qid: "t", role: "layer", path: ["views", 0, "layers", 1, "producer"] }] },
    ]);
  });
  it("references are not producers; nothing: an empty list", () => {
    expect(producerUses({ refs: { a: "json:x.json" }, views: [{ layers: [{ producer: "ref:refs.a.producer" }] }] })).toEqual([]);
    expect(producerUses(null)).toEqual([]);
  });
});
