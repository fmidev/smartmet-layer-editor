import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { JsonValue } from "@smartmet-layer-editor/core";

const postMock = vi.fn();
const getTextMock = vi.fn();
vi.mock("../src/api", async (orig) => ({ ...(await orig<typeof import("../src/api")>()),
  post: (...a: unknown[]) => postMock(...a), getText: (...a: unknown[]) => getTextMock(...a) }));
const { PressCustomiser } = await import("../src/components/PressCustomiser");
const { PressView } = await import("../src/components/PressView");

const F = "dali/customers/press/products/p.json";
const product: JsonValue = {
  language: "fi",
  press: { page: { width: 148, height: 210 } },
  template: { title: "City table", description: "Cities and temperatures", fields: [
    { label: "Language", key: "language" },
    { label: "Cities", qid: "tbl", key: "locations" },
    { label: "Date format", qid: "date", key: "format" },
  ] },
  views: [{ qid: "page", layers: [
    { qid: "tbl", layer_type: "table", locations: [{ name: "Oulu", longitude: 25.5, latitude: 65 }], times: { days: [0] }, geometry: { row_height: 10, column_width: 20 } },
    { qid: "date", layer_type: "timetext", format: "%A" },
  ] }],
};
const SVG = `<svg xmlns="http://www.w3.org/2000/svg" width="100" height="100"><g data-qid="page"><text data-qid="date">ma</text></g></svg>`;
const notify = vi.fn();
const onSaved = vi.fn(() => Promise.resolve());
const lastEdit = () => postMock.mock.calls.at(-1)![1];

beforeEach(() => {
  localStorage.setItem("slayer.press.mode", "advanced"); // the press view tests here use the advanced tools
  postMock.mockReset(); getTextMock.mockReset(); notify.mockReset();
  getTextMock.mockResolvedValue({ ok: true, value: SVG });
  postMock.mockResolvedValue({ status: 200, body: { files: [{ file: F, hash: "h1" }], undoId: "u" } });
});
afterEach(cleanup);

describe("template customiser", () => {
  it("shows the fields with their labels and the page", async () => {
    render(<PressCustomiser file={F} hash="h0" root={product} refresh={0} notify={notify} onSaved={onSaved} />);
    await act(async () => {});
    expect(screen.getByRole("heading", { name: "City table" })).toBeTruthy();
    expect(screen.getByText("Language")).toBeTruthy();
    expect(screen.getByLabelText("Name of location 1")).toHaveProperty("value", "Oulu");
    expect(screen.getByRole("region", { name: "Page preview" }).querySelector("svg")).toBeTruthy();
    expect(getTextMock).toHaveBeenCalledWith("/api/preview/map", { product: F, format: "svg" });
  });

  it("edits a location and adds one", async () => {
    render(<PressCustomiser file={F} hash="h0" root={product} refresh={0} notify={notify} onSaved={onSaved} />);
    await act(async () => {});
    const name = screen.getByLabelText("Name of location 1");
    fireEvent.change(name, { target: { value: "Kemi" } });
    fireEvent.keyDown(name, { key: "Enter" });
    await act(async () => {});
    expect(lastEdit().edits[0].json).toEqual([{ op: "set", path: ["views", 0, "layers", 0, "locations", 0, "name"], value: "Kemi" }]);
    fireEvent.click(screen.getByRole("button", { name: "Add location" }));
    await act(async () => {});
    expect(lastEdit().edits[0].json).toEqual([{ op: "insert", path: ["views", 0, "layers", 0, "locations"], index: 1, value: { name: "New place", longitude: 0, latitude: 0 } }]);
  });

  it("edits a plain field at its product path", async () => {
    render(<PressCustomiser file={F} hash="h0" root={product} refresh={0} notify={notify} onSaved={onSaved} />);
    await act(async () => {});
    const f = document.querySelector<HTMLInputElement>("#pf-views-0-layers-1-format")!;
    fireEvent.change(f, { target: { value: "%a %-d.%-m." } });
    fireEvent.blur(f);
    await act(async () => {});
    expect(lastEdit()).toMatchObject({ label: "Set Date format", edits: [{ json: [{ op: "set", path: ["views", 0, "layers", 1, "format"], value: "%a %-d.%-m." }] }] });
  });

  it("a list of places without documentation (the towns of a superblock) is edited as locations", async () => {
    const sun: JsonValue = { template: { fields: [{ label: "Sun towns", qid: "sun", key: "settings.towns" }] }, views: [{ qid: "page", layers: [
      { qid: "sun", layer_type: "superblock", definition: "sun_times", settings: { towns: [{ name: "Vasa", longitude: 21.6, latitude: 63.1 }] } },
    ] }] };
    render(<PressCustomiser file={F} hash="h0" root={sun} refresh={0} notify={notify} onSaved={onSaved} />);
    await act(async () => {});
    expect(screen.getByLabelText("Name of location 1")).toHaveProperty("value", "Vasa");
    fireEvent.click(screen.getByRole("button", { name: "Add location" }));
    await act(async () => {});
    expect(lastEdit().edits[0].json).toEqual([{ op: "insert", path: ["views", 0, "layers", 0, "settings", "towns"], index: 1, value: { name: "New place", longitude: 0, latitude: 0 } }]);
  });
});

