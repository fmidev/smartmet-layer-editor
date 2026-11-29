import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import type { PreviewCnfDto, PreviewOptionsDto, ProductDto, SmartmetStatusDto } from "@smartmet-layer-editor/server/dto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Fetched } from "../src/api";

const getJson = vi.fn<(path: string, params?: Record<string, string>) => Promise<Fetched<unknown>>>();
const getBlob = vi.fn<(path: string, params?: Record<string, string>) => Promise<Fetched<Blob>>>();
const postMock = vi.fn<(path: string, body: unknown) => Promise<{ status: number; body: unknown }>>();
const getTextMock = vi.fn<(path: string, params?: Record<string, string>) => Promise<Fetched<string>>>();
const apiMock = vi.fn();
vi.mock("../src/api", async (orig) => ({
  ...(await orig<typeof import("../src/api")>()),
  api: (...a: unknown[]) => apiMock(...a),
  getJson: (p: string, q?: Record<string, string>) => getJson(p, q),
  getBlob: (p: string, q?: Record<string, string>) => getBlob(p, q),
  getText: (p: string, q?: Record<string, string>) => getTextMock(p, q),
  post: (p: string, b: unknown) => postMock(p, b),
  fetchStyles: (p: string) => apiMock("/api/styles", { product: p }),
}));
const { PreviewPanel } = await import("../src/components/PreviewPanel");
const { ServerStatus } = await import("../src/components/ServerStatus");
const { ProductView } = await import("../src/components/ProductView");
const { PreviewHost } = await import("../src/components/PreviewPanel");
const { saveBatch } = await import("../src/edit/session");

const P = "wms/customers/fmi/products/a.json";
const T1 = "2008-08-05T12:00:00Z", T2 = "2008-08-05T15:00:00Z";
const listed: PreviewOptionsDto = { listed: true, times: [T1, T2], defaultTime: T2, sizeControls: true, stages: [1, 2, 3, 4] };
const ok = <T,>(value: T): Fetched<T> => ({ ok: true, value });
const blob = () => ok(new Blob(["x"], { type: "image/png" }));

