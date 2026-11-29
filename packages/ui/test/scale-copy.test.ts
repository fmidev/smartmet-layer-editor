import { describe, expect, it } from "vitest";
import { scaleCopyPlan } from "../src/edit/session";

const P = "wms/customers/fmi/products/roads/condition.json";
const path = ["views", 0, "layers", 1];

describe("a private copy of a layer's colour scale", () => {
  it("copies the limits and the stylesheet next to the originals and points the layer at the copies", () => {
    const layer = { qid: "l", layer_type: "isoband", isobands: "json:isobands/RoadCondition.json", css: "tiesaa/isobands/RoadCondition.css" };
    const r = scaleCopyPlan(P, path, layer, "wms/customers/fmi/layers/isobands/RoadCondition.json", "wms/customers/fmi/layers/tiesaa/isobands/RoadCondition.css");
    expect(r).toEqual({ ok: true,
      copies: [
        { from: "wms/customers/fmi/layers/isobands/RoadCondition.json", to: "wms/customers/fmi/layers/isobands/RoadCondition-condition.json" },
        { from: "wms/customers/fmi/layers/tiesaa/isobands/RoadCondition.css", to: "wms/customers/fmi/layers/tiesaa/isobands/RoadCondition-condition.css" },
      ],
      edits: [
        { op: "set", path: [...path, "isobands"], value: "json:isobands/RoadCondition-condition.json" },
        { op: "set", path: [...path, "css"], value: "tiesaa/isobands/RoadCondition-condition.css" },
      ] });
  });

  it("a shared file of resources: the copy stays there and its name still reaches it", () => {
    const layer = { isobands: "json:isobands/temperature.json" };
    const r = scaleCopyPlan(P, path, layer, "wms/resources/layers/isobands/temperature.json", undefined);
    expect(r).toMatchObject({ ok: true, copies: [{ to: "wms/resources/layers/isobands/temperature-condition.json" }],
      edits: [{ op: "set", path: [...path, "isobands"], value: "json:isobands/temperature-condition.json" }] });
  });

  it("limits written in the layer itself, or a layer without either file: nothing to copy", () => {
    expect(scaleCopyPlan(P, path, { isobands: [{ lolimit: 0 }] }, undefined, undefined)).toEqual({ ok: false, reason: "The layer's limits and stylesheet are not in files of their own: nothing to copy" });
  });
});
