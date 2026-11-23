import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { openCheckout } from "@smartmet-layer-editor/core";
import { nodeFs } from "@smartmet-layer-editor/core/node";
import { pressLocations, pressSymbols, pressSymbolText } from "../src/press.js";
import { writeFixture } from "./fixture.js";

let fx: ReturnType<typeof writeFixture>;
beforeAll(() => {
  fx = writeFixture();
  const table = (name: string) => ({ layer_type: "table", locations: [{ name, longitude: 25.47, latitude: 65.01 }] });
  fx.write("dali/customers/fmi/products/p1.json", JSON.stringify({ press: {}, views: [{ layers: [table("Oulu")] }] }, null, 1) + "\n");
  fx.write("dali/customers/fmi/products/sub/p2.json", JSON.stringify({ press: {}, views: [{ layers: [table("Oulu")] }] }, null, 1) + "\n");
  fx.write("dali/customers/fmi/symbols/a/laitos/selkea", '<symbol id="s"/>');
  fx.write("dali/customers/fmi/symbols/a/laitos/pilvi", '<symbol id="p"/>');
  fx.write("dali/customers/fmi/symbols/b/selkea", '<symbol id="b"/>');
  fx.write("dali/customers/fmi/products/sym.json", JSON.stringify({ views: [{ layers: [{ layer_type: "image", symbol: "a/laitos/selkea" }] }] }) + "\n");
  fx.write("dali/customers/fmi/products/plain.json", JSON.stringify({ views: [{ layers: [table("Oulu")] }] }) + "\n");
});
afterAll(() => fx.cleanup());

describe("press locations", () => {
  it("groups the locations of the customer's press products only", () => {
    const co = openCheckout(nodeFs, fx.conf);
    const d = pressLocations(co, "fmi")!;
    expect(d.products.map((p) => p.file).sort()).toEqual(["dali/customers/fmi/products/p1.json", "dali/customers/fmi/products/sub/p2.json"]);
    expect(d.groups).toHaveLength(1);
    expect(d.groups[0]!.uses.map((u) => u.file).sort()).toEqual(["dali/customers/fmi/products/p1.json", "dali/customers/fmi/products/sub/p2.json"]);
    expect(pressLocations(co, "nobody")).toBeUndefined();
  });
});

describe("press symbols", () => {
  it("lists the sets and the products using each symbol", () => {
    const co = openCheckout(nodeFs, fx.conf);
    const d = pressSymbols(co, "fmi")!;
    expect(d.sets).toEqual([{ set: "a/laitos", names: ["pilvi", "selkea"] }, { set: "b", names: ["selkea"] }]);
    expect(d.uses["a/laitos/selkea"]).toEqual(["dali/customers/fmi/products/sym.json"]);
  });
  it("reads a symbol inside the customer's symbols only", () => {
    const co = openCheckout(nodeFs, fx.conf);
    expect(pressSymbolText(co, "fmi", "a/laitos/selkea")).toBe('<symbol id="s"/>');
    expect(pressSymbolText(co, "fmi", "../products/sym.json")).toBeUndefined();
    expect(pressSymbolText(co, "fmi", "a/../../products/sym.json")).toBeUndefined();
  });
});
