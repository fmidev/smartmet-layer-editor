import { describe, expect, it } from "vitest";
import { areaShape, projectionOf } from "../src/areaBounds.js";

describe("area preset bounds", () => {
  it("EPSG:3067 and KKJ tmerc round-trip and give Finnish coordinates", () => {
    for (const crs of ["EPSG:3067", "+proj=tmerc +lat_0=0 +lon_0=27 +k=1 +x_0=3500000 +y_0=0 +ellps=intl +units=m +no_defs"]) {
      const p = projectionOf(crs)!;
      const [x, y] = p.forward(25.47, 65.01);
      const [lon, lat] = p.inverse(x, y);
      expect(lon).toBeCloseTo(25.47, 6);
      expect(lat).toBeCloseTo(65.01, 6);
    }
    // Helsinki in EPSG:3067 is about (385 600, 6 672 000)
    const [x, y] = projectionOf("EPSG:3067")!.forward(24.94, 60.17);
    expect(Math.abs(x - 385600)).toBeLessThan(3000);
    expect(Math.abs(y - 6672000)).toBeLessThan(3000);
  });

  it("a regional area: the Savo box covers Iisalmi and Kuopio, not Helsinki", () => {
    const s = areaShape({ crs: "EPSG:3067", bboxcrs: "EPSG:3067", x1: 420000, y1: 6800000, x2: 690000, y2: 7090000 })!;
    const [w, so, e, n] = s.bounds;
    const inside = (lon: number, lat: number) => lon > w && lon < e && lat > so && lat < n;
    expect(inside(27.2, 63.55)).toBe(true);
    expect(inside(27.68, 62.89)).toBe(true);
    expect(inside(24.94, 60.17)).toBe(false);
    expect(s.aspect).toBeCloseTo(290 / 270, 1);
  });

  it("a polar stereographic area with a geographic box (skandinavia), and Finland", () => {
    const sk = areaShape({ crs: "+proj=stere +lat_0=90 +lat_ts=60 +lon_0=23 +R=6371220 +units=m +no_defs", bboxcrs: "EPSG:4326", x1: 2.04, y1: 50.03, x2: 41.94, y2: 71.47 })!;
    expect(sk.bounds).toEqual([2.04, 50.03, 41.94, 71.47]);
    expect(sk.aspect).toBeGreaterThan(0.5);
    expect(sk.aspect).toBeLessThan(2);
    const fi = areaShape({ crs: "+proj=tmerc +lat_0=0 +lon_0=27 +k=1 +x_0=3500000 +y_0=0 +ellps=intl +units=m +no_defs", x1: 2951103.191, y1: 6469337.283, x2: 3888608.889, y2: 8006248.58 })!;
    expect(fi.bounds[1]).toBeLessThan(59.8);
    expect(fi.bounds[3]).toBeGreaterThan(70.1);
    expect(fi.aspect).toBeCloseTo(1537 / 937.5, 1);
  });

  it("an unknown CRS or a missing box: no shape", () => {
    expect(areaShape({ crs: "EPSG:3857", x1: 0, y1: 0, x2: 1, y2: 1 })).toBeUndefined();
    expect(areaShape({ crs: "EPSG:3067" })).toBeUndefined();
  });
});
