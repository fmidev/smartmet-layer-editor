import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import type { LayerDto, ProductDto } from "@smartmet-layer-editor/server/dto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ApiError } from "../src/api";
import { formatRoute, type Route } from "../src/route";

const F = "wms/customers/fmi/products/a.json";
const INC = "wms/customers/fmi/layers/inc.json";
const apiMock = vi.fn();
vi.mock("../src/api", async (orig) => ({ ...(await orig<typeof import("../src/api")>()), api: (...a: unknown[]) => apiMock(...a) }));
const { ProductView } = await import("../src/components/ProductView");

const text = '{\n  "name": "x",\n  "inc": 1\n}';
const layer = (i: number, name: string): LayerDto => ({
  index: i, name,
  resolved: { text, spans: [{ from: 21, to: 28, source: { file: INC, line: 7, via: "include" } }] },
  outline: [{ kind: "layer", path: [], layerType: "wms", qid: "q1", parameter: "T", source: { file: F, line: 2 }, span: [2, 10], inFile: true, children: [
    { kind: "layer", path: [], tag: "child", source: { file: INC, line: 7, via: "include" }, span: [21, 28], inFile: false, children: [] }] }],
});
const dto = (over: Partial<ProductDto> = {}): ProductDto => ({
  product: { file: F, name: "a", layerName: "lay", root: "wms", customer: "fmi" },
  raw: { text, sourceLines: [1, 2, 5, 6] }, qids: [], ids: [], hasVariants: false, layers: [layer(0, "lay")],
  issues: [{ severity: "warning", code: "json-syntax", message: "careful", file: F, line: 5 }], ...over,
});
const route = (r: Partial<Extract<Route, { view: "product" }>> = {}): Extract<Route, { view: "product" }> => ({ view: "product", file: F, mode: "resolved", ...r });
const noChange = { seq: 0 };

beforeEach(() => { apiMock.mockReset(); location.hash = ""; });
afterEach(cleanup);

async function show(d: ProductDto, r: Extract<Route, { view: "product" }> = route()) {
  apiMock.mockResolvedValue(d);
  const view = render(<ProductView route={r} change={noChange} />);
  await act(async () => {});
  return view;
}

