import { describe, expect, it } from "vitest";
import { applyJsonEdits, duplicateEdits, type JsonValue } from "../src/index.js";

const product: JsonValue = { views: [{ qid: "page", layers: [
  { qid: "map", layer_type: "weathermap", x: 20, y: 60, width: 160, contours: [{ qid: "t", parameter: "Temperature" }] },
  { qid: "g", layer_type: "group", x: 5, y: 5, layers: [{ qid: "txt", layer_type: "timetext", x: 0, y: 10 }] },
  { qid: "map_2", layer_type: "timetext", x: 1, y: 1 },
] }] };
const apply = (r: ReturnType<typeof duplicateEdits>) => {
  if (!r.ok) throw new Error(r.reason);
  const out = applyJsonEdits(JSON.stringify(product), r.edits);
  if (!out.ok) throw new Error(out.reason);
  return JSON.parse(out.text) as { views: { layers: { qid: string; x: number; layers?: { qid: string }[]; contours?: { qid: string }[] }[] }[] };
};

describe("duplicate a press layer", () => {
  it("right after the original, beside it, with new qids", () => {
    const r = duplicateEdits(product, "map");
    expect(r.ok && r.qid).toBe("map_3");
    const l = apply(r).views[0]!.layers;
    expect(l.map((x) => x.qid)).toEqual(["map", "map_3", "g", "map_2"]);
    expect(l[1]!.x).toBe(190);
    expect(l[1]!.contours![0]!.qid).toBe("t"); // part names are local to the block
  });
  it("a group: its inner layers get new qids too; without a width it moves 20", () => {
    const l = apply(duplicateEdits(product, "g")).views[0]!.layers;
    expect(l[2]).toMatchObject({ qid: "g_2", x: 25, layers: [{ qid: "txt_2" }] });
  });
  it("an unknown qid is refused", () => {
    expect(duplicateEdits(product, "nope")).toMatchObject({ ok: false });
  });

  it("a time step of a segment keeps its pointgrid thinning group (the steps share one point list)", () => {
    const seg = { views: [{ qid: "page", layers: [
      { qid: "seg_1", layer_type: "pointgrid", x: 0, width: 50, thin: { distance: 10, group: "seg" } },
    ] }] };
    const r = duplicateEdits(seg, "seg_1");
    if (!r.ok) throw new Error(r.reason);
    const e = r.edits[0]!;
    const ins = (e.op === "insert" ? e.value : {}) as { [k: string]: JsonValue };
    expect(ins.qid).toBe("seg_2");
    expect(ins.thin).toEqual({ distance: 10, group: "seg" });
  });
});
