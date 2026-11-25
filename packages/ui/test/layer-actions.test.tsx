import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import type { DependentsDto, OutlineDto } from "@smartmet-layer-editor/server/dto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { formatRoute } from "../src/route";

const postMock = vi.fn();
const apiMock = vi.fn();
vi.mock("../src/api", async (orig) => ({ ...(await orig<typeof import("../src/api")>()),
  post: (...a: unknown[]) => postMock(...a), api: (...a: unknown[]) => apiMock(...a) }));
const { LayerActions } = await import("../src/components/LayerActions");
const { Outline } = await import("../src/components/Outline");

const F = "wms/customers/fmi/products/a.json";
const INC = "wms/customers/fmi/layers/inc.json";
const text = JSON.stringify({ views: [{ layers: [
  { layer_type: "isoband", qid: "isoband_temperature", parameter: "Temperature" },
  { layer_type: "isoline", parameter: "Pressure" },
  { layer_type: "group", qid: "grp", layers: [] },
] }] }, null, 2);

const node = (over: Partial<OutlineDto> & Pick<OutlineDto, "path">): OutlineDto =>
  ({ kind: "layer", source: { file: F }, children: [], inFile: true, ...over });
const first = node({ path: ["views", 0, "layers", 0], layerType: "isoband", qid: "isoband_temperature", parameter: "Temperature" });
const second = node({ path: ["views", 0, "layers", 1], layerType: "isoline", parameter: "Pressure" });

const group = node({ path: ["views", 0, "layers", 2], layerType: "group", qid: "grp" });
const notify = vi.fn();
const onChanged = vi.fn();
function show(n: OutlineDto, over: Partial<Parameters<typeof LayerActions>[0]> = {}) {
  render(<LayerActions node={n} index={0} count={3} productFile={F} text={text} root={JSON.parse(text)} hash="h0" qids={new Set(["isoband_temperature"])}
    targets={[]} notify={notify} onChanged={onChanged} {...over} />);
}
const menu = (name: string) => fireEvent.click(screen.getByRole("button", { name: `Actions for ${name}` }));
const choose = (name: string | RegExp) => fireEvent.click(screen.getByRole("menuitem", { name }));
const saved = () => postMock.mockResolvedValue({ status: 200, body: { files: [{ file: F, hash: "h1" }], undoId: "u1" } });

const NONE: DependentsDto = { ids: [], refs: [], qidUsers: [], copiedIds: [] };
beforeEach(() => { postMock.mockReset(); apiMock.mockReset(); apiMock.mockResolvedValue(NONE); notify.mockReset(); onChanged.mockReset(); saved(); });
afterEach(cleanup);

