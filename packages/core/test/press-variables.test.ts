import { describe, expect, it } from "vitest";
import { variableUses, type JsonValue } from "../src/index.js";

const mapping: JsonValue = {
  parameters: ["TotalCloudCover", "PrecipitationForm", "Precipitation1h"],
  rules: [
    { symbol: "converted/symbols/K/pilvinen", when: [[85, 110], null, [0, "$h"]] },
    { symbol: "converted/symbols/K/heikkovesisade", when: [null, [0, 1], [0, "$k"]] },
    { symbol: "converted/symbols/K/heikkovesisadeyö", when: [null, [0, 1], [0, "$k"]] },
    { symbol: "converted/symbols/K/vesisade", when: [null, [0, 1], ["$k", "$R"]] },
    { symbol: "converted/symbols/K/kovavesisade", when: [null, [0, 1], ["$R", 99]] },
    { symbol: "converted/symbols/K/selkea", when: [[0, 10], null, null] },
  ],
};

describe("variables of a symbol mapping", () => {
  it("each variable: the parameter it bounds, the symbols just below and just above it", () => {
    expect(variableUses(mapping)).toEqual({
      h: [{ parameter: "Precipitation1h", below: ["pilvinen"], above: [] }],
      k: [{ parameter: "Precipitation1h", below: ["heikkovesisade", "heikkovesisadeyö"], above: ["vesisade"] }],
      R: [{ parameter: "Precipitation1h", below: ["vesisade"], above: ["kovavesisade"] }],
    });
  });
  it("not a mapping: nothing", () => {
    expect(variableUses([1, 2])).toEqual({});
    expect(variableUses({ rules: "x" })).toEqual({});
  });
});
