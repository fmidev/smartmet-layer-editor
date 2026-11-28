import { describe, expect, it } from "vitest";
import { pasteLayers, type JsonValue } from "../src/index.js";

const target: JsonValue = { views: [{ qid: "page", layers: [{ qid: "a", layer_type: "image" }, { qid: "b", layer_type: "textblock" }] }] };
type L = { [k: string]: JsonValue };

describe("paste layers", () => {
  it("names in use get free ones, repeat sets inside follow; moved by the offset", () => {
    const out = pasteLayers(target, [
      { qid: "a", layer_type: "image", x: 5, y: 5 },
      { qid: "r", layer_type: "repeat", count: 2, copies: [{}, { set: { "b.text": "x" } }], layers: [{ qid: "b", layer_type: "textblock" }] },
    ], [10, 10]) as L[];
    expect(out[0]).toEqual({ qid: "a_2", layer_type: "image", x: 15, y: 15 });
    expect(out[1]).toMatchObject({ qid: "r", x: 10, y: 10, copies: [{}, { set: { "b_2.text": "x" } }], layers: [{ qid: "b_2" }] });
  });
  it("two pasted layers of one name both get their own; no offset leaves positions", () => {
    const out = pasteLayers(target, [{ qid: "c", layer_type: "image", x: 1 }, { qid: "c", layer_type: "image", x: 2 }], [0, 0]) as L[];
    expect(out.map((l) => [l.qid, l.x])).toEqual([["c", 1], ["c_2", 2]]);
  });
  it("a drawn tag moves by a translation; a layer without a position of its own is pasted as it is", () => {
    const out = pasteLayers(target, [{ qid: "t", tag: "g", layers: [{ tag: "rect" }] }, { qid: "i", layer_type: "isoband" }], [10, 10]) as L[];
    expect(out[0]).toEqual({ qid: "t", tag: "g", layers: [{ tag: "rect" }], attributes: { transform: "translate(10,10)" } });
    expect(out[1]).toEqual({ qid: "i", layer_type: "isoband" });
  });
});
