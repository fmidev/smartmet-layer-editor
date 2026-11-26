import type { JsonValue } from "@smartmet-layer-editor/core";
import { describe, expect, it } from "vitest";
import { classAreas, contourTargets, coverageBands, coverageFindings, extremesFindings, sizeFindings, substitutionsFor } from "../src/press/probes";

const raw: JsonValue = { views: [{ layers: [
  { qid: "map", layer_type: "weathermap", width: 100, height: 80, contours: [{ parameter: "Temperature", isobands: "json:isobands/t.json", smoothing: "shape2ps" }] },
  { qid: "iso", layer_type: "isoband", parameter: "Pressure", isobands: "json:isobands/p.json" },
  { layer_type: "isoband", parameter: "X", isobands: [] },
] }] };
const bands = (lims: number[]) => lims.slice(0, -1).map((lo, i) => ({ lolimit: lo, hilimit: lims[i + 1]!, attributes: { class: `T_${lo}` } }));
const resolved: JsonValue = { views: [{ layers: [
  { qid: "map", layer_type: "weathermap", width: 100, height: 80, contours: [{ parameter: "Temperature", isobands: bands([0, 5, 10, 15, 20, 25, 30]), smoothing: "shape2ps" }] },
  { qid: "iso", layer_type: "isoband", parameter: "Pressure", isobands: bands([990, 1000, 1010]) },
  { layer_type: "isoband", parameter: "X", isobands: [] },
] }] };

const square = (x: number, y: number, s: number) => `M${x} ${y} H${x + s} V${y + s} H${x} Z`;
const svg = (body: string) => `<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink">${body}</svg>`;

describe("probe renders", () => {
  it("contour targets: weathermap entries and isoband layers with a qid, resolved", () => {
    const t = contourTargets(raw, resolved);
    expect(t.map((x) => [x.group, x.mark, x.kind, x.path])).toEqual([
      ["map.contour1", "map.contour1.isobands", "weathermap", ["views", 0, "layers", 0, "contours", 0]],
      ["iso", "iso", "layer", ["views", 0, "layers", 1]],
    ]);
    expect(contourTargets(raw, undefined)).toEqual([]);
  });

  it("substitutions: the whole contour list of a block, members of a layer; null removes", () => {
    const [w, l] = contourTargets(raw, resolved);
    const s = substitutionsFor(w!, resolved, { smoothing: null });
    expect(Object.keys(s)).toEqual(["map.contours"]);
    expect((s["map.contours"] as JsonValue[])[0]).not.toHaveProperty("smoothing");
    expect(JSON.stringify(s)).not.toContain("json:");
    expect(substitutionsFor(l!, resolved, { smoother: null, isobands: [] })).toEqual({ "iso.smoother": null, "iso.isobands": [] });
  });

  it("class areas: paths and uses of paths, holes subtracted, within a mark", () => {
    const text = svg(`<defs><path id="p" d="${square(0, 0, 10)} M2 2 V4 H4 V2 Z"/></defs>
      <g data-qid="map.contour1.isobands"><use class="a" xlink:href="#p"/><path class="b" d="${square(20, 0, 5)}"/></g>
      <g data-qid="other"><path class="b" d="${square(0, 0, 100)}"/></g>`);
    expect([...classAreas(text, "map.contour1.isobands")]).toEqual([["a", 96], ["b", 25]]);
  });

  it("coverage: 40 bands over the widened range; outside, concentration, all fine", () => {
    const [w] = contourTargets(raw, resolved);
    const c = coverageBands(w!)!;
    expect(c.bands).toHaveLength(40);
    expect(c.lo).toBe(-15);
    expect(c.step).toBe(1.5);
    const areas = (f: (mid: number) => number) => new Map(Array.from({ length: 40 }, (_, k) => [`slayer_probe_${k}`, f(c.lo + (k + 0.5) * c.step)]));
    // a fifth below 0, the rest in 5..10
    const f1 = coverageFindings(w!, areas((m) => (m < 0 ? 0.2 : m >= 5 && m < 10 ? 2 : 0)), c);
    expect(f1.map((x) => x.title)).toEqual([expect.stringMatching(/^(1[5-9]|2\d) % of the map is below 0 \(Temperature\)$/), expect.stringMatching(/in 1 of 6 bands \(5…10\)$/)]);
    expect(f1[0]!.detail).toMatch(/not drawn at all/);
    expect(coverageFindings(w!, areas((m) => (m >= 0 && m < 30 ? 1 : 0)), c).map((x) => x.title)).toEqual(["The scale covers the data"]);
    expect(coverageFindings(w!, new Map(), c)[0]!.title).toBe("No data in the test range");
  });

  it("lost extremes: bands that shrink to less than half with the smoother", () => {
    const [w] = contourTargets(raw, resolved);
    const raw1 = new Map([["T_0", 50], ["T_25", 5], ["T_5", 45]]);
    expect(extremesFindings(w!, new Map([["T_0", 52], ["T_25", 1], ["T_5", 47]]), raw1)[0]!.detail).toMatch(/^25…30: 5\.0 % → 1\.0 %/);
    expect(extremesFindings(w!, raw1, raw1)[0]!.title).toBe("The smoother keeps the extremes");
  });

  it("double size: jagged or smooth contours of the mark", () => {
    const [w] = contourTargets(raw, resolved);
    const zig = "M0 0 " + Array.from({ length: 60 }, (_, i) => `L${i * 2} ${i % 2 ? 3 : 0}`).join(" ");
    expect(sizeFindings(w!, svg(`<g data-qid="map.contour1.isobands"><path class="a" d="${zig}"/></g>`), 2)[0]!.title).toBe("Jagged at 2 × the size");
    expect(sizeFindings(w!, svg(`<g data-qid="map.contour1.isobands"><path class="a" d="M0 0 C1 1 2 2 3 3"/></g>`), 2)[0]!.title).toBe("Smooth at 2 × the size");
  });
});
