import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import type { OutlineDto } from "@smartmet-layer-editor/server/dto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { formatRoute } from "../src/route";

const postMock = vi.fn();
vi.mock("../src/api", async (orig) => ({ ...(await orig<typeof import("../src/api")>()), post: (...a: unknown[]) => postMock(...a) }));
const { LayerActions } = await import("../src/components/LayerActions");
const { Outline } = await import("../src/components/Outline");

const F = "wms/customers/fmi/products/a.json";
const INC = "wms/customers/fmi/layers/inc.json";
const text = JSON.stringify({ views: [{ layers: [
  { layer_type: "isoband", qid: "isoband_temperature", parameter: "Temperature" },
  { layer_type: "isoline", parameter: "Pressure" },
] }] }, null, 2);

const node = (over: Partial<OutlineDto> & Pick<OutlineDto, "path">): OutlineDto =>
  ({ kind: "layer", source: { file: F }, children: [], ...over });
const first = node({ path: ["views", 0, "layers", 0], layerType: "isoband", qid: "isoband_temperature", parameter: "Temperature" });
const second = node({ path: ["views", 0, "layers", 1], layerType: "isoline", parameter: "Pressure" });

const notify = vi.fn();
const onChanged = vi.fn();
function show(n: OutlineDto, over: Partial<Parameters<typeof LayerActions>[0]> = {}) {
  render(<LayerActions node={n} index={0} count={2} productFile={F} text={text} hash="h0" qids={new Set(["isoband_temperature"])}
    targets={[]} notify={notify} onChanged={onChanged} {...over} />);
}
const menu = (name: string) => fireEvent.click(screen.getByRole("button", { name: `Actions for ${name}` }));
const choose = (name: string | RegExp) => fireEvent.click(screen.getByRole("menuitem", { name }));
const saved = () => postMock.mockResolvedValue({ status: 200, body: { files: [{ file: F, hash: "h1" }], undoId: "u1" } });

beforeEach(() => { postMock.mockReset(); notify.mockReset(); onChanged.mockReset(); saved(); });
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

  it("a refused op is reported without sending", async () => {
    show(node({ path: ["views", 0, "layers", 5] }));
    menu("layer");
    choose("Delete…");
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

describe("outline", () => {
  it("include node shows link not menu", () => {
    const inc = node({ path: ["views", 0, "layers", 0], layerType: "isoband", source: { file: INC, line: 3, via: "include" } });
    render(<Outline nodes={[inc, second]} onPick={() => {}} productFile={F}
      actions={(n) => <button>menu-{n.layerType}</button>} />);
    expect(screen.queryByText("menu-isoband")).toBeNull();
    expect(screen.getByText("menu-isoline")).toBeTruthy();
    const link = screen.getByRole("link", { name: INC });
    expect(link.getAttribute("href")).toBe(formatRoute({ view: "file", file: INC, line: 3 }));
    expect(screen.getByText(/Defined in/)).toBeTruthy();
  });
});
