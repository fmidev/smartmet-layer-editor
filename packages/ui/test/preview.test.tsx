import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import type { PreviewCnfDto, PreviewOptionsDto, ProductDto, SmartmetStatusDto } from "@smartmet-layer-editor/server/dto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Fetched } from "../src/api";

const getJson = vi.fn<(path: string, params?: Record<string, string>) => Promise<Fetched<unknown>>>();
const getBlob = vi.fn<(path: string, params?: Record<string, string>) => Promise<Fetched<Blob>>>();
const postMock = vi.fn<(path: string, body: unknown) => Promise<{ status: number; body: unknown }>>();
const apiMock = vi.fn();
vi.mock("../src/api", async (orig) => ({
  ...(await orig<typeof import("../src/api")>()),
  api: (...a: unknown[]) => apiMock(...a),
  getJson: (p: string, q?: Record<string, string>) => getJson(p, q),
  getBlob: (p: string, q?: Record<string, string>) => getBlob(p, q),
  post: (p: string, b: unknown) => postMock(p, b),
}));
const { PreviewPanel } = await import("../src/components/PreviewPanel");
const { ServerStatus } = await import("../src/components/ServerStatus");
const { ProductView } = await import("../src/components/ProductView");
const { PreviewHost } = await import("../src/components/PreviewPanel");

const P = "wms/customers/fmi/products/a.json";
const T1 = "2008-08-05T12:00:00Z", T2 = "2008-08-05T15:00:00Z";
const listed: PreviewOptionsDto = { listed: true, times: [T1, T2], defaultTime: T2, sizeControls: true, stages: [1, 2, 3, 4] };
const ok = <T,>(value: T): Fetched<T> => ({ ok: true, value });
const blob = () => ok(new Blob(["x"], { type: "image/png" }));

let urls = 0;
const revoked: string[] = [];
beforeEach(() => {
  urls = 0; revoked.length = 0;
  getJson.mockReset(); getBlob.mockReset(); postMock.mockReset(); apiMock.mockReset();
  vi.stubGlobal("URL", Object.assign(URL, {
    createObjectURL: () => `blob:${++urls}`,
    revokeObjectURL: (u: string) => { revoked.push(u); },
  }));
});
afterEach(() => { cleanup(); vi.useRealTimers(); });

const mapCalls = () => getBlob.mock.calls.filter(([p]) => p === "/api/preview/map");
const mapImg = () => screen.getByRole("img", { name: "Map preview" }).getAttribute("src");

async function panel(options: Fetched<unknown> = ok(listed), refresh = { seq: 0, slow: false }) {
  getJson.mockImplementation(async (p) => (p === "/api/preview/options" ? options : ok({})));
  getBlob.mockImplementation(async () => blob());
  const view = render(<PreviewPanel product={P} root="wms" refresh={refresh} />);
  await act(async () => {});
  return view;
}

