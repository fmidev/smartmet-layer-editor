import { describe, expect, it } from "vitest";
import { moveArea, type JsonValue } from "../src/index.js";

const area = { projection: { crs: "EPSG:3067", x1: 400000, y1: 6800000, x2: 600000, y2: 7100000 } };
type A = { projection: { x1: number; y1: number; x2: number; y2: number; crs: string } };

describe("moving a map's area", () => {
  it("dragging the content right and down shows ground further west and north", () => {
    // a 200 x 300 block: 1000 m per unit both ways
    const r = moveArea(area, { pan: [10, 20] }, 200, 300) as A;
    expect(r.projection).toEqual({ crs: "EPSG:3067", x1: 390000, x2: 590000, y1: 6820000, y2: 7120000 });
  });
  it("zooming in shows less ground about the centre; out more", () => {
    const r = moveArea(area, { zoom: 2 }, 200, 300) as A;
    expect(r.projection).toMatchObject({ x1: 450000, x2: 550000, y1: 6875000, y2: 7025000 });
    const o = moveArea(area, { zoom: 0.5 }, 200, 300) as A;
    expect(o.projection).toMatchObject({ x1: 300000, x2: 700000 });
  });
  it("the other keys of the area stay; a preset's grid too", () => {
    const withGrid: JsonValue = { grid: { producer: "pal", cell_m: 7490 }, projection: { ...area.projection, bboxcrs: "EPSG:3067" } };
    expect(moveArea(withGrid, { pan: [0, 0] }, 200, 300)).toEqual(withGrid);
  });
  it("an area by its centre, or a block without a size, cannot be moved here", () => {
    expect(moveArea({ projection: { crs: "EPSG:3067", cx: 25, cy: 64, resolution: 2 } }, { pan: [1, 0] }, 200, 300))
      .toEqual({ problem: "The area is given by its centre and resolution: change cx, cy and resolution in its settings" });
    expect(moveArea(area, { pan: [1, 0] }, 0, 300)).toEqual({ problem: "The map has no width and height" });
  });
});
