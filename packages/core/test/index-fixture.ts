import { fixture } from "./fixtures.js";
import { openCheckout } from "../src/tree/tree.js";

const CSS = ".cold { fill: #0000ff; }\n.warm { fill: #ff0000; }\n";

export function indexFixture() {
  const { fs } = fixture({
    "wms/customers/fmi/products/a.json": { title: "A", views: [{ layers: ["json:common.json"] }] },
    "wms/customers/fmi/products/c.json": {
      views: [{ layers: [{ qid: "l1", layer_type: "map", parameter: "Temperature", producer: "ECMWF" }] }],
      variants: [{ name: "fmi:c1", title: "C1" }, { name: "fmi:c2", title: "C2", "l1.layers": "json:only-variant.json" }],
    },
    "wms/customers/other/products/x.json": { views: [{ layers: [{ layer_type: "map", parameter: "Temperature" }] }] },
    "wms/customers/fmi/layers/common.json": { layer_type: "map", parameter: "Pressure", css: "temp.css" },
    "wms/customers/fmi/layers/only-variant.json": [],
    "wms/customers/fmi/layers/temp.css": CSS,
    "wms/customers/fmi/layers/temp-copy.css": CSS,
    "wms/resources/shared.css": ".b { fill: blue; }\n",
    "dali/customers/fmi/products/gap.json": {
      views: [
        {
          layers: [
            {
              qid: "t",
              layer_type: "isoband",
              css: "temp.css",
              isobands: [
                { qid: "t1", hilimit: 0, attributes: { class: "cold" } },
                { qid: "t2", lolimit: 1, attributes: { class: "warm" } },
              ],
            },
          ],
        },
      ],
    },
    "dali/customers/fmi/layers/temp.css": CSS,
  });
  return openCheckout(fs, "/conf");
}
