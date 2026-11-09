import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import type { FileDto } from "@smartmet-layer-editor/server/dto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ApiError } from "../src/api";
import { formatRoute } from "../src/route";

const F = "wms/customers/fmi/layers/inc.json";
const apiMock = vi.fn();
vi.mock("../src/api", async (orig) => ({ ...(await orig<typeof import("../src/api")>()), api: (...a: unknown[]) => apiMock(...a) }));
const { FileView } = await import("../src/components/FileView");

const dto = (over: Partial<FileDto> = {}): FileDto => ({
  file: F, kind: "json", text: '{"a":1,\n"b":2}',
  compact: { text: "{\n  a: 1,\n  b: 2\n}", sourceLines: [1, 1, 2, 2] }, issues: [], ...over,
});
const route = (line?: number) => ({ view: "file" as const, file: F, ...(line === undefined ? {} : { line }) });

beforeEach(() => { apiMock.mockReset(); location.hash = ""; });
afterEach(cleanup);

async function show(d: FileDto | Error, line?: number, onScrolled?: (pos: number) => void) {
  if (d instanceof Error) apiMock.mockRejectedValue(d); else apiMock.mockResolvedValue(d);
  const view = render(<FileView route={route(line)} change={{ seq: 0 }} onScrolled={onScrolled} />);
  await act(async () => {});
  return view;
}

describe("FileView", () => {
  it("scrolls to line through sourceLines", async () => {
    const got: number[] = [];
    await show(dto(), 2, (p) => got.push(p));
    // source line 2 is the first display line with sourceLine 2: display line 3, "  b: 2" starts at offset 12
    expect(got).toEqual([dto().compact!.text.indexOf("  b: 2")]);
  });

  it("toggle compact and as-in-file", async () => {
    await show(dto());
    const text = () => document.querySelector(".cm-content")!.textContent;
    expect(text()).toContain("a: 1");
    fireEvent.click(screen.getByRole("button", { name: "As in file" }));
    expect(text()).toContain('"a":1');
    fireEvent.click(screen.getByRole("button", { name: "Compact" }));
    expect(text()).toContain("a: 1");
  });

  it("used-by links", async () => {
    await show(dto({ usedBy: [{ file: "wms/customers/fmi/products/a.json", name: "a" }], duplicates: ["wms/customers/fmi/layers/copy.json"] }));
    expect(screen.getByText("Used by 1 products")).toBeTruthy();
    expect(screen.getByRole("link", { name: "a" }).getAttribute("href")).toBe(formatRoute({ view: "product", file: "wms/customers/fmi/products/a.json", mode: "resolved" }));
    expect(screen.getByText("Same content as")).toBeTruthy();
    expect(screen.getByRole("link", { name: "wms/customers/fmi/layers/copy.json" }).getAttribute("href")).toBe(formatRoute({ view: "file", file: "wms/customers/fmi/layers/copy.json" }));
  });

  it("waits for indexing", async () => {
    await show(dto());
    expect(screen.getByText(/available when indexing finishes/)).toBeTruthy();
  });

  it("too large message", async () => {
    await show(dto({ tooLarge: true, text: undefined, compact: undefined }));
    expect(screen.getByText("File too large to display")).toBeTruthy();
  });

  it("not found", async () => {
    await show(new ApiError("nope", 404));
    expect(screen.getByRole("alert").textContent).toBe(`File not found: ${F}`);
  });

  it("re-scrolls to the line when toggling mode, and highlights it", async () => {
    const got: number[] = [];
    await show(dto(), 2, (p) => got.push(p));
    expect(document.querySelectorAll(".cm-hl-line").length).toBe(1);
    expect(document.querySelector(".cm-hl-line")!.textContent).toBe("  b: 2");
    fireEvent.click(screen.getByRole("button", { name: "As in file" }));
    expect(got).toEqual([dto().compact!.text.indexOf("  b: 2"), dto().text!.indexOf("\n") + 1]);
    expect(document.querySelector(".cm-hl-line")!.textContent).toBe('"b":2}');
  });

  it("keeps the newer file when responses arrive out of order", async () => {
    const resolvers: Record<string, (d: FileDto) => void> = {};
    apiMock.mockImplementation((_p: string, q: { file: string }) => new Promise((r) => { resolvers[q.file] = r; }));
    const { rerender } = render(<FileView route={{ view: "file", file: "a.json" }} change={{ seq: 0 }} />);
    rerender(<FileView route={{ view: "file", file: "b.json" }} change={{ seq: 0 }} />);
    await act(async () => { resolvers["b.json"](dto({ file: "b.json", text: "BBB", compact: undefined })); });
    await act(async () => { resolvers["a.json"](dto({ file: "a.json", text: "AAA", compact: undefined })); });
    expect(document.querySelector(".cm-content")!.textContent).toBe("BBB");
  });

  it("refetches on any change, e.g. when indexing finishes", async () => {
    apiMock.mockResolvedValue(dto());
    const view = render(<FileView route={route()} change={{ seq: 0 }} />);
    await act(async () => {});
    expect(screen.queryByText("Used by 1 products")).toBeNull();
    apiMock.mockResolvedValue(dto({ usedBy: [{ file: "p.json", name: "p" }], duplicates: [] }));
    view.rerender(<FileView route={route()} change={{ seq: 1 }} />);
    await act(async () => {});
    expect(screen.getByText("Used by 1 products")).toBeTruthy();
    apiMock.mockResolvedValue(dto({ text: "changed", compact: undefined, usedBy: [], duplicates: [] }));
    view.rerender(<FileView route={route()} change={{ seq: 2, files: [F] }} />);
    await act(async () => {});
    expect(document.querySelector(".cm-content")!.textContent).toBe("changed");
  });

  it("neutral message without text", async () => {
    await show(dto({ text: undefined, compact: undefined }));
    expect(screen.getByText("No text available")).toBeTruthy();
  });
});