describe("layer actions", () => {
  it("duplicate sends edits as one labelled batch, keeping copied qids unique in the whole product", async () => {
    // isoband_temperature_copy exists in an included file: the copy must not take it
    show(first, { qids: new Set(["isoband_temperature", "isoband_temperature_copy"]) });
    menu("isoband_temperature");
    choose("Duplicate");
    await act(async () => {});
    expect(postMock).toHaveBeenCalledTimes(1);
    const [path, body] = postMock.mock.calls[0];
    expect(path).toBe("/api/edit");
    expect(body.label).toBe("Duplicate layer isoband_temperature");
    expect(body.edits).toHaveLength(1);
    expect(body.edits[0]).toMatchObject({ file: F, baseHash: "h0" });
    expect(body.edits[0].json).toEqual([{ op: "insert", path: ["views", 0, "layers"], index: 1,
      value: { layer_type: "isoband", qid: "isoband_temperature_copy2", parameter: "Temperature" } }]);
    expect(onChanged).toHaveBeenCalled();
  });

  it("delete confirms with the layer's compact JSON before sending anything", async () => {
    show(first);
    menu("isoband_temperature");
    choose("Delete…");
    const dlg = screen.getByRole("alertdialog");
    expect(dlg.textContent).toContain('{"layer_type":"isoband","qid":"isoband_temperature","parameter":"Temperature"}');
    expect(postMock).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(postMock).not.toHaveBeenCalled();
    menu("isoband_temperature");
    choose("Delete…");
    await act(async () => {});
    fireEvent.click(screen.getByRole("button", { name: "Delete" }));
    await act(async () => {});
    const body = postMock.mock.calls[0][1];
    expect(body.label).toBe("Delete layer isoband_temperature");
    expect(body.edits[0].json).toEqual([{ op: "remove", path: ["views", 0, "layers", 0] }]);
  });

  it("add qid is prefilled with the suggestion and refuses a qid used anywhere in the product", async () => {
    show(second, { qids: new Set(["isoline_pressure"]) });
    menu("isoline");
    choose("Add qid…");
    const input = screen.getByLabelText("qid") as HTMLInputElement;
    expect(input.value).toBe("isoline_pressure_2");
    fireEvent.change(input, { target: { value: "isoline_pressure" } });
    fireEvent.click(screen.getByRole("button", { name: "Add qid" }));
    expect(screen.getByRole("alert").textContent).toContain("already used");
    expect(postMock).not.toHaveBeenCalled();
    fireEvent.change(input, { target: { value: "p1" } });
    fireEvent.click(screen.getByRole("button", { name: "Add qid" }));
    await act(async () => {});
    expect(postMock.mock.calls[0][1].edits[0].json).toEqual([{ op: "set", path: ["views", 0, "layers", 1, "qid"], value: "p1" }]);
    expect(postMock.mock.calls[0][1].label).toBe("Add qid p1 to layer isoline");
  });

  it("add qid refuses a dot in a press product (block parts are <qid>.<part>)", () => {
    show(second, { root: { ...JSON.parse(text), press: {} } });
    menu("isoline");
    choose("Add qid…");
    fireEvent.change(screen.getByLabelText("qid"), { target: { value: "a.b" } });
    fireEvent.click(screen.getByRole("button", { name: "Add qid" }));
    expect(screen.getByRole("alert").textContent).toContain("cannot contain a dot");
    expect(postMock).not.toHaveBeenCalled();
  });

  it("add layer inserts the skeleton of the chosen type; move up/down use the sibling position", async () => {
    show(first, { count: 2 });
    menu("isoband_temperature");
    choose("Add layer after…");
    fireEvent.change(screen.getByLabelText("Layer type"), { target: { value: "isoband" } });
    fireEvent.click(screen.getByRole("button", { name: "Add" }));
    await act(async () => {});
    expect(postMock.mock.calls[0][1].edits[0].json).toEqual([{ op: "insert", path: ["views", 0, "layers"], index: 1, value: { layer_type: "isoband" } }]);
    cleanup();
    show(first);
    menu("isoband_temperature");
    expect((screen.getByRole("menuitem", { name: "Move up" }) as HTMLButtonElement).disabled).toBe(true);
  });

  it("qids are compared case-insensitively against the whole product", () => {
    show(second, { qids: new Set(["Isoline_Pressure"]) });
    menu("isoline");
    choose("Add qid…");
    expect((screen.getByLabelText("qid") as HTMLInputElement).value).toBe("isoline_pressure_2");
    fireEvent.change(screen.getByLabelText("qid"), { target: { value: "ISOLINE_PRESSURE" } });
    fireEvent.click(screen.getByRole("button", { name: "Add qid" }));
    expect(screen.getByRole("alert").textContent).toContain("already used");
  });

  it("offers Add layer inside only for a layer that has a layers array", () => {
    show(second);
    menu("isoline");
    expect(screen.queryByRole("menuitem", { name: "Add layer inside…" })).toBeNull();
    cleanup();
    show(group);
    menu("grp");
    expect(screen.getByRole("menuitem", { name: "Add layer inside…" })).toBeTruthy();
  });

  it("the menu closes on Escape and on a click outside", () => {
    show(first);
    menu("isoband_temperature");
    fireEvent.keyDown(document, { key: "Escape" });
    expect(screen.queryByRole("menu")).toBeNull();
    menu("isoband_temperature");
    fireEvent.mouseDown(document.body);
    expect(screen.queryByRole("menu")).toBeNull();
  });

  it("an open dialog is closed when the file changed, and a new action clears the old notice", async () => {
    const props = { node: first, index: 0, count: 3, productFile: F, text, root: JSON.parse(text), hash: "h0", qids: new Set<string>(), targets: [], notify, onChanged };
    const { rerender } = render(<LayerActions {...props} />);
    menu("isoband_temperature");
    choose("Delete…");
    expect(screen.getByRole("alertdialog")).toBeTruthy();
    rerender(<LayerActions {...props} hash="h1" />);
    expect(screen.queryByRole("alertdialog")).toBeNull();
    menu("isoband_temperature");
    choose("Duplicate");
    await act(async () => {});
    expect(notify.mock.calls[0]).toEqual([undefined]);
  });

  it("a refused op is reported without sending", async () => {
    show(node({ path: ["views", 0, "layers", 5] }));
    menu("layer");
    choose("Delete…");
    await act(async () => {});
    fireEvent.click(screen.getByRole("button", { name: "Delete" }));
    await act(async () => {});
    expect(postMock).not.toHaveBeenCalled();
    expect(notify).toHaveBeenCalledWith(expect.objectContaining({ kind: "error" }));
  });

  it("is unavailable while there are unsaved edits", () => {
    show(first, { blocked: "Save or discard your edits first" });
    expect((screen.getByRole("button", { name: "Actions for isoband_temperature" }) as HTMLButtonElement).disabled).toBe(true);
  });
});

