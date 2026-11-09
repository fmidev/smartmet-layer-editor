import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { formatCompactMapped } from "@smartmet-layer-editor/core";
import type { FileDto, ProductDto, ScaleDto } from "@smartmet-layer-editor/server/dto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const postMock = vi.fn();
const scaleMock = vi.fn();
const apiMock = vi.fn();
vi.mock("../src/api", async (orig) => ({ ...(await orig<typeof import("../src/api")>()),
  api: (...a: unknown[]) => apiMock(...a), post: (...a: unknown[]) => postMock(...a), fetchScale: (...a: unknown[]) => scaleMock(...a) }));
const { ScaleEditor, colourText } = await import("../src/components/ScaleEditor");
const { ProductView } = await import("../src/components/ProductView");
const { FileView } = await import("../src/components/FileView");

const P = "wms/customers/fmi/products/t.json";
const L = "wms/customers/fmi/layers/isobands/t.json";
const CSS = "wms/customers/fmi/layers/isobands/t.css";
const H = { [P]: "a".repeat(64), [L]: "b".repeat(64), [CSS]: "c".repeat(64) };
const target = { product: P, layer: ["views", 0, "layers", 0] };

const dto = (over: Partial<ScaleDto> = {}): ScaleDto => ({
  kind: "isoband",
  bands: [
    { lo: 0, hi: 10, qid: "T_0_10", className: "T_0_10", fill: { kind: "rgba", text: "#0000ff", hex: "#0000ff", alpha: 1 }, colourSource: "css", strokeSource: "none",
      source: { file: L, line: 6 }, path: ["isobands", 0], hasAttributes: true },
    { lo: 10, hi: 20, qid: "T_10_20", className: "T_10_20", fill: { kind: "rgba", text: "rgba(255,0,0,0.5)", hex: "#ff0000", alpha: 0.5 }, colourSource: "css", strokeSource: "none",
      source: { file: L, line: 7 }, path: ["isobands", 1], hasAttributes: true },
  ],
  css: "isobands/t.css", cssFile: CSS, layerSource: { file: L, line: 2 }, pattern: { qid: "T_{}_{}", className: "T_{}_{}" },
  issues: [{ severity: "info", code: "scale-css-unused", message: "Class rule .x is unused by this layer's bands", file: CSS }],
  hashes: H, usedBy: { [P]: [], [L]: [{ file: P, name: "t" }], [CSS]: [{ file: P, name: "t" }] }, product: P, ...over,
});

const flush = () => act(async () => {});
const saved = { status: 200, body: { files: [{ file: L, hash: "d".repeat(64) }], undoId: "u1" } };
beforeEach(() => { postMock.mockReset(); scaleMock.mockReset(); postMock.mockResolvedValue(saved); });
afterEach(cleanup);

async function show(d: ScaleDto = dto()) {
  scaleMock.mockResolvedValue(d);
  render(<ScaleEditor target={target} change={{ seq: 0 }} />);
  await flush();
}

