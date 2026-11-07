import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import type { FileDto } from "@tessera/server/dto";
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
});