describe("layer dependents", () => {
  it("delete lists dependents", async () => {
    apiMock.mockResolvedValue({
      ids: [{ id: "lm", users: [{ file: F, path: ["views", 0, "layers", 1, "attributes", "mask"], attr: "mask", line: 12 }] }],
      refs: [{ ref: "ref:views[0].layers[0]", at: ["defs", "x"], file: INC, line: 3, effect: "removed", blocks: false }],
      copiedIds: [],
      qidUsers: [{ qid: "isoband_temperature", kind: "style", where: 'style "warm"', file: F, line: 40 },
        { qid: "isoband_temperature", kind: "variant", where: 'variant "v": isoband_temperature.css', file: F, line: 50 }],
    } satisfies DependentsDto);
    show(first);
    menu("isoband_temperature");
    choose("Delete…");
    expect((screen.getByRole("button", { name: "Delete" }) as HTMLButtonElement).disabled).toBe(true); // still checking
    await act(async () => {});
    expect(apiMock).toHaveBeenCalledWith("/api/dependents", { product: F, path: JSON.stringify(first.path), op: "delete" });
    const dlg = screen.getByRole("alertdialog");
    expect(dlg.textContent).toContain("#lm");
    expect(dlg.textContent).toContain("mask");
    expect(screen.getByRole("link", { name: `${F}:12` }).getAttribute("href")).toBe(formatRoute({ view: "file", file: F, line: 12 }));
    expect(dlg.textContent).toContain("ref:views[0].layers[0]");
    expect(screen.getByRole("link", { name: `${INC}:3` })).toBeTruthy();
    expect(dlg.textContent).toContain('style "warm"');
    expect(dlg.textContent).toContain('variant "v": isoband_temperature.css');
    fireEvent.click(screen.getByRole("button", { name: "Delete" }));
    await act(async () => {});
    expect(postMock.mock.calls[0][1].edits[0].json).toEqual([{ op: "remove", path: first.path }]);
  });

  it("delete without dependents says so", async () => {
    show(first);
    menu("isoband_temperature");
    choose("Delete…");
    await act(async () => {});
    expect(screen.getByRole("alertdialog").textContent).toContain("Nothing else in the product refers to this layer");
  });

  it("move refused by shifted ref", async () => {
    const blocked = 'Moving this layer would make "ref:views[0].layers[1]" in wms/x.json:4 point to a different node; change the ref first';
    apiMock.mockResolvedValue({ ...NONE, blocked });
    show(second, { index: 1 });
    menu("isoline");
    choose("Move down");
    await act(async () => {});
    expect(apiMock).toHaveBeenCalledWith("/api/dependents", { product: F, path: JSON.stringify(second.path), op: "move", to: JSON.stringify(["views", 0, "layers"]), index: "3" });
    expect(postMock).not.toHaveBeenCalled();
    expect(notify).toHaveBeenLastCalledWith({ kind: "error", text: blocked });
    // a delete that would shift a ref is refused the same way: no confirmation is offered
    menu("isoline");
    choose("Delete…");
    await act(async () => {});
    expect(screen.queryByRole("alertdialog")).toBeNull();
    expect(notify).toHaveBeenLastCalledWith({ kind: "error", text: blocked });
    // and so are add and duplicate (an insert)
    menu("isoline");
    choose("Duplicate");
    await act(async () => {});
    expect(apiMock).toHaveBeenLastCalledWith("/api/dependents", { product: F, path: JSON.stringify(second.path), op: "insert", index: "2" });
    expect(postMock).not.toHaveBeenCalled();
  });

  it("a failed dependents check refuses the action", async () => {
    apiMock.mockRejectedValue(new Error("Request failed (500)"));
    show(second, { index: 1 });
    menu("isoline");
    choose("Move up");
    await act(async () => {});
    expect(postMock).not.toHaveBeenCalled();
    expect(notify).toHaveBeenLastCalledWith({ kind: "error", text: expect.stringContaining("Request failed (500)") });
  });

  it("duplicate refused when an included or ref-copied descendant defines an id", async () => {
    apiMock.mockResolvedValue({ ...NONE, copiedIds: [{ id: "landclip", file: INC, line: 7, via: "include" }] });
    show(group);
    menu("grp");
    choose("Duplicate");
    await act(async () => {});
    expect(postMock).not.toHaveBeenCalled();
    expect(notify).toHaveBeenLastCalledWith({ kind: "error", text: `This layer gets the id "landclip" from ${INC}:7; a copy would define it twice` });
    // delete and move do not care
    apiMock.mockResolvedValue({ ...NONE, copiedIds: [{ id: "landclip", file: INC, line: 7, via: "include" }] });
    menu("grp");
    choose("Move up");
    await act(async () => {});
    expect(postMock).toHaveBeenCalledTimes(1);
  });

  it("duplicate renames ids", async () => {
    const t = JSON.stringify({ views: [{ layers: [
      { tag: "mask", attributes: { id: "m" }, layers: [{ tag: "use", attributes: { "xlink:href": "#m" } }] },
    ] }] }, null, 2);
    const mask = node({ path: ["views", 0, "layers", 0], tag: "mask" });
    // m_copy is an id elsewhere in the product (e.g. an included file)
    show(mask, { text: t, root: JSON.parse(t), ids: new Set(["m", "m_copy"]) });
    menu("mask");
    choose("Duplicate");
    await act(async () => {});
    expect(postMock.mock.calls[0][1].edits[0].json).toEqual([{ op: "insert", path: ["views", 0, "layers"], index: 1,
      value: { tag: "mask", attributes: { id: "m_copy2" }, layers: [{ tag: "use", attributes: { "xlink:href": "#m_copy2" } }] } }]);
  });
});

describe("outline", () => {
  it("include node shows link not menu", () => {
    const inc = node({ path: ["views", 0, "layers", 0], layerType: "isoband", source: { file: INC, line: 3, via: "include" } });
    const subst = node({ path: ["views", 0, "layers", 3], layerType: "isoband", source: { file: F, via: "substitution" }, inFile: false });
    const copy = node({ path: ["views", 0, "layers", 4], layerType: "isoband", source: { file: F, line: 2 }, inFile: false });
    inc.inFile = false;
    render(<Outline nodes={[inc, second, subst, copy]} onPick={() => {}} productFile={F} variant="fmi:v1"
      actions={(n) => <button>menu-{n.layerType}</button>} />);
    expect(screen.queryAllByText(/^menu-/).map((e) => e.textContent)).toEqual(["menu-isoline"]);
    expect(screen.getByText("Set by variant fmi:v1")).toBeTruthy();
    expect(screen.getByText("Copied by ref:")).toBeTruthy();
    const link = screen.getByRole("link", { name: INC });
    expect(link.getAttribute("href")).toBe(formatRoute({ view: "file", file: INC, line: 3 }));
    expect(screen.getByText(/Defined in/)).toBeTruthy();
  });
});