describe("scale editor", () => {
  it("renders bands with swatches and bar", async () => {
    await show();
    expect(scaleMock).toHaveBeenCalledWith(target);
    expect((screen.getByLabelText("lolimit 1") as HTMLInputElement).value).toBe("0");
    expect((screen.getByLabelText("hilimit 2") as HTMLInputElement).value).toBe("20");
    expect((screen.getByLabelText("qid 2") as HTMLInputElement).value).toBe("T_10_20");
    expect((screen.getByLabelText("class 1") as HTMLInputElement).value).toBe("T_0_10");
    expect((screen.getByLabelText("colour 1") as HTMLInputElement).value).toBe("#0000ff");
    expect((screen.getByLabelText("alpha 2") as HTMLInputElement).value).toBe("0.5");
    expect(screen.getByTestId("swatch-0").style.background).toBe("rgb(0, 0, 255)");
    const bar = screen.getByTestId("colour-bar");
    const rects = bar.querySelectorAll("rect[aria-label]");
    expect(rects).toHaveLength(2);
    // to scale: equal widths, the higher band on top
    expect(rects[1].getAttribute("fill")).toBe("#ff0000");
    expect(rects[1].getAttribute("fill-opacity")).toBe("0.5");
    expect(Number(rects[1].getAttribute("y"))).toBeLessThan(Number(rects[0].getAttribute("y")));
    expect(rects[0].getAttribute("height")).toBe(rects[1].getAttribute("height"));
    expect(screen.getByText(/scale-css-unused/)).toBeTruthy();
  });

  it("split sends batch", async () => {
    await show();
    expect((screen.getByRole("button", { name: "Split…" }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(screen.getByText("1"));
    fireEvent.click(screen.getByRole("button", { name: "Split…" }));
    fireEvent.change(screen.getByLabelText("Split value"), { target: { value: "5" } });
    fireEvent.click(screen.getByRole("button", { name: "Apply" }));
    await flush();
    expect(postMock).toHaveBeenCalledTimes(1);
    expect(postMock).toHaveBeenCalledWith("/api/scale/op", { target, op: "split", args: { index: 0, at: 5 }, baseHashes: H, label: "Split band 1 at 5" });
    expect(screen.getByRole("status").textContent).toContain("Split band 1 at 5");
    expect(scaleMock).toHaveBeenCalledTimes(2); // reloaded
  });

  it("palette sends css edits", async () => {
    await show();
    fireEvent.click(screen.getByRole("button", { name: "Apply palette…" }));
    fireEvent.click(screen.getByRole("button", { name: "+" }));
    fireEvent.change(screen.getByLabelText("Stop 3"), { target: { value: "#00ff00" } });
    fireEvent.click(screen.getByRole("button", { name: "Apply" }));
    await flush();
    expect(postMock).toHaveBeenCalledWith("/api/scale/op", { target, op: "palette", args: { stops: ["#0000ff", "#ff0000", "#00ff00"], from: 0, to: 2 },
      baseHashes: H, label: "Apply palette to bands 1–2" });
  });

  it("a refused op shows the reason; a conflict reloads", async () => {
    await show();
    postMock.mockResolvedValueOnce({ status: 422, body: { error: "refused", file: P, reason: "Class T_0_10 is shared" } });
    fireEvent.click(screen.getByRole("button", { name: "Regenerate names…" }));
    expect((screen.getByLabelText("qid pattern") as HTMLInputElement).value).toBe("T_{}_{}");
    fireEvent.click(screen.getByRole("button", { name: "Apply" }));
    await flush();
    expect(screen.getByRole("alert").textContent).toBe("Class T_0_10 is shared");
    postMock.mockResolvedValueOnce({ status: 409, body: { error: "conflict", file: CSS, currentHash: "e".repeat(64) } });
    fireEvent.click(screen.getByText("1"));
    fireEvent.click(screen.getByRole("button", { name: "Merge with next" }));
    await flush();
    expect(postMock.mock.calls[1][1]).toMatchObject({ op: "merge", args: { index: 0 } });
    expect(screen.getByRole("alert").textContent).toContain(`${CSS} changed on disk`);
    expect(scaleMock).toHaveBeenCalledTimes(2);
  });

  it("cell edits write the band's own file", async () => {
    await show();
    const lo = screen.getByLabelText("lolimit 2");
    fireEvent.change(lo, { target: { value: "12" } });
    fireEvent.blur(lo);
    await flush();
    expect(postMock).toHaveBeenCalledWith("/api/edit", { edits: [{ file: L, baseHash: H[L], json: [{ op: "set", path: ["isobands", 1, "lolimit"], value: 12 }] }], label: "Set lolimit of band 2" });
    const alpha = screen.getByLabelText("alpha 1");
    fireEvent.change(alpha, { target: { value: "0.25" } });
    fireEvent.blur(alpha);
    await flush();
    expect(postMock.mock.calls[1]).toEqual(["/api/scale/op", { target, op: "colour", args: { index: 0, colour: "rgba(0,0,255,0.25)", which: "fill" }, baseHashes: H, label: "Set colour of band 1" }]);
    expect(colourText("#0000ff", 1)).toBe("#0000ff");
  });

  it("shared css asks first", async () => {
    await show(dto({ usedBy: { [P]: [], [L]: [{ file: P, name: "t" }], [CSS]: [{ file: P, name: "t" }, { file: "wms/customers/fmi/products/u.json", name: "u" }] } }));
    fireEvent.click(screen.getByRole("button", { name: "Apply palette…" }));
    fireEvent.click(screen.getByRole("button", { name: "Apply" }));
    await flush();
    expect(postMock).not.toHaveBeenCalled();
    expect(screen.getByRole("dialog").textContent).toContain(`${CSS} is used by 2 products`);
    fireEvent.click(screen.getByRole("button", { name: "Cancel (discard my edit)" }));
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(postMock).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Apply palette…" }));
    fireEvent.click(screen.getByRole("button", { name: "Apply" }));
    fireEvent.click(screen.getByRole("button", { name: "Edit the shared file" }));
    await flush();
    expect(postMock).toHaveBeenCalledTimes(1);
    expect(postMock.mock.calls[0][1]).toMatchObject({ op: "palette" });
    // asked once per file
    fireEvent.click(screen.getByRole("button", { name: "Apply palette…" }));
    fireEvent.click(screen.getByRole("button", { name: "Apply" }));
    await flush();
    expect(postMock).toHaveBeenCalledTimes(2);
  });

  it("generator fields edit the generated isolines; with a variant, the scope is asked", async () => {
    const text = JSON.stringify({ views: [{ layers: [{ layer_type: "isoline", isolines: { startvalue: 0, endvalue: 10, interval: 1 } }] }], variants: [{ name: "a", title: "A" }] }, null, 2);
    scaleMock.mockResolvedValue(dto({ kind: "isoline-generator", bands: [], generator: { startvalue: 0, endvalue: 10, interval: 1 }, generatorSource: { file: P, line: 3 }, generatorPath: ["views", 0, "layers", 0, "isolines"], cssFile: undefined }));
    render(<ScaleEditor target={target} change={{ seq: 0 }} variant={{ index: 0, name: "a", productFile: P, productText: text, productHash: H[P], qids: new Set(), layerPath: ["views", 0, "layers", 0] }} />);
    await flush();
    const iv = screen.getByLabelText("interval");
    fireEvent.change(iv, { target: { value: "2" } });
    fireEvent.blur(iv);
    expect(postMock).not.toHaveBeenCalled();
    expect(screen.getByRole("dialog").textContent).toContain("Variant a is selected");
    // no qid: add one, then the override goes into the variant
    expect((screen.getByRole("button", { name: "This variant only" }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(screen.getByRole("button", { name: "Add qid and save for this variant only" }));
    await flush();
    expect(postMock).toHaveBeenCalledWith("/api/edit", { edits: [{ file: P, baseHash: H[P], json: [
      { op: "set", path: ["views", 0, "layers", 0, "qid"], value: "isoline" },
      { op: "set", path: ["variants", 0, "isoline.isolines.interval"], value: 2 },
    ] }], label: "Set interval to 2 (variant a)" });
    // All variants: the base generator
    fireEvent.change(iv, { target: { value: "3" } });
    fireEvent.blur(iv);
    fireEvent.click(screen.getByRole("button", { name: "All variants" }));
    await flush();
    expect(postMock.mock.calls[1][1]).toMatchObject({ op: "generator", args: { key: "interval", value: 3 } });
  });

  it("opens from an isoband layer in the outline and from an isoband file", async () => {
    const text = '{ "views": [ { "layers": [ "json:isobands/t.json" ] } ] }\n';
    const pd: ProductDto = { product: { file: P, name: "t", root: "wms", customer: "fmi" }, raw: formatCompactMapped(text), text, hash: H[P], qids: ["t"], ids: [], hasVariants: false,
      layers: [{ index: 0, outline: [{ kind: "view", path: ["views", 0], source: { file: P }, inFile: true, children: [
        { kind: "layer", path: ["views", 0, "layers", 0], layerType: "isoband", qid: "t", source: { file: L, line: 2, via: "include" }, inFile: false, children: [] }] }],
        resolved: { text: "{}", spans: [] } }], issues: [] };
    apiMock.mockResolvedValue(pd);
    scaleMock.mockResolvedValue(dto());
    render(<ProductView route={{ view: "product", file: P }} change={{ seq: 0 }} />);
    await flush();
    fireEvent.click(screen.getByRole("button", { name: "Colour scale of t" }));
    await flush();
    expect(scaleMock).toHaveBeenCalledWith({ product: P, layer: ["views", 0, "layers", 0] });
    expect(screen.getByTestId("colour-bar")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Close scale" }));
    expect(screen.queryByTestId("colour-bar")).toBeNull();
    cleanup();

    const ftext = '{ "layer_type": "isoband", "isobands": [] }\n';
    const fd: FileDto = { file: L, kind: "json", text: ftext, compact: formatCompactMapped(ftext), hash: H[L], issues: [], usedBy: [], duplicates: [] };
    apiMock.mockResolvedValue(fd);
    scaleMock.mockReset();
    scaleMock.mockResolvedValue(dto({ contexts: [{ product: P, name: "t", cssFile: CSS }, { product: "wms/customers/fmi/products/u.json", name: "u", cssFile: "wms/customers/fmi/layers/u.css" }] }));
    render(<FileView route={{ view: "file", file: L }} change={{ seq: 0 }} />);
    await flush();
    fireEvent.click(screen.getByRole("button", { name: "Colour scale" }));
    await flush();
    expect(scaleMock).toHaveBeenCalledWith({ file: L });
    // the products using the file disagree on the CSS: choose one
    fireEvent.change(screen.getByLabelText("CSS context"), { target: { value: "wms/customers/fmi/products/u.json" } });
    await flush();
    expect(scaleMock).toHaveBeenLastCalledWith({ file: L, product: "wms/customers/fmi/products/u.json" });
    expect(screen.getByLabelText("CSS context")).toBeTruthy();
  });
});
