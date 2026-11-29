import { describe, expect, it } from "vitest";
import { fmtBbox, panBbox, parseBbox, zoomBbox } from "../src/preview/mapView";

const b: [number, number, number, number] = [0, 0, 2000, 1000];

describe("the preview's map box", () => {
  it("parses x1,y1,x2,y2; anything else is undefined", () => {
    expect(parseBbox("0,0,2000,1000")).toEqual(b);
    expect(parseBbox("1,2,3")).toBeUndefined();
    expect(parseBbox(null)).toBeUndefined();
    expect(fmtBbox([0.123456, 1, 2.5, 3])).toBe("0.12,1,2.5,3");
  });
  it("dragging the map right and down by pixels shows ground west and north", () => {
    expect(panBbox(b, 100, 50, 200, 100)).toEqual([-1000, 500, 1000, 1500]);
  });
  it("zooming keeps the point under the pointer; by 2 at the centre halves the box", () => {
    expect(zoomBbox(b, 2, 0.5, 0.5)).toEqual([500, 250, 1500, 750]);
    expect(zoomBbox(b, 2, 0, 0)).toEqual([0, 500, 1000, 1000]);
    expect(zoomBbox(b, 0.5, 0.5, 0.5)).toEqual([-1000, -500, 3000, 1500]);
  });
});
