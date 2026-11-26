import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import type { JsonValue } from "@smartmet-layer-editor/core";
import type { ScaleDto } from "@smartmet-layer-editor/server/dto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const apiMock = vi.fn();
const postMock = vi.fn();
vi.mock("../src/api", async (orig) => ({ ...(await orig<typeof import("../src/api")>()),
  api: (...a: unknown[]) => apiMock(...a), post: (...a: unknown[]) => postMock(...a) }));
const { SuggestionsButton, SuggestionsPanel, SuggestionsProvider } = await import("../src/components/EditorSuggestions");
const { RefactorHost } = await import("../src/components/RefactorDialog");
const { ScaleChecks } = await import("../src/components/ScaleChecks");

const P = "wms/customers/fmi/products/t.json";
const H = "a".repeat(64);
const product: JsonValue = { producer: "pal_skandinavia", views: [{ layers: [{ qid: "temp", layer_type: "isoband", parameter: "Temperature" }] }] };
const flush = () => act(async () => { await new Promise((r) => setTimeout(r, 0)); });

beforeEach(() => { apiMock.mockReset(); postMock.mockReset(); sessionStorage.clear(); vi.useFakeTimers({ shouldAdvanceTime: true }); });
afterEach(() => { cleanup(); vi.useRealTimers(); });

const view = (root: JsonValue) => render(
  <RefactorHost><SuggestionsProvider file={P} hash={H} root={root}><div className="preview-tabs"><button>Map</button><SuggestionsButton /></div><SuggestionsPanel /></SuggestionsProvider></RefactorHost>);
const quiet = async () => { await act(async () => { vi.advanceTimersByTime(1000); }); await flush(); };

