import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { JsonValue } from "@smartmet-layer-editor/core";
import type { PressBlocksDto } from "@smartmet-layer-editor/server/dto";

const postMock = vi.fn();
const getTextMock = vi.fn();
const apiMock = vi.fn();
vi.mock("../src/api", async (orig) => ({ ...(await orig<typeof import("../src/api")>()),
  post: (...a: unknown[]) => postMock(...a), getText: (...a: unknown[]) => getTextMock(...a), api: (...a: unknown[]) => apiMock(...a) }));
const { ContourmapForm, PressAddBlock, SuperblockForm, WeathermapForm } = await import("../src/components/PressBlocks");
const { PressView } = await import("../src/components/PressView");

const BLOCKS: PressBlocksDto = {
  customer: "press",
  areas: [{ name: "finland", file: "dali/customers/press/areas/finland.json" }, { name: "bad", file: "x", problem: "has no projection" }],
  symbolSets: [{ set: "fmi_classic", file: "f", parameter: "WeatherSymbol3" }],
  isobands: [{ name: "temperature", value: "json:isobands/temperature.json", file: "t" }, { name: "wind", value: "json:isobands/wind.json", file: "w" }],
  superblocks: [{ name: "mappanel", file: "s", hash: "h", title: "Map panel", description: "Day title, weather map, legend",
    parameters: { day: { type: "int", default: 1, label: "Day", min: 0, max: 9 }, area: { type: "string", choices: ["finland", "south"], label: "Area" }, big: { type: "bool" } } }],
};
const P = ["views", 0, "layers", 1];

beforeEach(() => { postMock.mockReset(); getTextMock.mockReset(); apiMock.mockReset(); });
afterEach(cleanup);

describe("Add block dialog", () => {
  it("adds a weather map with the first area and symbol set", () => {
    const onAdd = vi.fn();
    render(<PressAddBlock customer="press" blocks={BLOCKS} onAdd={onAdd} onCancel={vi.fn()} />);
    expect((screen.getByLabelText("Area") as HTMLSelectElement).value).toBe("finland");
    expect(screen.queryByRole("option", { name: "bad" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Add block" }));
    expect(onAdd).toHaveBeenCalledWith({ kind: "weathermap", area: "finland", symbols: "fmi_classic" });
  });
  it("a contour map takes the temperature colours; a superblock its definition", () => {
    const onAdd = vi.fn();
    render(<PressAddBlock customer="press" blocks={BLOCKS} onAdd={onAdd} onCancel={vi.fn()} />);
    fireEvent.click(screen.getByRole("radio", { name: /Contour map/ }));
    fireEvent.click(screen.getByRole("button", { name: "Add block" }));
    expect(onAdd).toHaveBeenLastCalledWith({ kind: "contourmap", area: "finland", parameter: "Temperature", isobands: "json:isobands/temperature.json" });
    fireEvent.click(screen.getByRole("radio", { name: /Superblock/ }));
    expect(screen.getByRole("dialog").textContent).toContain("Settings: Day, Area, big.");
    fireEvent.click(screen.getByRole("button", { name: "Add block" }));
    expect(onAdd).toHaveBeenLastCalledWith({ kind: "superblock", definition: "mappanel" });
  });
  it("says what is missing: no area for a contour map", () => {
    render(<PressAddBlock customer="press" blocks={{ ...BLOCKS, areas: [], superblocks: [] }} onAdd={vi.fn()} onCancel={vi.fn()} />);
    fireEvent.click(screen.getByRole("radio", { name: /Contour map/ }));
    expect(screen.getByRole("status").textContent).toMatch(/needs an area preset/);
    expect((screen.getByRole("button", { name: "Add block" }) as HTMLButtonElement).disabled).toBe(true);
  });
});

describe("block forms", () => {
  const wm = { qid: "wm", layer_type: "weathermap", x: 20, y: 60, width: 180, height: 295, area: "finland", symbols: "fmi_classic",
    towns: [{ name: "Helsinki", longitude: 24.94, latitude: 60.17 }], show: ["symbol", "temperature"] };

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

  it("contour map: colours and smoothing", () => {
    const onEdit = vi.fn();
    render(<ContourmapForm obj={{ qid: "c", layer_type: "contourmap", area: "finland", parameter: "Temperature", isobands: "json:isobands/temperature.json" }} path={P} blocks={BLOCKS} onEdit={onEdit} />);
    fireEvent.change(screen.getByLabelText("Isobands"), { target: { value: "json:isobands/wind.json" } });
    expect(onEdit).toHaveBeenLastCalledWith([{ op: "set", path: [...P, "isobands"], value: "json:isobands/wind.json" }], "Set the colours");
    fireEvent.change(screen.getByLabelText("Smoothing"), { target: { value: "shape2ps" } });
    expect(onEdit).toHaveBeenLastCalledWith([{ op: "set", path: [...P, "smoothing"], value: "shape2ps" }], "Smoothing shape2ps");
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
    expect(postMock.mock.calls[0]![1]).toMatchObject({ label: "Add weather map weathermap", edits: [{ json: [{ op: "insert", path: ["views", 0, "layers"], index: 1,
      value: { qid: "weathermap", layer_type: "weathermap", area: "finland", symbols: "fmi_classic", show: ["symbol", "temperature"] } }] }] });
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
