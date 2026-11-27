import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { PressProductsDto, TreeDto } from "@smartmet-layer-editor/server/dto";

const apiMock = vi.fn();
const blobMock = vi.fn();
const postMock = vi.fn();
vi.mock("../src/api", async (orig) => ({ ...(await orig<typeof import("../src/api")>()),
  api: (...a: unknown[]) => apiMock(...a), getBlob: (...a: unknown[]) => blobMock(...a), post: (...a: unknown[]) => postMock(...a) }));
const { PressBrowse } = await import("../src/components/PressBrowse");

const A = "dali/customers/press/products/a.json";
const B = "dali/customers/press/products/converted/local_paper.json";
const tree: TreeDto = { checkout: "/c", roots: [{ root: "dali", resources: [], customers: [
  { name: "fmi", products: [], layerFiles: [] },
  { name: "press", layerFiles: [], products: [] },
] }] };
const PRODUCTS: PressProductsDto = { customer: "press", products: [
  { file: A, hash: "ha", name: "a", folder: "", title: "Weather A", page: { width: 210, height: 297, unit: "mm" } },
  { file: B, hash: "hb", name: "converted/local_paper", folder: "converted", title: "Local Paper" },
] };

// IntersectionObserver: cards become visible when the test says so
let observers: { cb: IntersectionObserverCallback; els: Element[] }[] = [];
class FakeObserver {
  private entry: { cb: IntersectionObserverCallback; els: Element[] };
  constructor(cb: IntersectionObserverCallback) { this.entry = { cb, els: [] }; observers.push(this.entry); }
  observe(el: Element) { this.entry.els.push(el); }
  unobserve() {}
  disconnect() { this.entry.els = []; }
}
const showAll = async () => {
  await act(async () => {
    for (const o of observers) o.cb(o.els.map((target) => ({ target, isIntersecting: true }) as unknown as IntersectionObserverEntry), {} as IntersectionObserver);
  });
};

beforeEach(() => {
  observers = [];
  vi.stubGlobal("IntersectionObserver", FakeObserver);
  vi.stubGlobal("URL", Object.assign(URL, { createObjectURL: () => "blob:x", revokeObjectURL: () => {} }));
  apiMock.mockReset(); blobMock.mockReset(); postMock.mockReset();
  apiMock.mockImplementation((path: string) => Promise.resolve(path === "/api/press/products" ? PRODUCTS : undefined));
  blobMock.mockResolvedValue({ ok: true, value: new Blob(["png"]) });
  window.location.hash = "";
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

const cards = () => screen.queryAllByRole("button", { name: /^card / }).map((c) => c.getAttribute("aria-label"));

describe("press product browser", () => {
  it("lists the cards of the customer, filtered by folder and text", async () => {
    render(<PressBrowse tree={tree} customer="press" />);
    await act(async () => {});
    expect(apiMock).toHaveBeenCalledWith("/api/press/products", { customer: "press" });
    expect(cards()).toEqual(["card a", "card converted/local_paper"]);
    fireEvent.change(screen.getByLabelText("Folder"), { target: { value: "converted" } });
    expect(cards()).toEqual(["card converted/local_paper"]);
    fireEvent.change(screen.getByLabelText("Folder"), { target: { value: "*" } });
    fireEvent.change(screen.getByLabelText("Filter"), { target: { value: "local paper" } });
    expect(cards()).toEqual(["card converted/local_paper"]);
  });

  it("only visible cards fetch", async () => {
    render(<PressBrowse tree={tree} customer="press" />);
    await act(async () => {});
    expect(blobMock).not.toHaveBeenCalled();
    await showAll();
    expect(blobMock).toHaveBeenCalledWith("/api/press/thumbnail", { product: A });
    blobMock.mockClear();
    fireEvent.change(screen.getByLabelText("Time"), { target: { value: "2026-11-20T15:37" } });
    await showAll();
    expect(blobMock).toHaveBeenCalledWith("/api/press/thumbnail", { product: A, time: "2026-11-20T15:37:00Z" });
  });

  it("a failed thumbnail shows the server's text", async () => {
    blobMock.mockResolvedValue({ ok: false, status: 502, body: { error: "server", status: 500, text: "No data available for producer 'x'" } });
    render(<PressBrowse tree={tree} customer="press" />);
    await act(async () => {});
    await showAll();
    expect(screen.getAllByText(/No data available for producer 'x'/)).toHaveLength(2);
  });

  it("Render again asks with refresh=1", async () => {
    render(<PressBrowse tree={tree} customer="press" />);
    await act(async () => {});
    await showAll();
    blobMock.mockClear();
    fireEvent.click(screen.getByRole("button", { name: "Render again" }));
    await showAll();
    expect(blobMock).toHaveBeenCalledWith("/api/press/thumbnail", { product: A, refresh: "1" });
  });

  it("Open goes to the Press view of the product", async () => {
    render(<PressBrowse tree={tree} customer="press" />);
    await act(async () => {});
    fireEvent.click(screen.getByRole("button", { name: "card a" }));
    fireEvent.click(screen.getByRole("button", { name: "Open" }));
    expect(window.location.hash).toBe(`#/product/${encodeURIComponent(A)}?mode=press`);
  });
});
