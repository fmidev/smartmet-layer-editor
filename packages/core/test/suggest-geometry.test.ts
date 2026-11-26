import { describe, expect, it } from "vitest";
import { jaggedness, pathRings, ringArea, speckles } from "../src/index.js";

describe("contour geometry", () => {
  it("rings of path data, absolute and relative, curves flagged", () => {
    const r = pathRings("M0 0L10 0 10 10Z m20 0 l5 0 0 5 z M0 50 C 1 1 2 2 3 3");
    expect(r).toHaveLength(3);
    expect(r[0]).toEqual({ points: [[0, 0], [10, 0], [10, 10]], closed: true, curved: false });
    expect(r[1]!.points).toEqual([[20, 0], [25, 0], [25, 5]]);
    expect(r[2]).toMatchObject({ curved: true, closed: false });
    expect(pathRings("M0,0H10V10H0Z")[0]!.points).toEqual([[0, 0], [10, 0], [10, 10], [0, 10]]);
  });
  it("areas and speckles", () => {
    expect(ringArea(pathRings("M0 0H10V10H0Z")[0]!)).toBe(100);
    expect(ringArea(pathRings("M0 0H10V10H0Z")[0]!, 2)).toBe(400);
    expect(speckles(pathRings("M0 0H2V2H0Z M10 10H20V20H10Z M0 0H1V1"))).toEqual({ count: 1, area: 4 });
  });
  it("a zigzag is jagged; a circle is not; curves are skipped", () => {
    const zig = "M0 0 " + Array.from({ length: 60 }, (_, i) => `L${i * 2} ${i % 2 ? 3 : 0}`).join(" ");
    const circle = "M" + Array.from({ length: 60 }, (_, i) => `${50 + 40 * Math.cos(i / 60 * 2 * Math.PI)} ${50 + 40 * Math.sin(i / 60 * 2 * Math.PI)}`).join(" L") + " Z";
    expect(jaggedness(pathRings(zig)).ratio).toBeGreaterThan(1.5);
    const c = jaggedness(pathRings(circle));
    expect(c.rings).toBe(1);
    expect(c.ratio).toBeLessThan(1.02);
    expect(jaggedness(pathRings("M0 0 C 1 1 2 2 300 300 C 1 1 2 2 0 600 C 1 1 2 2 5 5 C 1 1 2 2 4 4 C 1 1 2 2 3 3 Z")).rings).toBe(0);
  });
});
