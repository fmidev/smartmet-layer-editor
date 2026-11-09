import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { EditorView } from "@codemirror/view";
import { formatCompactMapped } from "@smartmet-layer-editor/core";
import type { ProductDto } from "@smartmet-layer-editor/server/dto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { formatRoute } from "../src/route";

const apiMock = vi.fn();
const postMock = vi.fn();
vi.mock("../src/api", async (orig) => ({ ...(await orig<typeof import("../src/api")>()),
  api: (...a: unknown[]) => apiMock(...a), post: (...a: unknown[]) => postMock(...a) }));
const { VariantsTable, cellValue } = await import("../src/components/VariantsTable");
const { ProductView } = await import("../src/components/ProductView");
const { overriddenKeys, variantOnlyEdits } = await import("../src/edit/variant-scope");

const P = "wms/customers/fmi/products/v.json";
const text = JSON.stringify({
  title: "Base",
  views: [{ layers: [{ qid: "l1", layer_type: "map", parameter: "Temperature" }, { layer_type: "isoline", parameter: "Pressure" }] }],
  variants: [{ name: "fmi:v1", title: "Variant 1" }, { name: "fmi:v2", title: "Variant 2", "l1.parameter": "Dewpoint" }],
}, null, 2) + "\n";

const flush = () => act(async () => {});
const saved = { status: 200, body: { files: [{ file: P, hash: "h2" }], undoId: "u1" } };
beforeEach(() => { apiMock.mockReset(); postMock.mockReset(); postMock.mockResolvedValue(saved); location.hash = ""; });
afterEach(cleanup);

