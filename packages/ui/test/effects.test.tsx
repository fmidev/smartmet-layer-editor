import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { JsonValue } from "@smartmet-layer-editor/core";

const apiMock = vi.fn();
vi.mock("../src/api", async (orig) => ({ ...(await orig<typeof import("../src/api")>()), api: (...a: unknown[]) => apiMock(...a) }));
const { EffectsGroup } = await import("../src/components/Effects");

const P = "wms/customers/fmi/products/t.json";
const LIB = { dir: "wms/resources/filters", filters: [
  { name: "halo", file: "wms/resources/filters/halo", own: false, params: [{ name: "radius", default: "3" }, { name: "color", default: "white" }] },
  { name: "alphadilation", file: "wms/resources/filters/alphadilation", own: false, params: [] },
] };
const root: JsonValue = { defs: { layers: [{ tag: "mask", attributes: { id: "legendmask" } }] }, views: [] };
const path = ["views", 0, "layers", 2];
const onEdit = vi.fn();
beforeEach(() => { apiMock.mockReset(); onEdit.mockReset(); apiMock.mockResolvedValue(LIB); });
afterEach(cleanup);

async function show(attributes: JsonValue | undefined, layerType = "number", fileRoot?: JsonValue) {
  render(<EffectsGroup product={P} layerType={layerType} attributes={attributes} path={path} root={root} {...(fileRoot !== undefined ? { fileRoot } : {})} disabled={false} onEdit={onEdit} />);
  await act(async () => {});
}

describe("the effects of a layer", () => {
  it("the filter menu: the library, then new text, line and other effects, each described", async () => {
    await show({ filter: "url(#halo?color=yellow)" });
    expect(apiMock).toHaveBeenCalledWith("/api/effects", { product: P });
    const f = screen.getByLabelText("filter") as HTMLSelectElement;
    expect(f.value).toBe("halo");
    const groups = [...f.querySelectorAll("optgroup")].map((g) => g.label);
    expect(groups).toEqual(["In the filter library", "Text highlighting (adds the filter)", "Lines: roads, railways (adds the filter)", "Other effects (adds the filter)"]);
    expect(within(f).getByText("alphadilation").getAttribute("title")).toMatch(/silhouette/);
    // the parameters of the chosen filter, defaults as placeholders
    const colour = screen.getByLabelText("color") as HTMLInputElement;
    expect(colour.value).toBe("yellow");
    expect((screen.getByLabelText("radius") as HTMLInputElement).placeholder).toBe("3");
    fireEvent.change(screen.getByLabelText("radius"), { target: { value: "5" } });
    fireEvent.blur(screen.getByLabelText("radius"));
    expect(onEdit).toHaveBeenLastCalledWith([{ op: "set", path: [...path, "attributes", "filter"], value: "url(#halo?radius=5&color=yellow)" }], "Set filter", undefined);
  });

  it("a new effect from the catalogue writes its filter file with the setting", async () => {
    await show(undefined);
    fireEvent.change(screen.getByLabelText("filter"), { target: { value: "highlighter" } });
    const [edits, label, create] = onEdit.mock.lastCall!;
    expect(edits).toEqual([{ op: "set", path: [...path, "attributes"], value: { filter: "url(#highlighter)" } }]);
    expect(label).toBe("Set filter");
    expect(create.file).toBe("wms/resources/filters/highlighter.svg");
    expect(create.text).toContain('<filter id="highlighter"');
  });

  it("stroked text with paint-order, with the EL8 caveat; masks and clip paths from the product", async () => {
    await show({ fill: "black" });
    expect(screen.getByText(/EL8/)).toBeTruthy();
    fireEvent.click(screen.getByRole("checkbox", { name: /Stroked text/ }));
    expect(onEdit).toHaveBeenLastCalledWith([{ op: "set", path: [...path, "attributes"], value: { fill: "black", "paint-order": "stroke", stroke: "white", "stroke-width": "3px", "stroke-linejoin": "round" } }], "Stroked text", undefined);
    const mask = screen.getByLabelText("mask") as HTMLSelectElement;
    expect([...mask.options].map((o) => o.value)).toEqual(["", "url(#legendmask)"]);
    fireEvent.change(mask, { target: { value: "url(#legendmask)" } });
    expect(onEdit).toHaveBeenLastCalledWith([{ op: "set", path: [...path, "attributes", "mask"], value: "url(#legendmask)" }], "Set mask", undefined);
  });

  it("map layers get line styles for roads, railways, waters and borders; a cased one adds a copy under the layer", async () => {
    const layer = { qid: "roads", layer_type: "map", attributes: { stroke: "black" } };
    const fileRoot: JsonValue = { views: [{ layers: [{ qid: "a" }, { qid: "b" }, layer] }] };
    await show(layer.attributes, "map", fileRoot);
    expect(screen.queryByRole("checkbox", { name: /Stroked text/ })).toBeNull();
    const ls = screen.getByLabelText("line style") as HTMLSelectElement;
    expect(within(ls).getByText("Railway").getAttribute("title")).toMatch(/dashes/);
    fireEvent.change(ls, { target: { value: "railway" } });
    const [edits, label] = onEdit.mock.lastCall!;
    expect(label).toBe("Line style: Railway");
    expect(edits.map((e: { op: string }) => e.op)).toEqual(["set", "insert"]);
  });
});
