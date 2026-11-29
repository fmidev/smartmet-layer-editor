import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import type { LayerDto, ProductDto } from "@smartmet-layer-editor/server/dto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const F = "wms/customers/fmi/products/t.json";
const apiMock = vi.fn();
const saveMock = vi.fn();
vi.mock("../src/api", async (orig) => ({ ...(await orig<typeof import("../src/api")>()), api: (...a: unknown[]) => apiMock(...a),
  fetchScale: (t: { product: string; layer: unknown }) => apiMock("/api/scale", { product: t.product, layer: JSON.stringify(t.layer) }) }));
vi.mock("../src/edit/session", async (orig) => ({ ...(await orig<typeof import("../src/edit/session")>()), saveBatch: (...a: unknown[]) => saveMock(...a) }));
const { ProductView } = await import("../src/components/ProductView");

const product = { title: "T", producer: "pal", views: [{ layers: [
  { qid: "t2m", layer_type: "isoband", parameter: "Temperature", producer: "ecmwf", wobble: 1, isobands: "json:isobands/t.json", interval_start: 4320, unit_conversion: "my_units" },
  { qid: "inc", layer_type: "isoline" },
] }] };
const text = JSON.stringify(product, null, 2);
const layer: LayerDto = {
  index: 0, name: "lay", resolved: { text, spans: [] },
  outline: [{ kind: "view", path: ["views", 0], source: { file: F, line: 3 }, inFile: true, children: [
    { kind: "layer", path: ["views", 0, "layers", 0], layerType: "isoband", qid: "t2m", source: { file: F, line: 4 }, inFile: true, children: [] },
    { kind: "layer", path: ["views", 0, "layers", 1], layerType: "isoline", qid: "inc", source: { file: "wms/customers/fmi/layers/i.json", line: 1, via: "include" }, inFile: false, children: [] },
  ] }],
};
const dto: ProductDto = {
  product: { file: F, name: "t", layerName: "lay", root: "wms", customer: "fmi" }, text, hash: "h1",
  raw: { text, sourceLines: [] }, qids: ["t2m", "inc"], ids: [], hasVariants: false, layers: [layer], issues: [],
};

const band = (lo: number, hi: number, hex: string) => ({ lo, hi, fill: { kind: "rgba", text: hex, hex }, colourSource: "css", strokeSource: "none",
  strokeWidthSource: "none", source: { file: "wms/customers/fmi/layers/isobands/t.json", line: 2 }, path: [0], hasAttributes: false });
const scale = { kind: "isoband", bands: [band(-10, 0, "#0000ff"), band(0, 10, "#ff0000")], css: "isobands/t.css", cssFile: "wms/customers/fmi/isobands/t.css",
  usedBy: { "wms/customers/fmi/layers/isobands/t.json": [{ file: F }, { file: "wms/customers/fmi/products/other.json" }] },
  layerSource: { file: F, line: 4 }, issues: [], hashes: {} };
beforeEach(() => {
  localStorage.clear(); apiMock.mockReset(); saveMock.mockReset();
  apiMock.mockImplementation(async (path: string) => path === "/api/scale" ? scale : dto);
  saveMock.mockResolvedValue({ kind: "saved", response: { files: [{ file: F, hash: "h2" }] } });
});
afterEach(cleanup);

async function show() {
  render(<ProductView route={{ view: "product", file: F, mode: "resolved" }} change={{ seq: 0 }} />);
  await act(async () => {});
}
const form = () => screen.getByRole("region", { name: "Properties of t2m (isoband)" });

