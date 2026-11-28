import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { JsonValue } from "@smartmet-layer-editor/core";
import type { PressBlocksDto } from "@smartmet-layer-editor/server/dto";

const postMock = vi.fn();
const getTextMock = vi.fn();
const apiMock = vi.fn();
vi.mock("../src/api", async (orig) => ({ ...(await orig<typeof import("../src/api")>()),
  post: (...a: unknown[]) => postMock(...a), getText: (...a: unknown[]) => getTextMock(...a), api: (...a: unknown[]) => apiMock(...a) }));
const { PressAddBlock, SuperblockForm, WeathermapForm } = await import("../src/components/PressBlocks");
const { PressView } = await import("../src/components/PressView");

const BLOCKS: PressBlocksDto = {
  customer: "press",
  tableStylesheet: { value: "table.css", file: "dali/customers/press/layers/table.css", exists: false, canCreate: true },
  areas: [{ name: "finland", file: "dali/customers/press/areas/finland.json" }, { name: "bad", file: "x", problem: "has no projection" }],
  symbolSets: [{ set: "fmi_classic", file: "f", parameter: "WeatherSymbol3" }],
  shapes: [{ name: "finland", value: "json:shapes/finland.json", file: "f" }],
  isobands: [{ name: "temperature", value: "json:isobands/temperature.json", file: "t", css: "isobands/temperature.css" }, { name: "wind", value: "json:isobands/wind.json", file: "w" }],
  superblocks: [{ name: "mappanel", file: "s", hash: "h", title: "Map panel", description: "Day title, weather map, legend",
    parameters: { day: { type: "int", default: 1, label: "Day", min: 0, max: 9 }, area: { type: "string", choices: ["finland", "south"], label: "Area" }, big: { type: "bool" } } }],
};
const P = ["views", 0, "layers", 1];

beforeEach(() => { postMock.mockReset(); getTextMock.mockReset(); apiMock.mockReset(); localStorage.setItem("slayer.press.mode", "advanced"); });
afterEach(cleanup);

