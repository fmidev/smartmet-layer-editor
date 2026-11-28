import { describe, expect, it } from "vitest";
import { alignDeltas, snapDelta, type AlignBox } from "../src/index.js";

const a: AlignBox = { qid: "a", x: 10, y: 10, w: 20, h: 10 };
const b: AlignBox = { qid: "b", x: 50, y: 30, w: 40, h: 20 };
const c: AlignBox = { qid: "c", x: 100, y: 5, w: 10, h: 40 };
const page = { x: 0, y: 0, w: 200, h: 100 };

describe("align and distribute", () => {
  it("aligns edges and centres to the selection's outer box", () => {
    expect(alignDeltas([a, b, c], "left", page)).toEqual({ a: [0, 0], b: [-40, 0], c: [-90, 0] });
    expect(alignDeltas([a, b, c], "right", page)).toEqual({ a: [80, 0], b: [20, 0], c: [0, 0] });
    expect(alignDeltas([a, b, c], "hcenter", page)).toEqual({ a: [40, 0], b: [-10, 0], c: [-45, 0] });
    expect(alignDeltas([a, b, c], "top", page)).toEqual({ a: [0, -5], b: [0, -25], c: [0, 0] });
    expect(alignDeltas([a, b, c], "bottom", page)).toEqual({ a: [0, 30], b: [0, 0], c: [0, 5] });
    expect(alignDeltas([a, b, c], "vcenter", page)).toEqual({ a: [0, 12.5], b: [0, -12.5], c: [0, 2.5] });
  });
  it("one item aligns to the page", () => {
    expect(alignDeltas([b], "left", page)).toEqual({ b: [-50, 0] });
    expect(alignDeltas([b], "hcenter", page)).toEqual({ b: [30, 0] });
    expect(alignDeltas([b], "bottom", page)).toEqual({ b: [0, 50] });
  });
  it("distributes with equal gaps between neighbours, the outermost staying put", () => {
    // horizontally: a 10..30, b 50..90, c 100..110 → total width 70 in a span of 100: gaps of 15
    expect(alignDeltas([c, a, b], "hdistribute", page)).toEqual({ a: [0, 0], b: [-5, 0], c: [0, 0] });
    // vertically by top: c 5..45, a 10..20, b 30..50 → sorted by top c, a, b; heights 40+10+20 = 70 in 45: gaps -12.5
    expect(alignDeltas([a, b, c], "vdistribute", page)).toEqual({ c: [0, 0], a: [0, 22.5], b: [0, 0] });
    // fewer than three: nothing to distribute
    expect(alignDeltas([a, b], "hdistribute", page)).toEqual({ a: [0, 0], b: [0, 0] });
  });
  it("rounds to a tenth", () => {
    const d: AlignBox = { qid: "d", x: 0.333, y: 0, w: 1, h: 1 };
    expect(alignDeltas([d], "hcenter", { x: 0, y: 0, w: 10, h: 10 })).toEqual({ d: [4.2, 0] });
  });
});

describe("snapping a drag", () => {
  const moving: AlignBox = { qid: "m", x: 10, y: 10, w: 20, h: 10 };
  it("the nearest of the moving box's edges and centre to a line within the tolerance snaps, per axis", () => {
    // left edge 10 + 38 = 48 is 2 from the line 50: snaps by +2; vertically nothing within 3
    expect(snapDelta(moving, 38, 7, [50, 120], [40], 3)).toEqual({ dx: 40, dy: 7, gx: 50 });
    // the right edge (30 + 17 = 47) is 1 from 48, the centre (20 + 17 = 37) 3 from 40: the right edge wins
    expect(snapDelta(moving, 17, 0, [48, 40], [], 3)).toEqual({ dx: 18, dy: 0, gx: 48 });
    // vertically: the bottom 20 + 9 = 29 is 1 from 30
    expect(snapDelta(moving, 0, 9, [], [30], 3)).toEqual({ dx: 0, dy: 10, gy: 30 });
  });
  it("nothing within the tolerance: the drag as it is", () => {
    expect(snapDelta(moving, 5, 5, [100], [100], 3)).toEqual({ dx: 5, dy: 5 });
  });
});