describe("settings of a WMS layer", () => {
  it("a layer's settings button opens its documented settings as a form, with the values of the file", async () => {
    await show();
    fireEvent.click(screen.getByRole("button", { name: "Settings of t2m" }));
    expect((within(form()).getByLabelText("parameter") as HTMLInputElement).value).toBe("Temperature");
    // a common setting set on the layer is shown; one not set is not, until all settings are asked for
    expect((within(form()).getByLabelText("producer") as HTMLInputElement).value).toBe("ecmwf");
    expect(within(form()).queryByLabelText("timestep")).toBeNull();
    fireEvent.click(screen.getByRole("checkbox", { name: /All settings/ }));
    expect(within(form()).getByLabelText("timestep")).toBeTruthy();
    // a string or array setting holding a string is edited as text, without JSON quotes
    expect((within(form()).getByLabelText("isobands") as HTMLInputElement).value).toBe("json:isobands/t.json");
    // a key no schema documents is flagged
    expect(within(form()).getByLabelText("wobble").className).toBe("");
    expect(within(form()).getByText("wobble").className).toBe("warn");
  });

  it("settings in groups; menus describe each value; a conversion of another name is text; minutes are shown as hours", async () => {
    await show();
    fireEvent.click(screen.getByRole("button", { name: "Settings of t2m" }));
    const group = (t: string) => within(form()).getByText(t, { selector: "summary *, summary" }).closest("details")!;
    expect(group("Contour limits").open).toBe(true); // isobands is set
    expect(group("Masks").open).toBe(false);
    expect(group("Time aggregation").open).toBe(true); // interval_start is set
    const interp = within(group("Contour limits")).getByLabelText("interpolation") as HTMLSelectElement;
    expect([...interp.options].map((o) => o.value)).toEqual(["", "linear", "midpoint", "logarithmic"]);
    expect(within(interp).getByText("midpoint").getAttribute("title")).toMatch(/nearest neighbour/);
    fireEvent.change(interp, { target: { value: "logarithmic" } });
    await act(async () => {});
    expect(saveMock).toHaveBeenLastCalledWith(expect.objectContaining({ label: "Set interpolation" }));
    expect(within(group("Time aggregation")).getByText("= 72 h")).toBeTruthy();
    const units = group("Unit conversion");
    expect((within(units).getByLabelText("unit_conversion") as HTMLInputElement).value).toBe("my_units");
    fireEvent.click(within(units).getByRole("button", { name: "Choose from the list" }));
    expect((within(units).getByLabelText("unit_conversion") as HTMLSelectElement).tagName).toBe("SELECT");
    expect(within(units).getByRole("option", { name: "ms_to_knots" }).getAttribute("title")).toMatch(/knots/);
  });

  it("contour limits show a sample legend of the scale, links to its files, and open the colour scale editor", async () => {
    await show();
    fireEvent.click(screen.getByRole("button", { name: "Settings of t2m" }));
    await act(async () => {});
    expect(apiMock).toHaveBeenCalledWith("/api/scale", { product: F, layer: JSON.stringify(["views", 0, "layers", 0]) });
    const legend = within(form()).getByRole("list", { name: "Sample legend" });
    const items = within(legend).getAllByRole("listitem");
    expect(items.map((i) => i.textContent)).toEqual(["-10 – 0", "0 – 10"]);
    expect((items[1]!.querySelector(".swatch") as HTMLElement).style.background).toBe("rgb(255, 0, 0)");
    expect(within(form()).getByRole("link", { name: "wms/customers/fmi/layers/isobands/t.json" }).getAttribute("href")).toMatch(/^#\/file\//);
    expect(within(form()).getByRole("link", { name: "wms/customers/fmi/isobands/t.css" })).toBeTruthy();
    fireEvent.click(within(form()).getByRole("button", { name: "Edit colour scale" }));
    await act(async () => {});
    expect(screen.queryByRole("region", { name: /Properties of/ })).toBeNull();
  });

  it("a scale shared with other products can be copied for this layer in one save", async () => {
    await show();
    fireEvent.click(screen.getByRole("button", { name: "Settings of t2m" }));
    await act(async () => {});
    expect(within(form()).getByText(/also used by 1 other product/)).toBeTruthy();
    await act(async () => { fireEvent.click(within(form()).getByRole("button", { name: "Make a private copy for this layer" })); });
    expect(saveMock).toHaveBeenLastCalledWith({ label: "Private copy of the scale of t2m",
      copies: [{ from: "wms/customers/fmi/layers/isobands/t.json", to: "wms/customers/fmi/layers/isobands/t-t.json" }],
      edits: [{ file: F, baseHash: "h1", json: [{ op: "set", path: ["views", 0, "layers", 0, "isobands"], value: "json:isobands/t-t.json" }] }] });
  });

  it("a changed field saves one JSON edit of the product file", async () => {
    await show();
    fireEvent.click(screen.getByRole("button", { name: "Settings of t2m" }));
    const p = within(form()).getByLabelText("parameter");
    fireEvent.change(p, { target: { value: "Pressure" } });
    await act(async () => { fireEvent.blur(p); });
    expect(saveMock).toHaveBeenCalledWith({ label: "Set parameter",
      edits: [{ file: F, baseHash: "h1", json: [{ op: "set", path: ["views", 0, "layers", 0, "parameter"], value: "Pressure" }] }] });
  });

  it("a layer from an include is shown read-only; the view has the common settings", async () => {
    await show();
    fireEvent.click(screen.getByRole("button", { name: "Settings of inc" }));
    const f = screen.getByRole("region", { name: "Properties of inc (isoline)" });
    expect(within(f).getByText(/Included from another file/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Settings of view 1" }));
    expect(screen.getByRole("region", { name: "Properties of view 1" })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Close settings" }));
    expect(screen.queryByRole("region", { name: /Properties of/ })).toBeNull();
  });
});

describe("a layer picked on the map", () => {
  it("the innermost picked qid the outline has, searched through groups", async () => {
    const { pickedNode } = await import("../src/components/WmsSettings");
    expect(pickedNode(layer.outline, ["nosuch", "t2m", "view"])?.qid).toBe("t2m");
    expect(pickedNode(layer.outline, ["inc"])?.path).toEqual(["views", 0, "layers", 1]);
    expect(pickedNode(layer.outline, ["none"])).toBeUndefined();
  });
});
