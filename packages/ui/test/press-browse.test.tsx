import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { PressProductsDto, TreeDto } from "@smartmet-layer-editor/server/dto";
import { demoCopyEdits, parseJsonDoc } from "@smartmet-layer-editor/core";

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
  { name: "press", layerFiles: [], products: [{ file: B, name: "converted/local_paper" }, { file: "dali/customers/press/products/demos/old.json", name: "demos/old" }] },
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
  apiMock.mockImplementation((path: string) => Promise.resolve(path === "/api/press/products" ? PRODUCTS
    : path === "/api/file" ? { file: B, kind: "json", hash: "hb", issues: [], text: SOURCE } : undefined));
  postMock.mockResolvedValue({ status: 200, body: { files: [], undoId: "u" } });
  blobMock.mockResolvedValue({ ok: true, value: new Blob(["png"]) });
  window.location.hash = "";
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

const SOURCE = '{\n "title": "Local Paper",\n "template": { "from": "x.json" },\n "views": []\n}\n';
const fill = (label: string, value: string) => fireEvent.change(screen.getByLabelText(label), { target: { value } });
const openClone = async () => {
  render(<PressBrowse tree={tree} customer="press" />);
  await act(async () => {});
  fireEvent.click(screen.getByRole("button", { name: "card converted/local_paper" }));
  fireEvent.click(screen.getByRole("button", { name: "Clone…" }));
};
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
    expect(blobMock).toHaveBeenCalledWith("/api/press/thumbnail", { product: A }, expect.any(AbortSignal));
    blobMock.mockClear();
    fireEvent.change(screen.getByLabelText("Time"), { target: { value: "2026-11-20T15:37" } });
    await showAll();
    expect(blobMock).toHaveBeenCalledWith("/api/press/thumbnail", { product: A, time: "2026-11-20T15:37:00Z" }, expect.any(AbortSignal));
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
    expect(blobMock).toHaveBeenCalledWith("/api/press/thumbnail", { product: A, refresh: "1" }, expect.any(AbortSignal));
  });

  it("Open goes to the Press view of the product", async () => {
    render(<PressBrowse tree={tree} customer="press" />);
    await act(async () => {});
    fireEvent.click(screen.getByRole("button", { name: "card a" }));
    fireEvent.click(screen.getByRole("button", { name: "Open" }));
    expect(window.location.hash).toBe(`#/product/${encodeURIComponent(A)}?mode=press`);
  });

  it("Clone… creates a demo copy with its title and opens it", async () => {
    await openClone();
    expect(screen.getByLabelText("Clone folder")).toHaveProperty("value", "demos");
    expect(screen.getByLabelText("Clone file name")).toHaveProperty("value", "demo_local_paper");
    expect(screen.getByLabelText("Clone title")).toHaveProperty("value", "Local Paper (demo)");
    fill("Clone file name", "demo_paper");
    fireEvent.click(screen.getByRole("button", { name: "Create copy" }));
    await act(async () => {});
    expect(apiMock).toHaveBeenCalledWith("/api/file", { file: B });
    const body = postMock.mock.calls[0]![1];
    expect(body).toMatchObject({ label: "Clone converted/local_paper as demos/demo_paper", edits: [{
      file: "dali/customers/press/products/demos/demo_paper.json", baseHash: "", create: SOURCE,
      json: demoCopyEdits(parseJsonDoc(SOURCE).value!, "Local Paper (demo)", B) }] });
    expect(window.location.hash).toBe(`#/product/${encodeURIComponent("dali/customers/press/products/demos/demo_paper.json")}?mode=press`);
  });

  it("a bad name blocks Create", async () => {
    await openClone();
    fill("Clone file name", "a b");
    fireEvent.click(screen.getByRole("button", { name: "Create copy" }));
    await act(async () => {});
    expect(screen.getByText(/Use letters, digits/)).toBeTruthy();
    expect(postMock).not.toHaveBeenCalled();
  });

  it("an existing name is refused and the dialog stays", async () => {
    postMock.mockResolvedValue({ status: 422, body: { error: "refused", file: "x", reason: "The file exists" } });
    await openClone();
    fireEvent.click(screen.getByRole("button", { name: "Create copy" }));
    await act(async () => {});
    expect(screen.getByText(/The file exists/)).toBeTruthy();
    expect(screen.getByRole("dialog", { name: /Clone/ })).toBeTruthy();
    expect(window.location.hash).toBe("");
  });

  it("without a demos folder the copy goes to the top folder", async () => {
    const bare: TreeDto = { ...tree, roots: [{ root: "dali", resources: [], customers: [{ name: "press", layerFiles: [], products: [{ file: B, name: "converted/local_paper" }] }] }] };
    render(<PressBrowse tree={bare} customer="press" />);
    await act(async () => {});
    fireEvent.click(screen.getByRole("button", { name: "card converted/local_paper" }));
    fireEvent.click(screen.getByRole("button", { name: "Clone…" }));
    expect(screen.getByLabelText("Clone folder")).toHaveProperty("value", "");
  });

  it("a converted product's title loses its conversion note in the copy's title", async () => {
    const converted = { ...PRODUCTS, products: [{ ...PRODUCTS.products[1]!, title: "local_paper (converted from local_paper.pre by qdpress -J)" }] };
    apiMock.mockImplementation((path: string) => Promise.resolve(path === "/api/press/products" ? converted : undefined));
    await openClone();
    expect(screen.getByLabelText("Clone title")).toHaveProperty("value", "local_paper (demo)");
  });

  it("a late answer for an older time does not replace the newer one", async () => {
    const old = new Blob(["old"]), fresh = new Blob(["new"]);
    const urls = new Map([[old, "blob:old"], [fresh, "blob:new"]]);
    vi.stubGlobal("URL", Object.assign(URL, { createObjectURL: (b: Blob) => urls.get(b) ?? "blob:x", revokeObjectURL: () => {} }));
    let late!: (v: unknown) => void;
    blobMock.mockImplementation((_p: string, q: Record<string, string>) =>
      q.product !== A ? Promise.resolve({ ok: true, value: new Blob(["b"]) })
        : q.time ? Promise.resolve({ ok: true, value: fresh }) : new Promise((r) => { late = r; }));
    render(<PressBrowse tree={tree} customer="press" />);
    await act(async () => {});
    await showAll();
    fireEvent.change(screen.getByLabelText("Time"), { target: { value: "2026-11-20T15:37" } });
    await showAll();
    await act(async () => { late({ ok: true, value: old }); });
    const img = screen.getByRole("button", { name: "card a" }).querySelector("img")!;
    expect(img.getAttribute("src")).toBe("blob:new");
  });

  it("at most three thumbnails are requested at a time, and leaving the page cancels them", async () => {
    const many: PressProductsDto = { customer: "press", products: Array.from({ length: 6 }, (_, i) => ({ file: `dali/customers/press/products/p${i}.json`, hash: `h${i}`, name: `p${i}`, folder: "" })) };
    apiMock.mockImplementation((path: string) => Promise.resolve(path === "/api/press/products" ? many : undefined));
    const pending: ((v: unknown) => void)[] = [];
    blobMock.mockImplementation(() => new Promise((r) => pending.push(r)));
    const view = render(<PressBrowse tree={tree} customer="press" />);
    await act(async () => {});
    await showAll();
    expect(blobMock).toHaveBeenCalledTimes(3);
    await act(async () => { pending[0]!({ ok: true, value: new Blob(["x"]) }); });
    expect(blobMock).toHaveBeenCalledTimes(4);
    const signals = blobMock.mock.calls.map((c) => c[2] as AbortSignal);
    view.unmount();
    expect(signals.slice(1).every((x) => x.aborted)).toBe(true);
  });

  it("now: the previews are fetched again when the hour changes", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
    try {
      vi.setSystemTime(new Date("2026-11-27T10:59:30Z"));
      render(<PressBrowse tree={tree} customer="press" />);
      await act(async () => {});
      await showAll();
      blobMock.mockClear();
      await act(async () => { vi.advanceTimersByTime(31_000); });
      expect(blobMock).toHaveBeenCalledWith("/api/press/thumbnail", { product: A }, expect.any(AbortSignal));
    } finally { vi.useRealTimers(); }
  });

  it("a replaced preview releases its old image", async () => {
    let n = 0;
    const revoked: string[] = [];
    vi.stubGlobal("URL", Object.assign(URL, { createObjectURL: () => `blob:${++n}`, revokeObjectURL: (u: string) => revoked.push(u) }));
    render(<PressBrowse tree={tree} customer="press" />);
    await act(async () => {});
    await showAll();
    const first = screen.getByRole("button", { name: "card a" }).querySelector("img")!.getAttribute("src")!;
    fireEvent.click(screen.getByRole("button", { name: "Render again" }));
    await showAll();
    expect(revoked).toContain(first);
  });
});