describe("ProductView", () => {
  it("toggle raw and resolved", async () => {
    await show(dto());
    expect(screen.getByText("lay", { selector: ".layer-name" })).toBeTruthy();
    const nums = () => [...document.querySelectorAll(".cm-lineNumbers .cm-gutterElement")].filter((e) => (e as HTMLElement).style.visibility !== "hidden").map((e) => e.textContent).filter((t) => t);
    expect(nums()).toEqual(["1", "2", "3", "4"]);
    fireEvent.click(screen.getByRole("button", { name: "Raw" }));
    expect(location.hash).toBe(formatRoute(route({ mode: "raw" })));
    cleanup();
    await show(dto(), route({ mode: "raw" }));
    expect(nums()).toEqual(["1", "2", "5", "6"]);
  });

  it("variant selector and note", async () => {
    await show(dto({ hasVariants: true, layers: [layer(0, "v0"), layer(1, "v1")] }));
    expect(screen.getByText("This file publishes only its variants (2 layers)")).toBeTruthy();
    fireEvent.change(screen.getByRole("combobox"), { target: { value: "1" } });
    expect(location.hash).toBe(formatRoute(route({ layer: 1 })));
  });

  it("outline marks included layers", async () => {
    await show(dto());
    expect(screen.getByText("inc")).toBeTruthy();
    expect(screen.getByText("wms")).toBeTruthy();
    expect(screen.getByText("q1")).toBeTruthy();
  });

  it("outline rows are links to their source", async () => {
    await show(dto());
    expect(screen.getByText("child").closest("a")!.getAttribute("href")).toBe(formatRoute({ view: "file", file: INC, line: 7 }));
    expect(screen.getByText("wms").closest("a")!.getAttribute("href")).toBe(formatRoute({ view: "file", file: F, line: 2 }));
  });

  it("outline click in raw mode routes to the include file at its line", async () => {
    await show(dto(), route({ mode: "raw" }));
    fireEvent.click(screen.getByText("child"));
    expect(location.hash).toBe(formatRoute({ view: "file", file: INC, line: 7 }));
  });

  it("outline click scrolls to the span (resolved) or the nearest source line (raw)", async () => {
    const view = await show(dto());
    const spy = vi.fn();
    view.unmount();
    apiMock.mockResolvedValue(dto());
    render(<ProductView route={route()} change={noChange} onScrolled={spy} />);
    await act(async () => {});
    fireEvent.click(screen.getByText("child"));
    expect(spy).toHaveBeenLastCalledWith(21);
    cleanup();
    render(<ProductView route={route({ mode: "raw" })} change={noChange} onScrolled={spy} />);
    await act(async () => {});
    fireEvent.click(screen.getByText("wms")); // source line 2 -> display line 2
    expect(spy).toHaveBeenLastCalledWith(2);
  });

  it("outline click in raw mode uses the greatest source line <= target, first on ties", async () => {
    const spy = vi.fn();
    const d = dto({ raw: { text, sourceLines: [1, 2, 2, 7] } });
    d.layers[0].outline[0].source = { file: F, line: 4 };
    apiMock.mockResolvedValue(d);
    render(<ProductView route={route({ mode: "raw" })} change={noChange} onScrolled={spy} />);
    await act(async () => {});
    fireEvent.click(screen.getByText("wms"));
    expect(spy).toHaveBeenLastCalledWith(2); // display line 2 starts at offset 2
  });

  it("does not re-scroll when the mode is toggled after an outline click", async () => {
    const spy = vi.fn();
    apiMock.mockResolvedValue(dto());
    const { rerender } = render(<ProductView route={route()} change={noChange} onScrolled={spy} />);
    await act(async () => {});
    fireEvent.click(screen.getByText("child"));
    expect(spy).toHaveBeenCalledTimes(1);
    rerender(<ProductView route={route({ mode: "raw" })} change={noChange} onScrolled={spy} />);
    await act(async () => {});
    expect(spy).toHaveBeenCalledTimes(1);
  });

  it("shows issues of an unparseable product", async () => {
    await show(dto({ layers: [], raw: { text: "{ oops", sourceLines: [1] },
      issues: [{ severity: "error", code: "json-syntax", message: "bad json", file: F, line: 1 }] }));
    expect(document.querySelector(".cm-content")!.textContent).toContain("{ oops");
    expect(screen.getByText("bad json")).toBeTruthy();
    expect(document.querySelector(".outline")).toBeNull();
    const link = screen.getByRole("link", { name: `${F}:1` });
    expect(link.getAttribute("href")).toBe(formatRoute({ view: "file", file: F, line: 1 }));
    expect(document.querySelectorAll(".cm-issue-marker").length).toBe(1);
  });

  it("says when the product is gone", async () => {
    apiMock.mockRejectedValue(new ApiError("Request failed (404)", 404));
    render(<ProductView route={route()} change={noChange} />);
    await act(async () => {});
    expect(screen.getByText(`Product not found: ${F}`)).toBeTruthy();
  });

  it("refetches on changed event", async () => {
    apiMock.mockResolvedValue(dto());
    // the suggestions (also asked after each change) are counted apart
    const productCalls = () => apiMock.mock.calls.filter((c) => c[0] === "/api/product").length;
    const { rerender } = render(<ProductView route={route()} change={noChange} />);
    await act(async () => {});
    expect(productCalls()).toBe(1);
    expect(apiMock).toHaveBeenCalledWith("/api/product", { file: F });
    const change = async (files?: string[]) => {
      rerender(<ProductView route={route()} change={{ seq: ++seq, files }} />);
      await act(async () => {});
    };
    let seq = 0;
    await change(["unrelated.json"]);
    expect(productCalls()).toBe(1);
    await change([INC]);
    expect(productCalls()).toBe(2);
    await change([F]);
    expect(productCalls()).toBe(3);
    await change(undefined);
    expect(productCalls()).toBe(4);
  });
});
