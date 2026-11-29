import { beforeAll, describe, expect, it } from "vitest";
import { openCheckout } from "@smartmet-layer-editor/core";
import { nodeFs } from "@smartmet-layer-editor/core/node";
import { filterLibrary } from "../src/effects.js";
import { writeFixture } from "./fixture.js";

let fx: ReturnType<typeof writeFixture>;
beforeAll(() => {
  fx = writeFixture();
  fx.write("wms/resources/filters/halo", '<filter id="halo"><feMorphology radius="$(radius=3)"/><feFlood flood-color="$(color=white)"/></filter>');
  fx.write("wms/resources/filters/shadow", '<filter id="shadow"/>');
  fx.write("wms/customers/fmi/filters/shadow", '<filter id="shadow"><feOffset dx="$(dx=1)"/></filter>');
  fx.write("wms/customers/fmi/filters/.hidden", "x");
  fx.write("wms/resources/filters/grayscale.svg", '<filter id="grayscale"/>');
  fx.write("wms/resources/filters/grayscale", '<filter id="old"/>');
});

describe("the filter library of a product", () => {
  it("the customer's filters, then the shared ones it does not replace, with their parameters", () => {
    const co = openCheckout(nodeFs, fx.conf);
    expect(filterLibrary(co, "wms/customers/fmi/products/a.json")).toEqual({
      dir: "wms/resources/filters",
      filters: [
        { name: "shadow", file: "wms/customers/fmi/filters/shadow", own: true, params: [{ name: "dx", default: "1" }] },
        { name: "grayscale", file: "wms/resources/filters/grayscale.svg", own: false, params: [] },
        { name: "halo", file: "wms/resources/filters/halo", own: false, params: [{ name: "radius", default: "3" }, { name: "color", default: "white" }] },
      ],
    });
    expect(filterLibrary(co, "dali/customers/fmi/products/x.json")).toEqual({ dir: "dali/resources/filters", filters: [] });
    expect(filterLibrary(co, "wms/layers/x.json")).toBeUndefined();
  });
});
