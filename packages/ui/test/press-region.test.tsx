import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { JsonValue } from "@smartmet-layer-editor/core";

const apiMock = vi.fn();
const postMock = vi.fn();
vi.mock("../src/api", async (orig) => ({ ...(await orig<typeof import("../src/api")>()),
  api: (...a: unknown[]) => apiMock(...a), post: (...a: unknown[]) => postMock(...a) }));
const { DEFAULT_REGION_TOLERANCE, RegionPicker } = await import("../src/components/PressRegion");

type Obj = { [k: string]: JsonValue };
const SOURCES = { configured: true, sources: [{ id: "fi-kunnat", title: "Finnish municipalities", crs: "EPSG:3067", schema: "fminames", table: "kunnat", key: "kuntano", name: "kuntanimi", group: "maaknimi" }] };
const AREAS = { areas: [
  { key: 140, name: "Iisalmi", group: "Pohjois-Savo" }, { key: 239, name: "Keitele", group: "Pohjois-Savo" },
  { key: 91, name: "Helsinki", group: "Uusimaa" }, { key: 49, name: "Espoo", group: "Uusimaa" },
] };
const AREA = { projection: { crs: "EPSG:3067", x1: 448000, y1: 6974000, x2: 563000, y2: 7112000 }, residual: 1.5, missing: [] };
const map: Obj = { layer_type: "weathermap", qid: "m", x: 0, y: 0, width: 200, height: 240, towns: [
  { name: "Iisalmi", longitude: 27.2, latitude: 63.5, place: { x: 50, y: 90 } },
  { name: "Keitele", longitude: 26.4, latitude: 63.2, place: { x: 120, y: 40 } },
] };
const shapes = [{ name: "finland", value: "json:shapes/finland.json", file: "dali/customers/press/layers/shapes/finland.json" }];

const onPreview = vi.fn();
const onSave = vi.fn((_s: { files: unknown[]; product: unknown[]; label: string }) => Promise.resolve(true));
const show = (m: Obj = map, sh = shapes) => render(<RegionPicker customer="press" map={m} mapPath={["views", 0, "layers", 0]} shapes={sh}
  onPreview={onPreview} onSave={onSave} onClose={vi.fn()} />);

beforeEach(() => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  apiMock.mockReset(); postMock.mockReset(); onPreview.mockReset(); onSave.mockClear();
  apiMock.mockImplementation((path: string) => Promise.resolve(path === "/api/press/region-sources" ? SOURCES : path === "/api/press/regions" ? AREAS : undefined));
  postMock.mockResolvedValue({ status: 200, body: AREA });
});
afterEach(() => { cleanup(); vi.useRealTimers(); });
const settle = async () => { await act(async () => { await vi.advanceTimersByTimeAsync(600); }); };

