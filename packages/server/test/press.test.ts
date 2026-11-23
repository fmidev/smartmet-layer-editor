import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { openCheckout } from "@smartmet-layer-editor/core";
import { nodeFs } from "@smartmet-layer-editor/core/node";
import { pressLocations } from "../src/press.js";
import { writeFixture } from "./fixture.js";

let fx: ReturnType<typeof writeFixture>;
beforeAll(() => {
  fx = writeFixture();
  const table = (name: string) => ({ layer_type: "table", locations: [{ name, longitude: 25.47, latitude: 65.01 }] });
  fx.write("dali/customers/fmi/products/p1.json", JSON.stringify({ press: {}, views: [{ layers: [table("Oulu")] }] }, null, 1) + "\n");
  fx.write("dali/customers/fmi/products/sub/p2.json", JSON.stringify({ press: {}, views: [{ layers: [table("Oulu")] }] }, null, 1) + "\n");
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