describe("PreviewPanel", () => {
  it("preview shows image and legend", async () => {
    await panel();
    expect(mapImg()).toMatch(/^blob:/);
    expect(screen.getByRole("img", { name: "Legend" }).getAttribute("src")).toMatch(/^blob:/);
    const [, params] = mapCalls()[0];
    expect(params).toMatchObject({ product: P, time: T2, format: "png" });
    expect((screen.getByLabelText("Time") as HTMLSelectElement).value).toBe(T2);
    fireEvent.change(screen.getByLabelText("Time"), { target: { value: T1 } });
    await act(async () => {});
    expect(mapCalls().at(-1)![1]).toMatchObject({ time: T1 });
    fireEvent.click(screen.getByRole("button", { name: "SVG" }));
    await act(async () => {});
    expect(mapCalls().at(-1)![1]).toMatchObject({ format: "svg" });
  });

  it("preview shows server error", async () => {
    getJson.mockImplementation(async () => ok(listed));
    getBlob.mockImplementation(async (p) => p === "/api/preview/map"
      ? { ok: false, status: 502, body: { error: "server", status: 500, text: "Unknown producer: pal_skandinavia" } }
      : { ok: false, status: 404, body: { error: "no-legend", status: 400, text: "" } });
    render(<PreviewPanel product={P} root="wms" refresh={{ seq: 0, slow: false }} />);
    await act(async () => {});
    expect(screen.getByText("Unknown producer: pal_skandinavia")).toBeTruthy();
    expect(screen.getByText(/--smartmet-engines/)).toBeTruthy();
    expect(screen.queryByRole("img", { name: "Legend" })).toBeNull();
  });

  it("preview says when there is no server", async () => {
    const status: SmartmetStatusDto = { mode: "off", state: "off", reason: "no smartmetd found" };
    getJson.mockImplementation(async () => ({ ok: false, status: 503, body: { error: "no-server", status } }));
    render(<PreviewPanel product={P} root="wms" refresh={{ seq: 0, slow: false }} />);
    await act(async () => {});
    expect(screen.getByText(/no smartmetd found/)).toBeTruthy();
    expect(mapCalls()).toHaveLength(0);
  });

  it("refresh after save", async () => {
    vi.useFakeTimers();
    const view = await panel();
    expect(mapCalls()).toHaveLength(1);
    view.rerender(<PreviewPanel product={P} root="wms" refresh={{ seq: 1, slow: false }} />);
    await act(async () => { await vi.advanceTimersByTimeAsync(999); });
    expect(mapCalls()).toHaveLength(1);
    await act(async () => { await vi.advanceTimersByTimeAsync(1); });
    expect(mapCalls()).toHaveLength(2);
    expect(screen.queryByText(/old version/)).toBeNull();
    view.rerender(<PreviewPanel product={P} root="wms" refresh={{ seq: 2, slow: true }} />);
    await act(async () => {});
    expect(screen.getByText(/may still show the old version for ~10 s/)).toBeTruthy();
    await act(async () => { await vi.advanceTimersByTimeAsync(1000); });
    expect(mapCalls()).toHaveLength(3);
    await act(async () => { await vi.advanceTimersByTimeAsync(11_000); });
    expect(mapCalls()).toHaveLength(4);
    expect(screen.queryByText(/old version/)).toBeNull();
  });

  it("refresh after a save of a file the product uses", async () => {
    vi.useFakeTimers();
    const INC = "wms/customers/fmi/layers/inc.json";
    const dto: ProductDto = {
      product: { file: P, name: "a", root: "wms", customer: "fmi" }, raw: { text: "{}", sourceLines: [1] }, qids: [], ids: [], hasVariants: false,
      layers: [{ index: 0, outline: [{ kind: "layer", path: [], source: { file: INC, line: 1, via: "include" }, inFile: false, children: [] }], resolved: { text: "{}", spans: [] } }],
      issues: [],
    };
    const CSS = "wms/customers/fmi/layers/t.css";
    apiMock.mockImplementation(async (path: string, q: Record<string, string>) => path === "/api/file"
      ? { file: q.file, kind: "css", issues: [], usedBy: q.file === CSS ? [{ file: P, name: "a" }] : [] } : dto);
    getJson.mockImplementation(async () => ok(listed));
    getBlob.mockImplementation(async () => blob());
    const host = document.createElement("div");
    document.body.appendChild(host);
    const route = { view: "product" as const, file: P };
    const view = render(<PreviewHost.Provider value={host}><ProductView route={route} change={{ seq: 0 }} /></PreviewHost.Provider>);
    await act(async () => {});
    expect(host.querySelector("img")).toBeTruthy();
    expect(mapCalls()).toHaveLength(1);
    view.rerender(<PreviewHost.Provider value={host}><ProductView route={route} change={{ seq: 1, files: ["dali/other.json"] }} /></PreviewHost.Provider>);
    await act(async () => { await vi.advanceTimersByTimeAsync(1500); });
    expect(mapCalls()).toHaveLength(1);
    view.rerender(<PreviewHost.Provider value={host}><ProductView route={route} change={{ seq: 2, files: [INC] }} /></PreviewHost.Provider>);
    await act(async () => { await vi.advanceTimersByTimeAsync(1000); });
    expect(mapCalls()).toHaveLength(2);
    view.rerender(<PreviewHost.Provider value={host}><ProductView route={route} change={{ seq: 3, files: ["wms/customers/fmi/layers/other.css"] }} /></PreviewHost.Provider>);
    await act(async () => { await vi.advanceTimersByTimeAsync(1500); });
    expect(mapCalls()).toHaveLength(2);
    view.rerender(<PreviewHost.Provider value={host}><ProductView route={route} change={{ seq: 4, files: [CSS] }} /></PreviewHost.Provider>);
    await act(async () => {}); // the usedBy answer
    await act(async () => { await vi.advanceTimersByTimeAsync(1000); });
    expect(mapCalls()).toHaveLength(3);
    expect(host.textContent).toMatch(/old version/);
    host.remove();
  });

  it("before/after toggle", async () => {
    vi.useFakeTimers();
    const view = await panel();
    const first = mapImg();
    expect(screen.getByRole("button", { name: "Before" }).hasAttribute("disabled")).toBe(true);
    view.rerender(<PreviewPanel product={P} root="wms" refresh={{ seq: 1, slow: false }} />);
    await act(async () => { await vi.advanceTimersByTimeAsync(1000); });
    const second = mapImg();
    expect(second).not.toBe(first);
    fireEvent.click(screen.getByRole("button", { name: "Before" }));
    expect(mapImg()).toBe(first);
    fireEvent.click(screen.getByRole("button", { name: "After" }));
    expect(mapImg()).toBe(second);
    view.rerender(<PreviewPanel product={P} root="wms" refresh={{ seq: 2, slow: false }} />);
    await act(async () => { await vi.advanceTimersByTimeAsync(1000); });
    expect(revoked).toContain(second);
    expect(revoked).not.toContain(first);
    view.unmount();
    expect(revoked).toContain(first);
  });

  it("unlisted layer manual time", async () => {
    await panel(ok({ listed: false, note: "New layers appear in the server's capabilities about 30 s after saving; enter a time by hand meanwhile.", sizeControls: true, stages: [1, 2, 3, 4] }));
    expect(screen.getByText(/enter a time by hand/)).toBeTruthy();
    const input = screen.getByLabelText("Time") as HTMLInputElement;
    expect(input.tagName).toBe("INPUT");
    expect(mapCalls()[0][1]).not.toHaveProperty("time");
    fireEvent.change(input, { target: { value: T1 } });
    fireEvent.keyDown(input, { key: "Enter" });
    await act(async () => {});
    expect(mapCalls().at(-1)![1]).toMatchObject({ time: T1 });
  });

  it("cnf diff", async () => {
    const variantOnly: PreviewOptionsDto = { ...listed, stages: [4] };
    const cnf = (equal: boolean): PreviewCnfDto => ({ server: { a: 1, b: 2 }, core: equal ? { a: 1, b: 2 } : { a: 1, b: 3 }, equal, stage: 4, stages: [4],
      differences: equal ? [] : [{ path: ["b"], server: 2, core: 3 }], notes: ["xmargin left out"] });
    let equal = false;
    getJson.mockImplementation(async (p) => (p === "/api/preview/options" ? ok(variantOnly) : ok(cnf(equal))));
    getBlob.mockImplementation(async () => blob());
    render(<PreviewPanel product={P} root="wms" variant="v1" refresh={{ seq: 0, slow: false }} />);
    await act(async () => {});
    fireEvent.click(screen.getByRole("tab", { name: "As the server sees it" }));
    await act(async () => {});
    const cnfCall = getJson.mock.calls.find(([p]) => p === "/api/preview/cnf")!;
    expect(cnfCall[1]).toMatchObject({ product: P, variant: "v1", stage: "4" });
    expect(screen.getByRole("button", { name: "1" }).hasAttribute("disabled")).toBe(true);
    expect(screen.getByText(/compares only at stage 4/)).toBeTruthy();
    expect(screen.getByText("xmargin left out")).toBeTruthy();
    const changed = document.querySelector("table.diff .diff-change")!;
    expect(changed.textContent).toContain('"b": 2');
    expect(changed.textContent).toContain('"b": 3');
    equal = true;
    fireEvent.click(screen.getByRole("button", { name: "Reload" }));
    await act(async () => {});
    expect(screen.getByText(/identical/)).toBeTruthy();
  });
});

