import { pressTree, type JsonValue } from "@smartmet-layer-editor/core";
import { describe, expect, it, vi } from "vitest";
import { analyseLayout, pageFamilies } from "../src/press/layout";
import { qidIndex } from "../src/press/select";

const NS = "http://www.w3.org/2000/svg";
type Rect = [number, number, number, number];

/** A page from markup; boxes by element id: [x, y, w, h] in page units (the screen is the page here). */
function page(markup: string, rects: Record<string, Rect>, bboxes: Record<string, Rect> = {}): SVGSVGElement {
  const host = document.createElement("div");
  host.innerHTML = `<svg xmlns="${NS}" viewBox="0 0 400 400" width="400" height="400">${markup}</svg>`;
  document.body.replaceChildren(host);
  const svg = host.querySelector("svg") as SVGSVGElement;
  const box = ([x, y, w, h]: Rect) => ({ left: x, top: y, width: w, height: h, right: x + w, bottom: y + h, x, y, toJSON: () => ({}) }) as DOMRect;
  svg.getBoundingClientRect = () => box([0, 0, 400, 400]);
  Object.defineProperty(svg, "viewBox", { value: { baseVal: { x: 0, y: 0, width: 400, height: 400 } } });
  for (const el of svg.querySelectorAll("*")) {
    const r = rects[el.id];
    el.getBoundingClientRect = () => box(r ?? [0, 0, 0, 0]);
    const b = bboxes[el.id];
    (el as unknown as { getBBox: () => DOMRect }).getBBox = () => box(b ?? r ?? [0, 0, 0, 0]);
  }
  return svg;
}
const run = (svg: SVGSVGElement, root: JsonValue, approximateText = false, areas?: { name: string; gridProducer?: string }[]) =>
  analyseLayout({ svg, root, index: qidIndex(pressTree(root)), approximateText, ...(areas ? { areas } : {}) });