describe("variants table", () => {
  it("variants table edit", async () => {
    const onSelect = vi.fn();
    const notify = vi.fn();
    const onChanged = vi.fn();
    render(<VariantsTable productFile={P} text={text} hash="h1" selected={1} onSelect={onSelect} notify={notify} onChanged={onChanged} />);
    const heads = screen.getAllByRole("columnheader").map((h) => h.textContent);
    expect(heads).toEqual(["#", "name", "title", "l1.parameter"]);
    expect((screen.getByLabelText("l1.parameter of variant 2") as HTMLInputElement).value).toBe("Dewpoint");
    expect(screen.getAllByRole("row")[2].getAttribute("aria-selected")).toBe("true");

    const cell = screen.getByLabelText("title of variant 1");
    fireEvent.change(cell, { target: { value: "First" } });
    fireEvent.blur(cell);
    await flush();
    expect(postMock).toHaveBeenCalledWith("/api/edit", { edits: [{ file: P, baseHash: "h1", json: [{ op: "set", path: ["variants", 0, "title"], value: "First" }] }], label: "Set title of variant 1" });
    expect(onChanged).toHaveBeenCalled();
    // a new member in a variant that lacks it; empty removes it
    const add = screen.getByLabelText("l1.parameter of variant 1");
    fireEvent.change(add, { target: { value: "Pressure" } });
    fireEvent.blur(add);
    const rm = screen.getByLabelText("l1.parameter of variant 2");
    fireEvent.change(rm, { target: { value: "" } });
    fireEvent.blur(rm);
    await flush();
    expect(postMock.mock.calls[1][1].edits[0].json).toEqual([{ op: "set", path: ["variants", 0, "l1.parameter"], value: "Pressure" }]);
    expect(postMock.mock.calls[2][1].edits[0].json).toEqual([{ op: "remove", path: ["variants", 1, "l1.parameter"] }]);

    fireEvent.click(screen.getAllByRole("row")[1]);
    expect(onSelect).toHaveBeenCalledWith(0);
    expect(cellValue("12", 3)).toBe(12);
    expect(cellValue("12", "3")).toBe("12");
    expect(cellValue("x y", undefined)).toBe("x y");
  });

  const pdto = (): ProductDto => ({
    product: { file: P, name: "v", root: "wms", customer: "fmi" }, raw: formatCompactMapped(text), text, hash: "h1", qids: ["l1"], ids: [], hasVariants: true,
    layers: [{ index: 0, name: "fmi:v1", outline: [], resolved: { text: "{}", spans: [] } }, { index: 1, name: "fmi:v2", outline: [], resolved: { text: "{}", spans: [] } }],
    issues: [],
  });
  const editor = () => EditorView.findFromDOM(document.querySelector(".cm-editor") as HTMLElement)!;
  function type(from: string, to: string) {
    const v = editor();
    const at = v.state.doc.toString().indexOf(from);
    expect(at).toBeGreaterThanOrEqual(0);
    act(() => { v.dispatch({ changes: { from: at, to: at + from.length, insert: to }, userEvent: "input" }); });
  }

  it("variant edit asks scope", async () => {
    apiMock.mockImplementation(async () => pdto());
    render(<ProductView route={{ view: "product", file: P, mode: "raw", layer: 1 }} change={{ seq: 0 }} />);
    await flush();
    type("Temperature", "Rain");
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    await flush();
    expect(postMock).not.toHaveBeenCalled();
    expect(screen.getByRole("dialog").textContent).toContain("Variant fmi:v2 is selected");
    // fmi:v2 sets l1.parameter itself: "All variants" would not show in it
    expect(screen.getByRole("note").textContent).toMatch(/Variant fmi:v2 overrides l1\.parameter itself: saved for all variants.*preview will not change/);
    fireEvent.click(screen.getByRole("button", { name: "This variant only" }));
    await flush();
    expect(postMock).toHaveBeenCalledWith("/api/edit", { edits: [{ file: P, baseHash: "h1", json: [{ op: "set", path: ["variants", 1, "l1.parameter"], value: "Rain" }] }], label: `Edit ${P}` });

    // All variants edits the base; Cancel sends nothing
    type("Rain", "Snow");
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    await flush();
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    await flush();
    expect(postMock).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    await flush();
    fireEvent.click(screen.getByRole("button", { name: "All variants" }));
    await flush();
    expect(postMock.mock.calls[1][1].edits[0].json).toEqual([{ op: "set", path: ["views", 0, "layers", 0, "parameter"], value: "Snow" }]);
  });

  it("overridden keys: the selected variant's own overrides of the edited value (or a member above it)", async () => {
    const set = (path: (string | number)[]) => [{ op: "set" as const, path, value: "X" }];
    expect(overriddenKeys(text, set(["views", 0, "layers", 0, "parameter"]), 1)).toEqual({ keys: ["l1.parameter"], count: 1 });
    expect(overriddenKeys(text, set(["views", 0, "layers", 0, "parameter"]), 0)).toEqual({ keys: [], count: 0 });
    expect(overriddenKeys(text, set(["views", 0, "layers", 0, "layer_type"]), 1)).toEqual({ keys: [], count: 0 });
    const t2 = JSON.stringify({ views: [{ layers: [{ qid: "l1", smoother: { size: 1 } }] }],
      variants: [{ name: "a", "l1.smoother": { size: 2 } }, { name: "b", "l1.smoother.size": 3 }, { name: "c" }] });
    expect(overriddenKeys(t2, set(["views", 0, "layers", 0, "smoother", "size"]), 0)).toEqual({ keys: ["l1.smoother.size"], count: 2 });

    // the dialog for a variant that does not override the value has no warning
    apiMock.mockImplementation(async () => pdto());
    render(<ProductView route={{ view: "product", file: P, mode: "raw", layer: 0 }} change={{ seq: 0 }} />);
    await flush();
    type("Temperature", "Rain");
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    await flush();
    expect(screen.getByRole("dialog").textContent).toContain("Variant fmi:v1 is selected");
    expect(screen.queryByRole("note")).toBeNull();
  });

  it("a layer without qid is offered Add qid first; edits outside layers do not ask", async () => {
    const e = [{ op: "set" as const, path: ["views", 0, "layers", 1, "parameter"], value: "X" }];
    const plan = variantOnlyEdits(text, e, 1, new Set(["l1"]));
    expect(plan).toEqual({ ok: false, needsQid: { layer: ["views", 0, "layers", 1], suggest: "isoline_pressure" } });
    expect(variantOnlyEdits(text, e, 1, new Set(["l1"]), { layer: ["views", 0, "layers", 1], qid: "iso" })).toEqual({ ok: true, edits: [
      { op: "set", path: ["views", 0, "layers", 1, "qid"], value: "iso" },
      { op: "set", path: ["variants", 1, "iso.parameter"], value: "X" },
    ] });
    expect(variantOnlyEdits(text, [{ op: "remove", path: ["views", 0, "layers", 0, "parameter"] }], 1, new Set())).toMatchObject({ ok: false, reason: expect.stringMatching(/Removing/) });

    apiMock.mockImplementation(async () => pdto());
    render(<ProductView route={{ view: "product", file: P, mode: "raw", layer: 1 }} change={{ seq: 0 }} />);
    await flush();
    type('"Base"', '"Base 2"');
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    await flush();
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(postMock.mock.calls[0][1].edits[0].json).toEqual([{ op: "set", path: ["title"], value: "Base 2" }]);
    location.hash = "";
  });

  it("the variants tab selects the variant in the product view", async () => {
    apiMock.mockImplementation(async () => pdto());
    render(<ProductView route={{ view: "product", file: P, mode: "variants", layer: 0 }} change={{ seq: 0 }} />);
    await flush();
    fireEvent.click(screen.getAllByRole("row")[2]);
    expect(location.hash).toBe(formatRoute({ view: "product", file: P, mode: "variants", layer: 1 }));
  });
});