// jsdom has no object URLs: define them so they can be spied on.
for (const k of ["createObjectURL", "revokeObjectURL"] as const) {
  if (!(k in URL)) Object.defineProperty(URL, k, { value: () => undefined, writable: true, configurable: true });
}
let urls = 0;
const created: string[] = [];
const revoked: string[] = [];
beforeEach(() => {
  urls = 0; created.length = 0; revoked.length = 0;
  getJson.mockReset(); getBlob.mockReset(); postMock.mockReset(); apiMock.mockReset();
  vi.spyOn(URL, "createObjectURL").mockImplementation(() => { const u = `blob:${++urls}`; created.push(u); return u; });
  vi.spyOn(URL, "revokeObjectURL").mockImplementation((u: string) => { revoked.push(u); });
});
afterEach(() => { cleanup(); vi.useRealTimers(); vi.restoreAllMocks(); });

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
  it("wms: a click on the map picks the layer under it from the marked SVG of the same view", async () => {
    getJson.mockImplementation(async (p) => (p === "/api/preview/options" ? ok(listed) : ok({})));
    getBlob.mockImplementation(async () => ({ ok: true, value: new Blob(["x"], { type: "image/png" }), headers: new Headers({ "x-bbox": "0,0,2000,1000" }) }));
    getTextMock.mockResolvedValue(ok('<svg xmlns="http://www.w3.org/2000/svg" width="200" height="100"><g data-qid="view"><g data-qid="t2m"><path id="hit" d="M0 0h10v10z"/></g></g><script>bad()</script></svg>'));
    const onPick = vi.fn();
    render(<PreviewPanel product={P} root="wms" refresh={{ seq: 0, slow: false }} onPick={onPick} />);
    await act(async () => {});
    const img = screen.getByRole("img", { name: "Map preview" });
    Object.defineProperty(img, "clientWidth", { value: 200 });
    Object.defineProperty(img, "clientHeight", { value: 100 });
    const hitAt = vi.fn(() => { const el = document.querySelector(".preview-pick #hit"); return el ? [el] : []; });
    Object.defineProperty(document, "elementsFromPoint", { value: hitAt, configurable: true });
    fireEvent.pointerDown(img, { clientX: 5, clientY: 5, button: 0, pointerId: 1 });
    await act(async () => { fireEvent.pointerUp(img, { clientX: 5, clientY: 5, pointerId: 1 }); });
    expect(getTextMock).toHaveBeenCalledWith("/api/preview/map", expect.objectContaining({ format: "svg", qid: "1", bbox: "0,0,2000,1000" }));
    expect(document.querySelector(".preview-pick script")).toBeNull();
    expect(onPick).toHaveBeenCalledWith(["t2m", "view"]);
    expect(getBlob).toHaveBeenCalledTimes(mapCalls().length + getBlob.mock.calls.filter(([p]) => p !== "/api/preview/map").length); // a click does not pan
    expect(mapCalls().every(([, q]) => q!.bbox === undefined)).toBe(true);
  });

  it("wms: dragging the map pans it, + and - zoom about the centre, Reset view returns to the product's area", async () => {
    getJson.mockImplementation(async (p) => (p === "/api/preview/options" ? ok(listed) : ok({})));
    getBlob.mockImplementation(async (_p, q) => ({ ok: true, value: new Blob(["x"], { type: "image/png" }), headers: new Headers({ "x-bbox": q?.bbox ?? "0,0,2000,1000" }) }));
    render(<PreviewPanel product={P} root="wms" refresh={{ seq: 0, slow: false }} />);
    await act(async () => {});
    expect(mapCalls().at(-1)![1]!.bbox).toBeUndefined();
    expect(screen.queryByRole("button", { name: "Reset view" })).toBeNull();
    const img = screen.getByRole("img", { name: "Map preview" });
    Object.defineProperty(img, "clientWidth", { value: 200 });
    Object.defineProperty(img, "clientHeight", { value: 100 });
    fireEvent.pointerDown(img, { clientX: 10, clientY: 10, button: 0, pointerId: 1 });
    fireEvent.pointerMove(img, { clientX: 60, clientY: 35, pointerId: 1 });
    fireEvent.pointerUp(img, { clientX: 110, clientY: 60, pointerId: 1 });
    await act(async () => {});
    expect(mapCalls().at(-1)![1]).toMatchObject({ bbox: "-1000,500,1000,1500" });
    fireEvent.click(screen.getByRole("button", { name: "Zoom in" }));
    await act(async () => {});
    expect(mapCalls().at(-1)![1]).toMatchObject({ bbox: "-500,750,500,1250" });
    fireEvent.click(screen.getByRole("button", { name: "Zoom out" }));
    await act(async () => {});
    expect(mapCalls().at(-1)![1]).toMatchObject({ bbox: "-1000,500,1000,1500" });
    fireEvent.click(screen.getByRole("button", { name: "Reset view" }));
    await act(async () => {});
    expect(mapCalls().at(-1)![1]!.bbox).toBeUndefined();
  });

  it("wms: Values makes a click ask GetFeatureInfo at that pixel of the drawn box; a pan drops the point", async () => {
    getJson.mockImplementation(async (p) => (p === "/api/preview/options" ? ok(listed) : p === "/api/preview/featureinfo" ? ok({ info: { time: "20080805T150000", location: "Nybro", features: { "Temperature.raw": 18.91521 } } }) : ok({})));
    getBlob.mockImplementation(async (_p, q) => ({ ok: true, value: new Blob(["x"], { type: "image/png" }), headers: new Headers({ "x-bbox": q?.bbox ?? "0,0,2000,1000" }) }));
    render(<PreviewPanel product={P} root="wms" refresh={{ seq: 0, slow: false }} onPick={vi.fn()} />);
    await act(async () => {});
    fireEvent.click(screen.getByRole("button", { name: "Values" }));
    getTextMock.mockClear();
    const img = screen.getByRole("img", { name: "Map preview" });
    for (const [k, v] of Object.entries({ naturalWidth: 800, naturalHeight: 400, clientWidth: 200, clientHeight: 100 })) Object.defineProperty(img, k, { value: v });
    img.getBoundingClientRect = () => ({ left: 0, top: 0, width: 200, height: 100, right: 200, bottom: 100, x: 0, y: 0, toJSON: () => ({}) });
    fireEvent.pointerDown(img, { clientX: 50, clientY: 25, button: 0, pointerId: 1 });
    await act(async () => { fireEvent.pointerUp(img, { clientX: 50, clientY: 25, pointerId: 1 }); });
    expect(getJson).toHaveBeenCalledWith("/api/preview/featureinfo", { product: P, bbox: "0,0,2000,1000", width: "800", height: "400", i: "200", j: "100", time: T2 });
    expect(screen.getByRole("table", { name: "GetFeatureInfo answer" }).textContent).toContain("Temperature.raw18.915");
    expect(getTextMock).not.toHaveBeenCalled(); // no layer picking in this mode
    fireEvent.click(screen.getByRole("button", { name: "Zoom in" }));
    await act(async () => {});
    expect(screen.queryByRole("region", { name: "Values at the point" })).toBeNull();
  });

  it("wms: time playback steps through the times once each map is shown, and stops at the last", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: false });
    const T0 = "2008-08-05T09:00:00Z";
    getJson.mockImplementation(async (p) => (p === "/api/preview/options" ? ok({ ...listed, times: [T0, T1, T2], defaultTime: T0 }) : ok({})));
    getBlob.mockImplementation(async () => blob());
    render(<PreviewPanel product={P} root="wms" refresh={{ seq: 0, slow: false }} />);
    await act(async () => {});
    expect((screen.getByLabelText("Time") as HTMLSelectElement).value).toBe(T0);
    expect((screen.getByRole("button", { name: "Previous time" }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(screen.getByRole("button", { name: "Play" }));
    for (let k = 0; k < 4; k++) await act(async () => { await vi.advanceTimersByTimeAsync(900); });
    expect(mapCalls().map(([, q]) => q!.time)).toEqual([T0, T1, T2]);
    expect(screen.getByRole("button", { name: "Play" }).getAttribute("aria-pressed")).toBe("false");
    fireEvent.click(screen.getByRole("button", { name: "Previous time" }));
    await act(async () => {});
    expect((screen.getByLabelText("Time") as HTMLSelectElement).value).toBe(T1);
  });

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

  it("a layer the server does not publish gets the engines hint", async () => {
    getJson.mockImplementation(async () => ok({ listed: false, note: "The server did not publish this layer", sizeControls: true, stages: [1, 2, 3, 4] }));
    getBlob.mockImplementation(async (p) => p === "/api/preview/map"
      ? { ok: false, status: 502, body: { error: "server", status: 400, text: '{"text":"The requested layer is not supported!"}' } }
      : { ok: false, status: 404, body: { error: "no-legend", status: 400, text: "" } });
    render(<PreviewPanel product={P} root="wms" refresh={{ seq: 0, slow: false }} />);
    await act(async () => {});
    expect(screen.getByText(/The requested layer is not supported!/)).toBeTruthy();
    expect(screen.getByText(/--smartmet-engines <dir>/)).toBeTruthy();
    expect(screen.getByText("The server did not publish this layer")).toBeTruthy();
  });

  it("a variant switch sends one map request, after the new options", async () => {
    const V1 = { ...listed, times: [T1], defaultTime: T1 };
    let release: (() => void) | undefined;
    getJson.mockImplementation(async (p, q) => {
      if (p !== "/api/preview/options") return ok({});
      if (q?.variant === "fmi:v2") await new Promise<void>((r) => (release = r));
      return ok(q?.variant === "fmi:v2" ? listed : V1);
    });
    getBlob.mockImplementation(async () => blob());
    const view = render(<PreviewPanel product={P} root="wms" variant="fmi:v1" refresh={{ seq: 0, slow: false }} />);
    await act(async () => {});
    expect(mapCalls()).toHaveLength(1);
    view.rerender(<PreviewPanel product={P} root="wms" variant="fmi:v2" refresh={{ seq: 0, slow: false }} />);
    await act(async () => {});
    // nothing with the old round while the new options are on their way
    expect(mapCalls()).toHaveLength(1);
    expect(getBlob.mock.calls.filter(([p]) => p === "/api/preview/legend")).toHaveLength(1);
    await act(async () => { release!(); });
    await act(async () => {});
    expect(mapCalls()).toHaveLength(2);
    expect(mapCalls()[1][1]).toMatchObject({ variant: "fmi:v2", time: T2 });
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
    const view = render(<PreviewHost.Provider value={{ host, visible: true }}><ProductView route={route} change={{ seq: 0 }} /></PreviewHost.Provider>);
    await act(async () => {});
    expect(host.querySelector("img")).toBeTruthy();
    expect(mapCalls()).toHaveLength(1);
    view.rerender(<PreviewHost.Provider value={{ host, visible: true }}><ProductView route={route} change={{ seq: 1, files: ["dali/other.json"] }} /></PreviewHost.Provider>);
    await act(async () => { await vi.advanceTimersByTimeAsync(1500); });
    expect(mapCalls()).toHaveLength(1);
    view.rerender(<PreviewHost.Provider value={{ host, visible: true }}><ProductView route={route} change={{ seq: 2, files: [INC] }} /></PreviewHost.Provider>);
    await act(async () => { await vi.advanceTimersByTimeAsync(1000); });
    expect(mapCalls()).toHaveLength(2);
    view.rerender(<PreviewHost.Provider value={{ host, visible: true }}><ProductView route={route} change={{ seq: 3, files: ["wms/customers/fmi/layers/other.css"] }} /></PreviewHost.Provider>);
    await act(async () => { await vi.advanceTimersByTimeAsync(1500); });
    expect(mapCalls()).toHaveLength(2);
    view.rerender(<PreviewHost.Provider value={{ host, visible: true }}><ProductView route={route} change={{ seq: 4, files: [CSS] }} /></PreviewHost.Provider>);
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

describe("PreviewPanel fix round 1", () => {
  const props = { product: P, root: "wms" as const };

  it("recovers when the server becomes ready", async () => {
    const starting: SmartmetStatusDto = { mode: "managed", state: "starting" };
    let up = false;
    getJson.mockImplementation(async (p) => p !== "/api/preview/options" ? ok({})
      : up ? ok(listed) : { ok: false, status: 503, body: { error: "no-server", status: starting } });
    getBlob.mockImplementation(async () => blob());
    const view = render(<PreviewPanel {...props} refresh={{ seq: 0, slow: false }} server={starting} />);
    await act(async () => {});
    expect(screen.getByText("SmartMet Server is starting…")).toBeTruthy();
    expect(screen.queryByText(/No SmartMet Server/)).toBeNull();
    expect(screen.getByRole("button", { name: "Reload" })).toBeTruthy();
    expect(mapCalls()).toHaveLength(0);
    up = true;
    view.rerender(<PreviewPanel {...props} refresh={{ seq: 0, slow: false }} server={{ mode: "managed", state: "ready", pid: 7 }} />);
    await act(async () => {});
    expect(getJson.mock.calls.filter(([p]) => p === "/api/preview/options")).toHaveLength(2);
    expect(mapCalls()).toHaveLength(1);
    expect(mapImg()).toMatch(/^blob:/);
  });

  it("Reload re-fetches options: a newly listed layer replaces the manual time field", async () => {
    let opts: PreviewOptionsDto = { listed: false, note: "unlisted", sizeControls: true, stages: [1, 2, 3, 4] };
    getJson.mockImplementation(async (p) => (p === "/api/preview/options" ? ok(opts) : ok({})));
    getBlob.mockImplementation(async () => blob());
    render(<PreviewPanel {...props} refresh={{ seq: 0, slow: false }} />);
    await act(async () => {});
    expect(screen.getByLabelText("Time").tagName).toBe("INPUT");
    opts = listed;
    fireEvent.click(screen.getByRole("button", { name: "Reload" }));
    await act(async () => {});
    expect(screen.getByLabelText("Time").tagName).toBe("SELECT");
    expect(mapCalls().at(-1)![1]).toMatchObject({ time: T2 });
    expect(mapCalls()).toHaveLength(2);
  });

  it("burst of parameter changes leaks no blob URLs", async () => {
    getJson.mockImplementation(async () => ok(listed));
    const pending: ((v: Fetched<Blob>) => void)[] = [];
    getBlob.mockImplementation((p) => p === "/api/preview/map" ? new Promise((resolve) => pending.push(resolve)) : Promise.resolve(blob()));
    const view = render(<PreviewPanel {...props} refresh={{ seq: 0, slow: false }} />);
    await act(async () => {});
    for (const v of [T1, T2, T1, T2]) fireEvent.change(screen.getByLabelText("Time"), { target: { value: v } });
    fireEvent.click(screen.getByRole("button", { name: "SVG" }));
    fireEvent.click(screen.getByRole("button", { name: "PNG" }));
    await act(async () => {});
    await act(async () => { pending.forEach((r) => r(blob())); });
    // only the answers still wanted made URLs; every URL is shown or revoked
    const live = new Set([mapImg(), screen.getByRole("img", { name: "Legend" }).getAttribute("src")]);
    expect(created.filter((u) => !live.has(u) && !revoked.includes(u))).toEqual([]);
    view.unmount();
    expect(created.filter((u) => !revoked.includes(u))).toEqual([]);
  });

  it("paused: no requests while hidden; the before image survives", async () => {
    vi.useFakeTimers();
    getJson.mockImplementation(async () => ok(listed));
    getBlob.mockImplementation(async () => blob());
    const view = render(<PreviewPanel {...props} refresh={{ seq: 0, slow: false }} paused />);
    await act(async () => {});
    expect(getJson).not.toHaveBeenCalled();
    view.rerender(<PreviewPanel {...props} refresh={{ seq: 0, slow: false }} />);
    await act(async () => {});
    const first = mapImg();
    view.rerender(<PreviewPanel {...props} refresh={{ seq: 1, slow: false }} paused />);
    await act(async () => { await vi.advanceTimersByTimeAsync(1500); });
    expect(mapCalls()).toHaveLength(1);
    view.rerender(<PreviewPanel {...props} refresh={{ seq: 1, slow: false }} />);
    await act(async () => {});
    expect(mapCalls()).toHaveLength(2);
    fireEvent.click(screen.getByRole("button", { name: "Before" }));
    expect(mapImg()).toBe(first);
  });

  it("before/after caption says when the settings differ", async () => {
    await panel();
    fireEvent.change(screen.getByLabelText("Time"), { target: { value: T1 } });
    await act(async () => {});
    const caption = document.querySelector(".preview-caption")!.textContent!;
    expect(caption).toContain(`After: time ${T1}, style (server default), PNG`);
    expect(caption).toContain(`different settings (before: time ${T2}, style (server default), PNG)`);
  });

  it("cnf diff leaves out the margins the server added", async () => {
    const cnf: PreviewCnfDto = { server: { a: 1, xmargin: 5, ymargin: 5, b: 2 }, core: { a: 1, b: 3 }, equal: false, stage: 4, stages: [1, 2, 3, 4],
      differences: [{ path: ["b"], server: 2, core: 3 }], notes: ["xmargin and ymargin added from the WMS default margin are left out of the comparison."] };
    getJson.mockImplementation(async (p) => (p === "/api/preview/options" ? ok(listed) : ok(cnf)));
    getBlob.mockImplementation(async () => blob());
    render(<PreviewPanel {...props} refresh={{ seq: 0, slow: false }} />);
    await act(async () => {});
    fireEvent.click(screen.getByRole("tab", { name: "As the server sees it" }));
    await act(async () => {});
    const table = document.querySelector("table.diff")!.textContent!;
    expect(table).toContain('"b": 2');
    expect(table).not.toContain("xmargin");
  });

  describe("product view", () => {
    const INC = "wms/customers/fmi/layers/inc.json";
    const dto: ProductDto = {
      product: { file: P, name: "a", root: "wms", customer: "fmi" }, raw: { text: '{"styles":[]}', sourceLines: [1] }, text: '{"styles":[]}', hash: "h", qids: [], ids: [], hasVariants: false,
      layers: [{ index: 0, outline: [{ kind: "layer", path: [], source: { file: INC, line: 1, via: "include" }, inFile: false, children: [] }], resolved: { text: "{}", spans: [] } }],
      issues: [],
    };
    const host = () => { const h = document.createElement("div"); document.body.appendChild(h); return h; };
    const route = { view: "product" as const, file: P };

    it("refresh from the save result and after a reconnect", async () => {
      vi.useFakeTimers();
      apiMock.mockImplementation(async (path: string) => (path === "/api/history" ? {} : dto));
      getJson.mockImplementation(async () => ok(listed));
      getBlob.mockImplementation(async () => blob());
      postMock.mockResolvedValue({ status: 200, body: { files: [{ file: INC, hash: "x" }], undoId: "u" } });
      const h = host();
      const view = render(<PreviewHost.Provider value={{ host: h, visible: true }}><ProductView route={route} change={{ seq: 0 }} /></PreviewHost.Provider>);
      await act(async () => {});
      expect(mapCalls()).toHaveLength(1);
      await act(async () => { await saveBatch({ edits: [] }); });
      // the "changed" event follows within the debounce: still one render
      view.rerender(<PreviewHost.Provider value={{ host: h, visible: true }}><ProductView route={route} change={{ seq: 1, files: [INC] }} /></PreviewHost.Provider>);
      await act(async () => { await vi.advanceTimersByTimeAsync(1000); });
      expect(mapCalls()).toHaveLength(2);
      // an index event (no files) does not refresh; a reconnect does
      view.rerender(<PreviewHost.Provider value={{ host: h, visible: true }}><ProductView route={route} change={{ seq: 2 }} /></PreviewHost.Provider>);
      await act(async () => { await vi.advanceTimersByTimeAsync(1500); });
      expect(mapCalls()).toHaveLength(2);
      view.rerender(<PreviewHost.Provider value={{ host: h, visible: true }}><ProductView route={route} change={{ seq: 3, reconnect: true }} /></PreviewHost.Provider>);
      await act(async () => { await vi.advanceTimersByTimeAsync(1000); });
      expect(mapCalls()).toHaveLength(3);
      h.remove();
    });

    it("a variant without a name has no preview (the server does not publish it)", async () => {
      const vdto: ProductDto = { ...dto, hasVariants: true, layers: [
        { index: 0, name: "fmi:v1", outline: [], resolved: { text: "{}", spans: [] } },
        { index: 1, outline: [], resolved: { text: "{}", spans: [] } },
      ] };
      apiMock.mockImplementation(async () => vdto);
      getJson.mockImplementation(async () => ok(listed));
      getBlob.mockImplementation(async () => blob());
      const h = host();
      render(<PreviewHost.Provider value={{ host: h, visible: true }}><ProductView route={{ ...route, layer: 1 }} change={{ seq: 0 }} /></PreviewHost.Provider>);
      await act(async () => {});
      expect(h.textContent).toMatch(/This variant has no name; the server does not publish it/);
      expect(mapCalls()).toHaveLength(0);
      expect(getJson.mock.calls.filter(([p]) => p === "/api/preview/options")).toHaveLength(0);
      h.remove();
    });

    it("the Styles view selects the previewed style", async () => {
      apiMock.mockImplementation(async (path: string) => path === "/api/styles"
        ? { styles: [{ name: "dark", overrides: [] }] } : dto);
      getJson.mockImplementation(async () => ok({ ...listed, styles: [{ name: "dark" }] }));
      getBlob.mockImplementation(async () => blob());
      const h = host();
      render(<PreviewHost.Provider value={{ host: h, visible: true }}><ProductView route={{ ...route, mode: "styles" }} change={{ seq: 0 }} /></PreviewHost.Provider>);
      await act(async () => {});
      fireEvent.click(screen.getByRole("button", { name: "Preview style dark" }));
      await act(async () => {});
      expect(mapCalls().at(-1)![1]).toMatchObject({ style: "dark" });
      expect((screen.getByLabelText("Style") as HTMLSelectElement).value).toBe("dark");
      h.remove();
    });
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