describe("template fields from the press view", () => {
  it("a setting's star adds it to the template; the template list reorders", async () => {
    render(<PressView file={F} hash="h0" root={product} refresh={0} notify={notify} onSaved={onSaved} />);
    await act(async () => {});
    fireEvent.click(screen.getByRole("button", { name: "Direct" }));
    const el = screen.getByLabelText("Page").querySelector('[data-qid="date"]')!;
    fireEvent.pointerDown(el, { button: 0 }); fireEvent.pointerUp(el);
    expect(screen.getByRole("button", { name: "Remove format from the template" })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Add kind to the template" }));
    await act(async () => {});
    expect(lastEdit().edits[0].json).toEqual([{ op: "insert", path: ["template", "fields"], index: 3, value: { label: "kind", qid: "date", key: "kind" } }]);
    fireEvent.keyDown(screen.getByLabelText("Page"), { key: "Escape" });
    fireEvent.click(screen.getByRole("button", { name: "Move field 1 down" }));
    await act(async () => {});
    expect(lastEdit().edits[0].json).toEqual([{ op: "remove", path: ["template", "fields", 0] },
      { op: "insert", path: ["template", "fields"], index: 1, value: { label: "Language", key: "language" } }]);
  });
});

describe("page render after a save", () => {
  it("waits for the server to see the changed file", async () => {
    vi.useFakeTimers();
    try {
      const { rerender } = render(<PressCustomiser file={F} hash="h0" root={product} refresh={0} notify={notify} onSaved={onSaved} />);
      await act(async () => {});
      expect(getTextMock).toHaveBeenCalledTimes(1);
      rerender(<PressCustomiser file={F} hash="h1" root={product} refresh={0} notify={notify} onSaved={onSaved} />);
      await act(async () => {});
      expect(getTextMock).toHaveBeenCalledTimes(1);
      expect(screen.getByRole("status").textContent).toContain("10 s");
      await act(async () => { vi.advanceTimersByTime(12_000); });
      expect(getTextMock).toHaveBeenCalledTimes(2);
    } finally { vi.useRealTimers(); }
  });

  it("a linked field changes the same setting of every linked layer", async () => {
    const maps: JsonValue = { template: { fields: [{ label: "Towns", qid: "m1", key: "towns", also: [{ qid: "m2" }] }] }, views: [{ qid: "page", layers: [
      { qid: "m1", layer_type: "weathermap", towns: [{ name: "Vasa", longitude: 21.6, latitude: 63.1 }] },
      { qid: "m2", layer_type: "weathermap", towns: [{ name: "Vasa", longitude: 21.6, latitude: 63.1 }] },
    ] }] };
    render(<PressCustomiser file={F} hash="h0" root={maps} refresh={0} notify={notify} onSaved={onSaved} />);
    await act(async () => {});
    const name = screen.getByLabelText("Name of location 1");
    fireEvent.change(name, { target: { value: "Kaskö" } });
    fireEvent.keyDown(name, { key: "Enter" });
    await act(async () => {});
    expect(lastEdit().edits[0].json).toEqual([
      { op: "set", path: ["views", 0, "layers", 0, "towns", 0, "name"], value: "Kaskö" },
      { op: "set", path: ["views", 0, "layers", 1, "towns", 0, "name"], value: "Kaskö" },
    ]);
  });

  it("sunrise and sunset towns with column positions: the column is shown and edited, empty removes it", async () => {
    const sun: JsonValue = { template: { fields: [{ label: "Sun towns", qid: "sun", key: "settings.towns" }] }, views: [{ qid: "page", layers: [
      { qid: "sun", layer_type: "superblock", definition: "sun_times", settings: { towns: [{ name: "Vasa", longitude: 21.6, latitude: 63.1, x: 0 }, { name: "Oulu", longitude: 25.5, latitude: 65, x: 66 }] } },
    ] }] };
    render(<PressCustomiser file={F} hash="h0" root={sun} refresh={0} notify={notify} onSaved={onSaved} />);
    await act(async () => {});
    const col = screen.getByLabelText("Column of location 2");
    expect(col).toHaveProperty("value", "66");
    fireEvent.change(col, { target: { value: "70" } });
    fireEvent.keyDown(col, { key: "Enter" });
    await act(async () => {});
    expect(lastEdit().edits[0].json).toEqual([{ op: "set", path: ["views", 0, "layers", 0, "settings", "towns", 1, "x"], value: 70 }]);
    fireEvent.change(col, { target: { value: "" } });
    fireEvent.keyDown(col, { key: "Enter" });
    await act(async () => {});
    expect(lastEdit().edits[0].json).toEqual([{ op: "remove", path: ["views", 0, "layers", 0, "settings", "towns", 1, "x"] }]);
  });
});
