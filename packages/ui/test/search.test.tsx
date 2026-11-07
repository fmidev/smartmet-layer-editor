import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../src/api", () => ({ api: vi.fn() }));
import { api } from "../src/api";
import { Search } from "../src/components/Search";
import { formatRoute } from "../src/route";

const ready = { state: "ready" as const, done: 3, total: 3, builtAt: "2026-11-07T10:00:00.000Z" };

beforeEach(() => { vi.useFakeTimers(); window.location.hash = ""; });
afterEach(() => { cleanup(); vi.useRealTimers(); vi.mocked(api).mockReset(); });

describe("Search", () => {
  it("debounces and renders hits", async () => {
    vi.mocked(api).mockResolvedValue({
      indexing: false,
      hits: [
        { kind: "customer", root: "wms", customer: "fmi", label: "fmi", field: "name", value: "fmi" },
        { kind: "product", root: "wms", customer: "fmi", file: "wms/customers/fmi/products/t.json", label: "temperature", field: "title", value: "Temp" },
      ],
    });
    render(<Search index={ready} />);
    const box = screen.getByRole("searchbox");
    for (const q of ["t", "te", "tem"]) { fireEvent.change(box, { target: { value: q } }); await act(() => vi.advanceTimersByTimeAsync(50)); }
    expect(api).not.toHaveBeenCalled();
    await act(() => vi.advanceTimersByTimeAsync(200));
    expect(api).toHaveBeenCalledTimes(1);
    expect(api).toHaveBeenCalledWith("/api/search", { q: "tem", limit: "50" });
    expect(screen.getByText("temperature")).toBeTruthy();
    expect(screen.getByText("Temp")).toBeTruthy();
    fireEvent.keyDown(box, { key: "ArrowDown" });
    fireEvent.keyDown(box, { key: "Enter" });
    expect(window.location.hash).toBe("#/product/wms%2Fcustomers%2Ffmi%2Fproducts%2Ft.json");
  });

  it("indexing message", () => {
    render(<Search index={{ state: "building", done: 5, total: 20 }} />);
    expect(screen.getByText("Search is available when indexing finishes (5 / 20)")).toBeTruthy();
    expect((screen.getByRole("searchbox") as HTMLInputElement).disabled).toBe(true);
  });

  it("stays usable while a rebuild runs, saying it is updating", async () => {
    vi.mocked(api).mockResolvedValue({ indexing: false, hits: [
      { kind: "product", root: "wms", customer: "fmi", file: "wms/customers/fmi/products/t.json", label: "temperature", field: "title", value: "Temp" },
    ] });
    const view = render(<Search index={ready} />);
    const box = screen.getByRole("searchbox") as HTMLInputElement;
    box.focus();
    fireEvent.change(box, { target: { value: "tem" } });
    await act(() => vi.advanceTimersByTimeAsync(250));
    expect(screen.getByText("temperature")).toBeTruthy();
    view.rerender(<Search index={{ ...ready, state: "building", done: 1 }} />);
    await act(() => vi.advanceTimersByTimeAsync(250));
    expect(box.disabled).toBe(false);
    expect(document.activeElement).toBe(box);
    expect(screen.getByText("temperature")).toBeTruthy();
    expect(screen.getByText("updating…")).toBeTruthy();
    view.rerender(<Search index={{ ...ready, builtAt: "2026-11-07T10:01:00.000Z" }} />);
    expect(screen.queryByText("updating…")).toBeNull();
  });

  it("says so when the first build failed", () => {
    render(<Search index={{ state: "failed", done: 1, total: 20 }} />);
    expect(screen.getByText("Indexing failed; see the server log")).toBeTruthy();
    expect((screen.getByRole("searchbox") as HTMLInputElement).disabled).toBe(true);
  });

  it("hits are links", async () => {
    vi.mocked(api).mockResolvedValue({ indexing: false, hits: [
      { kind: "file", root: "wms", customer: "fmi", file: "wms/customers/fmi/layers/l.json", label: "l.json", field: "file", value: "l.json" },
    ] });
    render(<Search index={ready} />);
    fireEvent.change(screen.getByRole("searchbox"), { target: { value: "l" } });
    await act(() => vi.advanceTimersByTimeAsync(250));
    const link = screen.getByRole("link", { name: /l\.json/ });
    expect(link.getAttribute("href")).toBe(formatRoute({ view: "file", file: "wms/customers/fmi/layers/l.json" }));
  });
});

describe("Search customer hits", () => {
  it("skips customers in navigation and renders them non-clickable", async () => {
    vi.mocked(api).mockResolvedValue({
      indexing: false,
      hits: [
        { kind: "customer", root: "wms", customer: "fmi", label: "fmi", field: "name", value: "fmi" },
        { kind: "product", root: "wms", customer: "fmi", file: "wms/customers/fmi/products/a.json", label: "a", field: "name", value: "a" },
        { kind: "product", root: "wms", customer: "fmi", file: "wms/customers/fmi/products/b.json", label: "b", field: "name", value: "b" },
      ],
    });
    render(<Search index={ready} />);
    const box = screen.getByRole("searchbox");
    fireEvent.change(box, { target: { value: "x" } });
    await act(() => vi.advanceTimersByTimeAsync(250));
    fireEvent.click(screen.getByText("fmi", { selector: ".label" }));
    expect(window.location.hash).toBe("");
    fireEvent.keyDown(box, { key: "ArrowDown" });
    fireEvent.keyDown(box, { key: "Enter" });
    expect(window.location.hash).toContain("b.json");
    fireEvent.keyDown(box, { key: "ArrowUp" });
    fireEvent.keyDown(box, { key: "ArrowUp" });
    fireEvent.keyDown(box, { key: "Enter" });
    expect(window.location.hash).toContain("a.json");
  });
});