describe("ServerStatus", () => {
  it("status restart button", async () => {
    const st: SmartmetStatusDto = { mode: "managed", state: "exited", exitCode: 3, reason: "geonames: connection refused", note: "smartmetd listens on all interfaces" };
    getJson.mockResolvedValue(ok({ ...st, log: ["log line one", "log line two"], errors: ["ERROR something"] }));
    postMock.mockResolvedValue({ status: 202, body: { ...st, state: "starting" } });
    render(<ServerStatus status={st} />);
    fireEvent.click(screen.getByRole("button", { name: "SmartMet Server: stopped (exit 3)" }));
    await act(async () => {});
    expect(getJson).toHaveBeenCalledWith("/api/smartmet", undefined);
    expect(screen.getByText(/log line one/)).toBeTruthy();
    expect(screen.getByText("geonames: connection refused")).toBeTruthy();
    expect(screen.getByText("smartmetd listens on all interfaces")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Restart" }));
    await act(async () => {});
    expect(postMock).toHaveBeenCalledWith("/api/smartmet/restart", {});
    cleanup();
    const ext: SmartmetStatusDto = { mode: "external", state: "ready", url: "http://localhost:8080" };
    getJson.mockResolvedValue(ok(ext));
    render(<ServerStatus status={ext} />);
    fireEvent.click(screen.getByRole("button", { name: "SmartMet Server: external" }));
    await act(async () => {});
    expect(screen.queryByRole("button", { name: "Restart" })).toBeNull();
    cleanup();
    render(<ServerStatus status={{ mode: "off", state: "off" }} />);
    expect(screen.getByRole("button", { name: "SmartMet Server: off" })).toBeTruthy();
  });
});
