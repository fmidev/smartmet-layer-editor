import { describe, expect, it } from "vitest";
import { swapSetEdits, symbolRefs, symbolSet } from "../src/press/symbols.js";

const p = { views: [{ layers: [
  { layer_type: "symbol", symbols: [{ value: 1, symbol: "a/laitos/selkea" }, { value: 2, symbol: "a/laitos/pilvi" }] },
  { layer_type: "image", symbol: "a/logo/fmi" },
  { layer_type: "table", cells: [{ type: "symbol", symbols: [{ symbol: "a/laitos/selkea" }] }] },
] }] };

describe("press symbols", () => {
  it("finds symbol references", () => {
    expect(symbolRefs(p as never).map((r) => r.symbol)).toEqual(["a/laitos/selkea", "a/laitos/pilvi", "a/logo/fmi", "a/laitos/selkea"]);
    expect(symbolSet("a/laitos/selkea")).toBe("a/laitos");
  });
  it("swaps a set, leaving names the new set lacks", () => {
    const r = swapSetEdits(p as never, "a/laitos", "b/classic", new Set(["b/classic/selkea"]));
    expect(r.swapped).toBe(2);
    expect(r.missing).toEqual(["pilvi"]);
    expect(r.edits[0]).toEqual({ op: "set", path: ["views", 0, "layers", 0, "symbols", 0, "symbol"], value: "b/classic/selkea" });
  });
});