describe("editor suggestions", () => {
  it("the button shows only with suggestions; the panel groups them with their basis", async () => {
    const { container } = view({ views: [{ layers: [{ qid: "w", layer_type: "isoband", parameter: "WindSpeedMS" }] }] });
    await quiet();
    expect(container.querySelector(".suggest-slot")).toBeTruthy();
    expect(screen.queryByRole("button", { name: /Suggestions/ })).toBeNull();
    cleanup();
    view(product);
    await quiet();
    const button = screen.getByRole("button", { name: "Suggestions (1)" });
    expect(screen.queryByRole("region", { name: "Suggestions" })).toBeNull();
    fireEvent.click(button);
    const panel = screen.getByRole("region", { name: "Suggestions" });
    const group = within(panel).getByRole("group", { name: "temp" });
    expect(within(group).getByText("printed style")).toBeTruthy();
    expect(within(group).getByText(/Printed-style smoothing for Temperature/)).toBeTruthy();
  });

  it("Preview… shows the diff of the edit and Apply saves it; nothing before", async () => {
    view(product);
    await quiet();
    fireEvent.click(screen.getByRole("button", { name: "Suggestions (1)" }));
    postMock.mockResolvedValueOnce({ status: 200, body: { files: [{ file: P, before: '{"a":1}\n', after: '{"a":1,"filter":2}\n' }] } });
    fireEvent.click(screen.getByRole("button", { name: "Preview…" }));
    await flush();
    expect(postMock).toHaveBeenCalledWith("/api/edit/preview", { edits: [{ file: P, baseHash: H,
      json: [{ op: "set", path: ["views", 0, "layers", 0, "filter"], value: { bezier: { accuracy: 2, maxdepth: 8 } } }] }], label: "temp: printed-style smoothing" });
    expect(screen.getByRole("dialog")).toBeTruthy();
    expect(screen.getByRole("region", { name: `Diff of ${P}` })).toBeTruthy();
    expect(postMock).toHaveBeenCalledTimes(1);
    postMock.mockResolvedValueOnce({ status: 200, body: { files: [{ file: P, hash: "b".repeat(64) }], undoId: "u1" } });
    fireEvent.click(screen.getByRole("button", { name: "Apply" }));
    await flush();
    expect(postMock).toHaveBeenLastCalledWith("/api/edit", expect.objectContaining({ label: "temp: printed-style smoothing" }));
    expect(screen.getByText(/Applied as one undoable change/)).toBeTruthy();
  });

  it("a dismissed suggestion stays dismissed for the session", async () => {
    view(product);
    await quiet();
    fireEvent.click(screen.getByRole("button", { name: "Suggestions (1)" }));
    fireEvent.click(screen.getByRole("button", { name: "Dismiss" }));
    expect(screen.getByText("No suggestions.")).toBeTruthy();
    cleanup();
    view(product);
    await quiet();
    expect(screen.queryByRole("button", { name: /Suggestions \(/ })).toBeNull();
  });
});

const band = (lo: number, hi: number, hex: string, i: number): ScaleDto["bands"][number] => ({
  lo, hi, qid: `T_${lo}_${hi}`, className: `T_${lo}_${hi}`, fill: { kind: "rgba", text: hex, hex, alpha: 1 }, colourSource: "css", strokeSource: "none", strokeWidthSource: "none",
  source: { file: "l.json" }, path: ["isobands", i], hasAttributes: true,
});
const scale = (bands: ScaleDto["bands"], over: Partial<ScaleDto> = {}): ScaleDto => ({ kind: "isoband", bands, layerSource: { file: "l.json" }, issues: [], hashes: {}, product: P, ...over });

describe("scale checks", () => {
  it("readability, the temperature convention and densify", () => {
    const op = vi.fn();
    render(<ScaleChecks dto={scale([band(-3, 2, "#2050c0", 0), band(2, 12, "#2151c1", 1), band(12, 22, "#c03020", 2)], { parameter: "Temperature" })}
      sel={1} locked={false} op={op} structural={["l.json"]} colourFiles={["l.json"]} />);
    expect(screen.getByText(/Bands 1 and 2 look alike/)).toBeTruthy();
    expect(screen.getByText(/No band edge at 0 °C \(the nearest is 2\)/)).toBeTruthy();
    expect(screen.getByText(/5 °C bands are the usual ones/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Shift the limits by -2" }));
    expect(op).toHaveBeenLastCalledWith("shift", { delta: -2 }, "Shift the limits by -2", ["l.json"]);
    fireEvent.change(screen.getByLabelText("Parts"), { target: { value: "3" } });
    fireEvent.click(screen.getByRole("button", { name: "the selected band" }));
    expect(op).toHaveBeenLastCalledWith("densify", { parts: 3, from: 1, to: 2 }, "Densify band 2 into 3", ["l.json"]);
    fireEvent.click(screen.getByRole("button", { name: "every band" }));
    expect(op).toHaveBeenLastCalledWith("densify", { parts: 3 }, "Densify every band into 3", ["l.json"]);
  });

  it("commonly used with the parameter: copy the colours of another scale", async () => {
    const op = vi.fn();
    const source = { product: "wms/customers/fmi/products/u.json", layer: ["views", 0, "layers", 0] };
    apiMock.mockResolvedValue({ parameter: "Temperature", scales: [{ label: "isobands/t.json", count: 14, products: ["a"], source }, { label: "written in t", count: 1, products: ["t"], source: { product: P, layer: [] }, current: true }] });
    render(<ScaleChecks dto={scale([band(0, 5, "#000000", 0), band(5, 10, "#ffffff", 1)], { parameter: "Temperature" })} sel={undefined} locked={false} op={op}
      structural={[]} colourFiles={["c.css"]} usageTarget={{ product: P, layer: ["views", 0, "layers", 0] }} />);
    fireEvent.click(screen.getByRole("button", { name: "Commonly used with Temperature…" }));
    await flush();
    expect(apiMock).toHaveBeenCalledWith("/api/scale/usage", { product: P, layer: JSON.stringify(["views", 0, "layers", 0]) });
    expect(screen.getByText("isobands/t.json")).toBeTruthy();
    expect(screen.getAllByRole("button", { name: "Copy its colours" })).toHaveLength(1);
    fireEvent.click(screen.getByRole("button", { name: "Copy its colours" }));
    expect(op).toHaveBeenLastCalledWith("copyPalette", { source }, "Copy the colours of isobands/t.json", ["c.css"]);
  });
});