describe("Add block dialog", () => {
  it("a weather map: symbols and temperatures with the first area and symbol set", () => {
    const onAdd = vi.fn();
    render(<PressAddBlock customer="press" blocks={BLOCKS} onAdd={onAdd} onCancel={vi.fn()} />);
    expect((screen.getByLabelText("Area") as HTMLSelectElement).value).toBe("finland");
    expect(screen.queryByRole("option", { name: "bad" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Add block" }));
    expect(onAdd).toHaveBeenCalledWith({ kind: "map", towns: true, area: "finland", symbols: "fmi_classic" });
  });
  it("contours only, both, and a superblock", () => {
    const onAdd = vi.fn();
    render(<PressAddBlock customer="press" blocks={BLOCKS} onAdd={onAdd} onCancel={vi.fn()} />);
    fireEvent.click(screen.getByRole("radio", { name: /^Contour map/ }));
    expect(screen.queryByLabelText("Symbol set")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Add block" }));
    expect(onAdd).toHaveBeenLastCalledWith({ kind: "map", towns: false, area: "finland", contour: { parameter: "Temperature", isobands: "json:isobands/temperature.json", css: "isobands/temperature.css" } });
    fireEvent.click(screen.getByRole("radio", { name: /Contours and symbols/ }));
    fireEvent.change(screen.getByLabelText("Isobands"), { target: { value: "json:isobands/wind.json" } });
    fireEvent.change(screen.getByLabelText("Parameter"), { target: { value: "WindSpeedMS" } });
    fireEvent.click(screen.getByRole("button", { name: "Add block" }));
    expect(onAdd).toHaveBeenLastCalledWith({ kind: "map", towns: true, area: "finland", symbols: "fmi_classic", contour: { parameter: "WindSpeedMS", isobands: "json:isobands/wind.json" } });
    fireEvent.click(screen.getByRole("radio", { name: /Superblock/ }));
    expect(screen.getByRole("dialog").textContent).toContain("Settings: Day, Area, big.");
    fireEvent.click(screen.getByRole("button", { name: "Add block" }));
    expect(onAdd).toHaveBeenLastCalledWith({ kind: "superblock", definition: "mappanel" });
  });
  it("says what is missing: no area for contours", () => {
    render(<PressAddBlock customer="press" blocks={{ ...BLOCKS, areas: [], superblocks: [] }} onAdd={vi.fn()} onCancel={vi.fn()} />);
    fireEvent.click(screen.getByRole("radio", { name: /^Contour map/ }));
    expect(screen.getByRole("status").textContent).toMatch(/need an area preset/);
    expect((screen.getByRole("button", { name: "Add block" }) as HTMLButtonElement).disabled).toBe(true);
  });
});

describe("block forms", () => {
  const wm = { qid: "wm", layer_type: "weathermap", x: 20, y: 60, width: 180, height: 295, area: "finland", symbols: "fmi_classic",
    towns: [{ name: "Helsinki", longitude: 24.94, latitude: 60.17 }], show: ["symbol", "temperature"] };

  it("weather map items: a town name item above the symbol, and the position of an item", () => {
    const onEdit = vi.fn();
    const type = (label: string, value: string) => { const el = screen.getByLabelText(label); fireEvent.change(el, { target: { value } }); fireEvent.blur(el); };
    const { show: _show, ...rest } = wm;
    render(<WeathermapForm obj={{ ...rest, items: [{ type: "symbol", parameter: "WeatherSymbol3" }] }} path={P} blocks={BLOCKS} onEdit={onEdit} />);
    fireEvent.change(screen.getByLabelText("New item type"), { target: { value: "name" } });
    expect(screen.queryByLabelText("New item parameter")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Add item" }));
    expect(onEdit).toHaveBeenLastCalledWith([{ op: "insert", path: [...P, "items"], index: 1, value: { type: "name", dy: -14 } }], "Add a town name item");
    type("dy of item 1", "4");
    expect(onEdit).toHaveBeenLastCalledWith([{ op: "set", path: [...P, "items", 0, "dy"], value: 4 }], "Item 1: dy 4");
  });

  it("weather map: when it shows (at day, hour, UTC)", () => {
    const onEdit = vi.fn();
    const type = (label: string, value: string) => { const el = screen.getByLabelText(label); fireEvent.change(el, { target: { value } }); fireEvent.blur(el); };
    const { rerender } = render(<WeathermapForm obj={wm} path={P} blocks={BLOCKS} onEdit={onEdit} />);
    expect(screen.getByText("default: the product time")).toBeTruthy();
    type("Map day", "2");
    expect(onEdit).toHaveBeenLastCalledWith([{ op: "set", path: [...P, "at"], value: { day: 2 } }], "Map day 2");
    rerender(<WeathermapForm obj={{ ...wm, at: { day: 2 } }} path={P} blocks={BLOCKS} onEdit={onEdit} />);
    type("Map hour", "12");
    expect(onEdit).toHaveBeenLastCalledWith([{ op: "set", path: [...P, "at", "hour"], value: 12 }], "Map hour 12");
    fireEvent.change(screen.getByLabelText("Map hour zone"), { target: { value: "utc" } });
    expect(onEdit).toHaveBeenLastCalledWith([{ op: "set", path: [...P, "at", "localtime"], value: "utc" }], "Map hour in UTC");
    type("Map day", "");
    expect(onEdit).toHaveBeenLastCalledWith([{ op: "remove", path: [...P, "at"] }], "Map day: default");
    type("Map hour", "24");
    expect(screen.getByRole("alert").textContent).toMatch(/0…23/);
    rerender(<WeathermapForm obj={{ ...wm, at: { latest: true } }} path={P} blocks={BLOCKS} onEdit={onEdit} />);
    expect(screen.getByText("set in All settings (at)")).toBeTruthy();
  });

  it("weather map: size, area, show and towns are edits of the block", () => {
    const onEdit = vi.fn();
    render(<WeathermapForm obj={wm} path={P} blocks={BLOCKS} onEdit={onEdit} />);
    expect(screen.getByRole("link", { name: "Edit the area" }).getAttribute("href")).toBe(`#/file/${encodeURIComponent("dali/customers/press/areas/finland.json")}`);
    const width = screen.getByLabelText("width");
    fireEvent.change(width, { target: { value: "200" } }); fireEvent.blur(width);
    expect(onEdit).toHaveBeenLastCalledWith([{ op: "set", path: [...P, "width"], value: 200 }], "Set width");
    fireEvent.change(screen.getByLabelText("Area"), { target: { value: "" } });
    expect(onEdit).toHaveBeenLastCalledWith([{ op: "remove", path: [...P, "area"] }], "Remove the area");
    fireEvent.click(screen.getByLabelText("wind"));
    expect(onEdit).toHaveBeenLastCalledWith([{ op: "set", path: [...P, "show"], value: ["symbol", "temperature", "wind"] }], "Show symbol, temperature, wind");
    const lat = screen.getByLabelText("Latitude of town 1");
    fireEvent.change(lat, { target: { value: "95" } }); fireEvent.blur(lat);
    expect(screen.getByRole("alert").textContent).toMatch(/Between -90 and 90/);
    fireEvent.change(screen.getByLabelText("New town name"), { target: { value: "Oulu" } });
    fireEvent.change(screen.getByLabelText("New town longitude"), { target: { value: "25.47" } });
    fireEvent.change(screen.getByLabelText("New town latitude"), { target: { value: "65.01" } });
    fireEvent.click(screen.getByRole("button", { name: "Add town" }));
    expect(onEdit).toHaveBeenLastCalledWith([{ op: "insert", path: [...P, "towns"], index: 1, value: { name: "Oulu", longitude: 25.47, latitude: 65.01 } }], "Add the town Oulu");
    fireEvent.click(screen.getByRole("button", { name: "Remove town 1" }));
    expect(onEdit).toHaveBeenLastCalledWith([{ op: "remove", path: [...P, "towns", 0] }], "Remove the town Helsinki");
  });

  it("contours: add, colours, smoothing, remove; towns: remove and add back", () => {
    const onEdit = vi.fn();
    const both = { ...wm, contours: [{ parameter: "Temperature", isobands: "json:isobands/temperature.json" }] };
    const { rerender } = render(<WeathermapForm obj={both} path={P} blocks={BLOCKS} onEdit={onEdit} />);
    fireEvent.change(screen.getByLabelText("Colours of contours 1"), { target: { value: "json:isobands/wind.json" } });
    expect(onEdit).toHaveBeenLastCalledWith([{ op: "set", path: [...P, "contours", 0, "isobands"], value: "json:isobands/wind.json" }], "Contours 1: colours");
    rerender(<WeathermapForm obj={{ ...both, contours: [{ ...both.contours[0]!, isobands: "json:isobands/wind.json", css: "isobands/temperature.css" }] }} path={P} blocks={BLOCKS} onEdit={onEdit} />);
    fireEvent.change(screen.getByLabelText("Colours of contours 1"), { target: { value: "json:isobands/temperature.json" } });
    expect(onEdit).toHaveBeenLastCalledWith([{ op: "set", path: [...P, "contours", 0, "isobands"], value: "json:isobands/temperature.json" },
      { op: "set", path: [...P, "contours", 0, "css"], value: "isobands/temperature.css" }], "Contours 1: colours");
    fireEvent.change(screen.getByLabelText("Smoothing of contours 1"), { target: { value: "shape2ps" } });
    expect(onEdit).toHaveBeenLastCalledWith([{ op: "set", path: [...P, "contours", 0, "smoothing"], value: "shape2ps" }], "Contours 1: smoothing shape2ps");
    fireEvent.click(screen.getByRole("button", { name: "Add contours" }));
    expect(onEdit).toHaveBeenLastCalledWith([{ op: "insert", path: [...P, "contours"], index: 1, value: { parameter: "Temperature", isobands: "json:isobands/temperature.json", css: "isobands/temperature.css" } }], "Add contours");
    fireEvent.click(screen.getByRole("button", { name: "Remove contours 1" }));
    expect(onEdit).toHaveBeenLastCalledWith([{ op: "remove", path: [...P, "contours"] }], "Remove contours 1");
    fireEvent.click(screen.getByRole("button", { name: "Remove towns" }));
    expect(onEdit).toHaveBeenLastCalledWith([{ op: "remove", path: [...P, "towns"] }, { op: "remove", path: [...P, "show"] }, { op: "remove", path: [...P, "symbols"] }], "Remove the towns");
    const contourOnly = { qid: "c", layer_type: "weathermap", area: "finland", contours: [{ parameter: "Temperature" }] };
    rerender(<WeathermapForm obj={contourOnly} path={P} blocks={BLOCKS} onEdit={onEdit} />);
    expect(screen.getByText(/needs colours or isolines/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Add towns" }));
    expect(onEdit.mock.lastCall![0]).toMatchObject([{ op: "set", path: [...P, "towns"] }, { op: "set", path: [...P, "show"], value: ["symbol", "temperature"] }]);
  });

  it("masks: the map's clip shape, a contour's condition, an item list with per-item masks", () => {
    const onEdit = vi.fn();
    const m = { ...wm, contours: [{ parameter: "Temperature", isobands: "json:isobands/temperature.json" }] };
    const { rerender } = render(<WeathermapForm obj={m} path={P} blocks={BLOCKS} onEdit={onEdit} />);
    fireEvent.change(screen.getByLabelText("Map: where"), { target: { value: "inside" } });
    expect(onEdit).toHaveBeenLastCalledWith([{ op: "set", path: [...P, "inside"], value: "json:shapes/finland.json" }], "Map: only inside finland");
    rerender(<WeathermapForm obj={{ ...m, inside: "json:shapes/finland.json" }} path={P} blocks={BLOCKS} onEdit={onEdit} />);
    fireEvent.change(screen.getByLabelText("Map: where"), { target: { value: "outside" } });
    expect(onEdit).toHaveBeenLastCalledWith([{ op: "remove", path: [...P, "inside"] }, { op: "set", path: [...P, "outside"], value: "json:shapes/finland.json" }], "Map: only outside finland");
    fireEvent.change(screen.getByLabelText("Contours 1: when"), { target: { value: "below" } });
    expect(onEdit).toHaveBeenLastCalledWith([{ op: "set", path: [...P, "contours", 0, "intersect"], value: { parameter: "Temperature", hilimit: 0 } }], "Contours 1: only where Temperature is below 0");
    fireEvent.click(screen.getByRole("button", { name: "Use an item list" }));
    expect(onEdit).toHaveBeenLastCalledWith([{ op: "set", path: [...P, "items"], value: [{ type: "symbol", parameter: "WeatherSymbol3" }, { type: "number", parameter: "Temperature" }] },
      { op: "remove", path: [...P, "show"] }], "Use an item list");
    const { show: _show, ...rest } = wm;
    const items: { [k: string]: JsonValue } = { ...rest, items: [{ type: "symbol", parameter: "WeatherSymbol3" }, { type: "number", parameter: "Temperature", intersect: { parameter: "T", lolimit: 0, hilimit: 5 } }] };
    rerender(<WeathermapForm obj={items} path={P} blocks={BLOCKS} onEdit={onEdit} />);
    expect(screen.getByText(/Item 2: a condition of its own/)).toBeTruthy();
    fireEvent.change(screen.getByLabelText("Item 1: when"), { target: { value: "below" } });
    const v = screen.getByLabelText("Item 1: value");
    fireEvent.change(v, { target: { value: "-1" } }); fireEvent.blur(v);
    expect(onEdit).toHaveBeenLastCalledWith([{ op: "set", path: [...P, "items", 0, "intersect"], value: { parameter: "Temperature", hilimit: -1 } }], "Item 1: only where Temperature is below -1");
    fireEvent.change(screen.getByLabelText("New item parameter"), { target: { value: "Precipitation1h" } });
    fireEvent.click(screen.getByRole("button", { name: "Add item" }));
    expect(onEdit).toHaveBeenLastCalledWith([{ op: "insert", path: [...P, "items"], index: 2, value: { type: "number", parameter: "Precipitation1h" } }], "Add a number item");
  });

  it("superblock: one field per declared parameter, typed; empty is the default; problems are shown", () => {
    const onEdit = vi.fn();
    const sb = { qid: "day2", layer_type: "superblock", definition: "mappanel", x: 0, y: 300, settings: { day: 2, other: 1 } };
    render(<SuperblockForm obj={sb} path={P} blocks={BLOCKS} onEdit={onEdit} />);
    expect(screen.getByText("Map panel")).toBeTruthy();
    expect(screen.getByRole("link", { name: "Edit the definition" }).getAttribute("href")).toBe("#/file/s");
    const day = screen.getByLabelText("Day");
    fireEvent.change(day, { target: { value: "12" } }); fireEvent.blur(day);
    expect(screen.getAllByRole("alert")[0]!.textContent).toMatch(/Day must be at most 9/);
    fireEvent.change(day, { target: { value: "3" } }); fireEvent.blur(day);
    expect(onEdit).toHaveBeenLastCalledWith([{ op: "set", path: [...P, "settings", "day"], value: 3 }], "Set Day");
    fireEvent.change(day, { target: { value: "" } }); fireEvent.blur(day);
    expect(onEdit).toHaveBeenLastCalledWith([{ op: "remove", path: [...P, "settings", "day"] }], "Day: the default");
    fireEvent.change(screen.getByLabelText("Area"), { target: { value: '"south"' } });
    expect(onEdit).toHaveBeenLastCalledWith([{ op: "set", path: [...P, "settings", "area"], value: "south" }], "Set Area");
    fireEvent.change(screen.getByLabelText("big"), { target: { value: "true" } });
    expect(onEdit).toHaveBeenLastCalledWith([{ op: "set", path: [...P, "settings", "big"], value: true }], "Set big");
    expect(screen.getByText(/other is not a parameter of the definition/)).toBeTruthy();
  });

  it("superblock with an unknown definition says so", () => {
    render(<SuperblockForm obj={{ qid: "x", layer_type: "superblock", definition: "gone" }} path={P} blocks={BLOCKS} onEdit={vi.fn()} />);
    expect(screen.getByText(/The definition gone is not among the superblocks/)).toBeTruthy();
  });
});

describe("press view with blocks", () => {
  it("Add block adds the chosen block after the selection and shows its form", async () => {
    const product: JsonValue = { views: [{ qid: "page", layers: [{ qid: "paper", layer_type: "tag", tag: "rect" }] }] };
    getTextMock.mockResolvedValue({ ok: true, value: '<svg xmlns="http://www.w3.org/2000/svg" width="100" height="100"><g data-qid="page"><rect data-qid="paper"/></g></svg>' });
    apiMock.mockResolvedValue(BLOCKS);
    postMock.mockResolvedValue({ status: 200, body: { files: [], undoId: "u" } });
    render(<PressView file="dali/customers/press/products/p.json" hash="h0" root={product} refresh={0} notify={vi.fn()} onSaved={() => Promise.resolve()} />);
    await act(async () => {});
    expect(apiMock).toHaveBeenCalledWith("/api/press/blocks", { customer: "press" });
    fireEvent.click(screen.getByRole("button", { name: "Add block…" }));
    fireEvent.click(screen.getByRole("button", { name: "Add block" }));
    await act(async () => {});
    expect(postMock.mock.calls[0]![1]).toMatchObject({ label: "Add weather map map", edits: [{ json: [{ op: "insert", path: ["views", 0, "layers"], index: 1,
      value: { qid: "map", layer_type: "weathermap", area: "finland", symbols: "fmi_classic", show: ["symbol", "temperature"] } }] }] });
  });

  it("a selected block shows its form above all its settings", async () => {
    const product: JsonValue = { views: [{ qid: "page", layers: [{ qid: "sb", layer_type: "superblock", definition: "mappanel", x: 0, y: 0, settings: {} }] }] };
    getTextMock.mockResolvedValue({ ok: true, value: '<svg xmlns="http://www.w3.org/2000/svg" width="100" height="100"><g data-qid="page"><g data-qid="sb"><g data-qid="sb.map"><rect data-qid="sb.map.land"/></g></g></g></svg>' });
    apiMock.mockResolvedValue(BLOCKS);
    render(<PressView file="dali/customers/press/products/p.json" hash="h0" root={product} refresh={0} notify={vi.fn()} onSaved={() => Promise.resolve()} />);
    await act(async () => {});
    const part = screen.getByLabelText("Page").querySelector('[data-qid="sb.map.land"]')!;
    fireEvent.pointerDown(part, { button: 0 }); fireEvent.pointerUp(part);
    expect(screen.getByRole("region", { name: "Superblock" })).toBeTruthy();
    expect(screen.getByText("All settings")).toBeTruthy();
  });
});
