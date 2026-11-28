import { describe, expect, it } from "vitest";
import { applyJsonEdits, stackEdits, type JsonValue } from "../src/index.js";

const product: JsonValue = { views: [{ qid: "page", layers: [
  { qid: "a" }, { qid: "b" }, { qid: "c" }, { qid: "d", layer_type: "group", layers: [{ qid: "e" }, { qid: "f" }] },
] }] };
const order = (edits: unknown, path: (string | number)[] = ["views", 0, "layers"]) => {
  const r = applyJsonEdits(JSON.stringify(product), edits as never);
  if (!r.ok) throw new Error(r.reason);
  let v = JSON.parse(r.text) as JsonValue;
  for (const k of path) v = (v as Record<string, JsonValue>)[k as string]!;
  return (v as { qid: string }[]).map((l) => l.qid);
};
const ok = (r: ReturnType<typeof stackEdits>) => { if (!r.ok) throw new Error(r.reason); return r.edits; };

describe("stacking order", () => {
  it("front and back move the selection to the end or the start of its group's layers, keeping their order", () => {
    expect(order(ok(stackEdits(product, ["a", "c"], "front")))).toEqual(["b", "d", "a", "c"]);
    expect(order(ok(stackEdits(product, ["c", "d"], "back")))).toEqual(["c", "d", "a", "b"]);
  });
  it("forward and backward step past one neighbour", () => {
    expect(order(ok(stackEdits(product, ["a"], "forward")))).toEqual(["b", "a", "c", "d"]);
    expect(order(ok(stackEdits(product, ["a", "b"], "forward")))).toEqual(["c", "a", "b", "d"]);
    expect(order(ok(stackEdits(product, ["c"], "backward")))).toEqual(["a", "c", "b", "d"]);
    expect(order(ok(stackEdits(product, ["e"], "forward")), ["views", 0, "layers", 3, "layers"])).toEqual(["f", "e"]);
  });
  it("already there: no edits; items of different groups are refused", () => {
    expect(ok(stackEdits(product, ["d"], "front"))).toEqual([]);
    expect(ok(stackEdits(product, ["a"], "backward"))).toEqual([]);
    expect(stackEdits(product, ["a", "e"], "front")).toEqual({ ok: false, reason: "Arrange the items of one group at a time" });
    expect(stackEdits(product, ["page"], "front")).toMatchObject({ ok: false });
  });
});