describe("region picker", () => {
  it("lists the areas by group; a group's box picks all of it; a search filters", async () => {
    show();
    await settle();
    expect(screen.getByRole("group", { name: "Pohjois-Savo" })).toBeTruthy();
    fireEvent.click(screen.getByLabelText("All of Pohjois-Savo"));
    expect((screen.getByLabelText("Iisalmi") as HTMLInputElement).checked).toBe(true);
    expect((screen.getByLabelText("Keitele") as HTMLInputElement).checked).toBe(true);
    fireEvent.change(screen.getByLabelText("Search areas"), { target: { value: "esp" } });
    expect(screen.queryByLabelText("Helsinki")).toBeNull();
    expect(screen.getByLabelText("Espoo")).toBeTruthy();
  });

  it("fits the area to the hand-placed towns and previews the region with the shared tolerance", async () => {
    show();
    await settle();
    fireEvent.click(screen.getByLabelText("All of Pohjois-Savo"));
    await settle();
    expect(postMock).toHaveBeenLastCalledWith("/api/press/region-area", { source: "fi-kunnat", keys: [140, 239], width: 200, height: 240,
      towns: [{ longitude: 27.2, latitude: 63.5, x: 50, y: 90 }, { longitude: 26.4, latitude: 63.2, x: 120, y: 40 }] });
    expect(screen.getByText(/towns within 1.5 of their places/)).toBeTruthy();
    expect((screen.getByLabelText("Simplification (px)") as HTMLInputElement).value).toBe(String(DEFAULT_REGION_TOLERANCE));
    const region = { schema: "fminames", table: "kunnat", where: "kuntano IN (140, 239)", tolerance: DEFAULT_REGION_TOLERANCE, coverage: true };
    expect(onPreview).toHaveBeenLastCalledWith({
      "m.area": { projection: AREA.projection },
      "m.background": { map: region, attributes: { fill: "#f3e6c8" } },
      "m.overlay": [{ map: region, attributes: { fill: "none", stroke: "#ffffff", "stroke-width": "0.6" } }],
      "m.inside": region,
    });
  });

  it("Save writes the region file and points the map at it, in one save", async () => {
    show();
    await settle();
    fireEvent.click(screen.getByLabelText("All of Pohjois-Savo"));
    await settle();
    fireEvent.change(screen.getByLabelText("Region name"), { target: { value: "Ylä-Savo" } });
    fireEvent.click(screen.getByRole("button", { name: "Save region" }));
    await settle();
    const file = "dali/customers/press/layers/shapes/region-yla-savo.json";
    const ref = "json:shapes/region-yla-savo.json";
    expect(onSave).toHaveBeenCalledWith({
      files: [{ file, baseHash: "", create: `${JSON.stringify({ schema: "fminames", table: "kunnat", where: "kuntano IN (140, 239)", tolerance: DEFAULT_REGION_TOLERANCE, coverage: true }, null, 2)}\n` }],
      product: [
        { op: "set", path: ["views", 0, "layers", 0, "area"], value: { projection: AREA.projection } },
        { op: "set", path: ["views", 0, "layers", 0, "background"], value: { map: ref, attributes: { fill: "#f3e6c8" } } },
        { op: "set", path: ["views", 0, "layers", 0, "overlay"], value: [{ map: ref, attributes: { fill: "none", stroke: "#ffffff", "stroke-width": "0.6" } }] },
        { op: "set", path: ["views", 0, "layers", 0, "inside"], value: ref },
      ],
      label: "Region region-yla-savo",
    });
  });

  it("a map without a size gets the one the server derives from its towns and the region", async () => {
    postMock.mockResolvedValue({ status: 200, body: { ...AREA, size: { width: 180, height: 210 }, shift: { dx: -40, dy: -30 } } });
    const { width: _w, height: _h, ...unsized } = map;
    show(unsized);
    await settle();
    fireEvent.click(screen.getByLabelText("All of Pohjois-Savo"));
    await settle();
    expect(postMock).toHaveBeenLastCalledWith("/api/press/region-area", expect.objectContaining({ width: 0, height: 0 }));
    expect(onPreview).toHaveBeenLastCalledWith(expect.objectContaining({ "m.width": 180, "m.height": 210, "m.x": -40, "m.y": -30 }));
    fireEvent.change(screen.getByLabelText("Region name"), { target: { value: "Ylä-Savo" } });
    fireEvent.click(screen.getByRole("button", { name: "Save region" }));
    await settle();
    expect(onSave.mock.calls.at(-1)![0].product).toEqual(expect.arrayContaining([
      { op: "set", path: ["views", 0, "layers", 0, "width"], value: 180 },
      { op: "set", path: ["views", 0, "layers", 0, "height"], value: 210 },
      // the block moves to the region's corner, the towns' places back: they stay where they are on the page
      { op: "set", path: ["views", 0, "layers", 0, "x"], value: -40 },
      { op: "set", path: ["views", 0, "layers", 0, "y"], value: -30 },
      { op: "set", path: ["views", 0, "layers", 0, "towns", 0, "place"], value: { x: 90, y: 120 } },
      { op: "set", path: ["views", 0, "layers", 0, "towns", 1, "place"], value: { x: 160, y: 70 } },
    ]));
  });

  it("an existing region opens with its areas, its simplification; Apply to all edits every region file", async () => {
    const regionFile = { file: "dali/customers/press/layers/shapes/region-yla-savo.json", kind: "json", hash: "h1", issues: [],
      text: JSON.stringify({ schema: "fminames", table: "kunnat", where: "kuntano IN (140)", tolerance: 9, minarea: 2, coverage: true }) };
    const other = { file: "dali/customers/press/layers/shapes/region-kymi.json", kind: "json", hash: "h2", issues: [],
      text: JSON.stringify({ schema: "fminames", table: "kunnat", where: "kuntano IN (91)", tolerance: 9, coverage: true }) };
    apiMock.mockImplementation((path: string, p?: { file?: string }) => Promise.resolve(path === "/api/press/region-sources" ? SOURCES : path === "/api/press/regions" ? AREAS
      : p?.file?.endsWith("region-yla-savo.json") ? regionFile : other));
    const regionShapes = [...shapes, { name: "region-yla-savo", value: "json:shapes/region-yla-savo.json", file: regionFile.file },
      { name: "region-kymi", value: "json:shapes/region-kymi.json", file: other.file }];
    show({ ...map, background: { map: "json:shapes/region-yla-savo.json" } }, regionShapes);
    await settle();
    expect((screen.getByLabelText("Iisalmi") as HTMLInputElement).checked).toBe(true);
    expect((screen.getByLabelText("Keitele") as HTMLInputElement).checked).toBe(false);
    expect((screen.getByLabelText("Simplification (px)") as HTMLInputElement).value).toBe("9");
    expect((screen.getByLabelText("Smallest island (km²)") as HTMLInputElement).value).toBe("2");
    fireEvent.click(screen.getByRole("button", { name: "Apply to all regional maps" }));
    await settle();
    expect(onSave).toHaveBeenLastCalledWith({ files: [
      { file: regionFile.file, baseHash: "h1", json: [{ op: "set", path: ["tolerance"], value: 9 }, { op: "set", path: ["minarea"], value: 2 }] },
      { file: other.file, baseHash: "h2", json: [{ op: "set", path: ["tolerance"], value: 9 }, { op: "set", path: ["minarea"], value: 2 }] },
    ], product: [], label: "Simplification of all regional maps" });
  });

  it("says why when there is no GIS database, and which chosen areas the table lacks", async () => {
    apiMock.mockImplementation((path: string) => Promise.resolve(path === "/api/press/region-sources" ? { ...SOURCES, configured: false } : AREAS));
    show();
    await settle();
    expect(screen.getByRole("alert").textContent).toMatch(/--gis/);
    cleanup();
    apiMock.mockImplementation((path: string) => Promise.resolve(path === "/api/press/region-sources" ? SOURCES : AREAS));
    postMock.mockResolvedValue({ status: 200, body: { ...AREA, missing: [239] } });
    show();
    await settle();
    fireEvent.click(screen.getByLabelText("All of Pohjois-Savo"));
    await settle();
    expect(screen.getByText(/Not in the table: 239/)).toBeTruthy();
  });
});