describe("layout analysis", () => {
  it("overlapping items of different towns, named; the items of one town may overlap", () => {
    const root: JsonValue = { views: [{ layers: [{ qid: "map", layer_type: "weathermap", towns: [{ name: "Helsinki", longitude: 25, latitude: 60 }, { name: "Espoo", longitude: 24.7, latitude: 60.2 }, { name: "Oulu", longitude: 25, latitude: 65 }] }] }] };
    const svg = page(`<g data-qid="map"><g data-qid="map.towns">
      <g data-qid="map.towns/0"><use id="u0"/><text id="t0">-1</text></g>
      <g data-qid="map.towns/1"><use id="u1"/><text id="t1">-2</text></g>
      <g data-qid="map.towns/2"><use id="u2"/></g></g></g>`,
    { u0: [100, 100, 20, 20], t0: [100, 112, 12, 10], u1: [105, 104, 20, 20], t1: [105, 118, 12, 10], u2: [300, 300, 20, 20] });
    const s = run(svg, root, true);
    expect(s).toHaveLength(1);
    expect(s[0]).toMatchObject({ kind: "overlap", group: "map", basis: "computed", approximate: true, path: ["views", 0, "layers", 0] });
    expect(s[0]!.detail).toMatch(/Helsinki and Espoo/);
    expect(s[0]!.edits).toBeUndefined();
  });

  it("the layers of a station drawn over each other are not overlaps", () => {
    const root: JsonValue = { views: [{ layers: [{ qid: "arrows", layer_type: "arrow" }, { qid: "pg", layer_type: "pointgrid", locations: [{ name: "A" }] }] }] };
    const svg = page(`<g data-qid="arrows"><use id="a"/></g><g data-qid="pg"><g data-qid="pg/0"><text id="t">5</text></g></g>`, { a: [100, 100, 20, 20], t: [104, 104, 10, 10] });
    expect(run(svg, root)).toEqual([]);
  });

  it("overlaps in a pointgrid: thinning by distance, sized by the larger boxes", () => {
    const root: JsonValue = { views: [{ layers: [{ qid: "pg", layer_type: "pointgrid", locations: [{ name: "Helsinki" }, { name: "Espoo" }] }] }] };
    const svg = page(`<g data-qid="pg"><g data-qid="pg/0"><use id="a"/></g><g data-qid="pg/1"><use id="b"/></g></g>`, { a: [100, 100, 20, 18], b: [105, 104, 21.5, 18] });
    const s = run(svg, root);
    expect(s[0]).toMatchObject({ kind: "overlap", edits: [{ op: "set", path: ["views", 0, "layers", 0, "thin"], value: { by: "any", dx: 22, dy: 18 } }], editLabel: "pg: thin by distance" });
    expect(s[0]!.detail).toMatch(/Helsinki and Espoo.*more important towns first/);
  });

  it("a table: texts of neighbouring columns that collide, and names that run into the first column", () => {
    const table = (cells: JsonValue): JsonValue => ({ views: [{ layers: [{ qid: "t", layer_type: "table", x: 20, y: 0, times: { days: [0, 1] }, locations: [{ name: "Helsinki" }],
      geometry: { column_width: 14, header_column_width: 30 }, cells }] }] });
    // "-12" of the first column runs 4 points into "-2" of the second
    const cols = page(`<g data-qid="t"><text id="n">Oulu</text><text id="a">-12</text><text id="b">-2</text></g>`, {},
      { n: [20, 10, 20, 10], a: [50, 10, 18, 10], b: [64, 10, 12, 10] });
    expect(run(cols, table([{ type: "number" }])).map((x) => [x.title, x.edits])).toEqual([
      ["Texts of neighbouring columns overlap", [{ op: "set", path: ["views", 0, "layers", 0, "geometry", "column_width"], value: 19 }]]]);
    // a long name runs 4 points into the first cell
    const names = page(`<g data-qid="t"><text id="n">Helsinki-Vantaa</text><text id="a">-1</text><text id="b">-2</text></g>`, {},
      { n: [20, 10, 36, 10], a: [52, 10, 10, 10], b: [66, 10, 10, 10] });
    expect(run(names, table([{ type: "number" }])).map((x) => [x.title, x.edits])).toEqual([
      ["Names are wider than the name column", [{ op: "set", path: ["views", 0, "layers", 0, "geometry", "header_column_width"], value: 35 }]]]);
  });

  it("converted layouts are not flagged: cells placed with dx past the names, numbers centred on the column lines", () => {
    // no name column: the cells are 57.5 and 74 points into each 32-point step, the names before them
    const dx: JsonValue = { views: [{ layers: [{ qid: "t", layer_type: "table", x: 0, y: 0, times: { days: [1, 2] }, locations: [{ name: "Kiuruvesi" }],
      geometry: { column_width: 32 }, cells: [{ type: "symbol", dx: 57.5 }, { type: "number", parameter: "Temperature", dx: 74 }] }] }] };
    const p1 = page(`<g data-qid="t"><text id="n">Kiuruvesi</text><text id="a">-2</text><text id="b">-4</text></g>`, {},
      { n: [0, 10, 45, 10], a: [70, 10, 10, 10], b: [102, 10, 10, 10] });
    expect(run(p1, dx)).toEqual([]);
    // the numbers centred on the column lines: 0, 113, 226
    const lines: JsonValue = { views: [{ layers: [{ qid: "w", layer_type: "table", x: 0, y: 0, times: { days: [1, 1, 2] }, locations: [{ name: "x" }],
      geometry: { column_width: 113 }, cells: [{ type: "number", parameter: "WindSpeedMS" }] }] }] };
    const p2 = page(`<g data-qid="w"><text id="a">5</text><text id="b">7</text><text id="c">6</text></g>`, {},
      { a: [-2.5, 10, 5, 10], b: [110.5, 10, 5, 10], c: [223.5, 10, 5, 10] });
    expect(run(p2, lines)).toEqual([]);
  });

  it("a temperature table: a winter value (a sign and two digits) that would not fit its column", () => {
    const table = (cw: number): JsonValue => ({ views: [{ layers: [{ qid: "t", layer_type: "table", x: 20, y: 0, times: { days: [0, 1] }, locations: [{ name: "Oulu" }],
      geometry: { column_width: cw, header_column_width: 30 }, cells: [{ type: "number", parameter: "Temperature" }] }] }] });
    // today's values fit: "+1" 10 wide, centred in its column
    const svg = page(`<g data-qid="t"><text id="a" text-anchor="middle">+1</text><text id="b" text-anchor="middle">-2</text></g>`, {},
      { a: [52, 10, 10, 10], b: [66, 10, 10, 10] });
    const measure = (_t: SVGTextElement, text: string) => 6 * text.length;
    const s = analyseLayout({ svg, root: table(14), index: qidIndex(pressTree(table(14))), approximateText: false, measure });
    expect(s.map((x) => [x.title, x.detail, x.edits])).toEqual([["Winter values would overlap their neighbours",
      "A value like -25 needs about 18 points and would run 4 points into the next column; the columns are 14: columns of 19 hold it.",
      [{ op: "set", path: ["views", 0, "layers", 0, "geometry", "column_width"], value: 19 }]]]);
    // wide columns: no warning; a table of other values: not measured
    const svg24 = page(`<g data-qid="t"><text id="a" text-anchor="middle">+1</text><text id="b" text-anchor="middle">-2</text></g>`, {},
      { a: [57, 10, 10, 10], b: [81, 10, 10, 10] });
    const wide = analyseLayout({ svg: svg24, root: table(24), index: qidIndex(pressTree(table(24))), approximateText: false, measure });
    expect(wide).toEqual([]);
  });

  it("map temperatures: winter values (-25) at neighbouring towns that would overlap", () => {
    const root: JsonValue = { views: [{ layers: [{ qid: "m", layer_type: "weathermap", towns: [{ name: "Iisalmi" }, { name: "Kuopio" }] }] }] };
    // today: "+1" and "-2" side by side, apart; a winter value is 18 wide, centred on each
    const svg = page(`<g data-qid="m"><g data-qid="m.towns1"><g data-qid="m.towns1/0"><text id="a" text-anchor="middle">+1</text></g>
      <g data-qid="m.towns1/1"><text id="b" text-anchor="middle">-2</text></g></g></g>`, { a: [10, 10, 12, 8], b: [26, 10, 12, 8] });
    const measure = (_t: SVGTextElement, text: string) => 6 * text.length;
    const s = analyseLayout({ svg, root, index: qidIndex(pressTree(root)), approximateText: false, measure });
    expect(s.map((x) => [x.title, x.detail])).toEqual([["Winter values would overlap",
      "At Iisalmi and Kuopio a value like -25 (about 18 points) would overlap its neighbour. Use a smaller font or symbol scale, or move one town with dx/dy."]]);
    // far enough apart: nothing
    const apart = page(`<g data-qid="m"><g data-qid="m.towns1"><g data-qid="m.towns1/0"><text id="a" text-anchor="middle">+1</text></g>
      <g data-qid="m.towns1/1"><text id="b" text-anchor="middle">-2</text></g></g></g>`, { a: [10, 10, 12, 8], b: [40, 10, 12, 8] });
    expect(analyseLayout({ svg: apart, root, index: qidIndex(pressTree(root)), approximateText: false, measure })).toEqual([]);
  });

  it("a time text of full weekday names: the longest of the language that would run into its neighbour", () => {
    const root: JsonValue = { language: "fi", views: [{ layers: [{ qid: "day", layer_type: "timetext", format: "%A %-d.%-m.", x: 10, y: 40 },
      { qid: "logo", layer_type: "image", x: 80, y: 40 }] }] };
    const svg = page(`<text id="t" data-qid="day">sunnuntai 29.11.</text><use id="l" data-qid="logo"/>`, { t: [10, 40, 60, 8], l: [80, 40, 10, 8] });
    const measure = (_t: SVGTextElement, text: string) => 6 * text.length;
    const s = analyseLayout({ svg, root, index: qidIndex(pressTree(root)), approximateText: false, measure });
    expect(s.map((x) => [x.title, x.detail])).toEqual([["The longest weekday would run into logo",
      "\"keskiviikko 29.11.\" needs about 108 points from where the text starts. Move logo, or the text, or use a shorter format (%a)."]]);
  });

  it("a text block: lines wider than the box get a smaller font; long words hyphenation", () => {
    const root: JsonValue = { language: "fi", views: [{ layers: [{ qid: "tx", layer_type: "textblock", x: 10, y: 10, width: 100, attributes: { "font-size": "12px" } }] }] };
    const svg = page(`<g data-qid="tx"><text id="l1">Sääennuste</text><text id="l2">lyhyt rivi</text></g>`, {}, { l1: [10, 10, 125, 12], l2: [10, 24, 60, 12] });
    const s = run(svg, root);
    expect(s[0]).toMatchObject({ title: "Lines are wider than the text box", edits: [{ op: "set", path: ["views", 0, "layers", 0, "attributes", "font-size"], value: "9.5px" }] });
    expect(s[1]).toMatchObject({ title: "Hyphenate long words", basis: "convention", edits: [{ op: "set", path: ["views", 0, "layers", 0, "hyphenate"], value: "qdpress" }] });
    // inside the box: nothing
    expect(run(page(`<g data-qid="tx"><text id="l1">Sää</text></g>`, {}, { l1: [10, 10, 50, 12] }), root)).toEqual([]);
  });

  it("jagged contours and speckles of a weathermap contour; the pal grid keeps its speckles", () => {
    const zig = "M0 0 " + Array.from({ length: 60 }, (_, i) => `L${i * 2} ${i % 2 ? 3 : 0}`).join(" ");
    const specks = Array.from({ length: 40 }, (_, i) => `M${i * 10} 200 h2 v2 h-2 z`).join(" ");
    const root = (area: string): JsonValue => ({ views: [{ layers: [{ qid: "map", layer_type: "weathermap", area, contours: [{ parameter: "Temperature" }] }] }] });
    const svg = page(`<defs><path id="p" d="${zig} ${specks}"/></defs><g data-qid="map"><g data-qid="map.contour1"><g data-qid="map.contour1.isobands"><use href="#p"/></g></g></g>`, {});
    const europe = run(svg, root("europe"), false, [{ name: "europe", gridProducer: "ecmwf_eurooppa_pinta_xh" }]);
    expect(europe.map((x) => x.kind)).toEqual(["jagged", "speckles"]);
    expect(europe[0]).toMatchObject({ group: "map.contour1", path: ["views", 0, "layers", 0, "contours", 0],
      edits: [{ op: "set", path: ["views", 0, "layers", 0, "contours", 0, "smoothing"], value: { filter: { bezier: { accuracy: 2, maxdepth: 8 } } } }] });
    expect(europe[1]!.title).toBe("40 specks smaller than 20 px²");
    const pal = run(svg, root("finland"), false, [{ name: "finland", gridProducer: "pal_skandinavia" }]);
    expect(pal.map((x) => x.kind)).toEqual(["jagged"]);
  });

  it("the page's font families, generic ones left out", () => {
    const svg = page(`<text id="a" style="font-family: Roboto, sans-serif">x</text><text id="b" style="font-family: serif">y</text>`, {});
    vi.spyOn(window, "getComputedStyle").mockImplementation((el) => ({ fontFamily: (el as HTMLElement).style.fontFamily }) as CSSStyleDeclaration);
    expect(pageFamilies(svg)).toEqual(["Roboto"]);
    vi.restoreAllMocks();
  });
});
