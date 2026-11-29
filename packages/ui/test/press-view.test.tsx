import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { JsonValue } from "@smartmet-layer-editor/core";

const postMock = vi.fn();
const getTextMock = vi.fn();
const apiMock = vi.fn();
const getBlobMock = vi.fn();
vi.mock("../src/api", async (orig) => ({ ...(await orig<typeof import("../src/api")>()),
  post: (...a: unknown[]) => postMock(...a), getText: (...a: unknown[]) => getTextMock(...a), api: (...a: unknown[]) => apiMock(...a),
  getBlob: (...a: unknown[]) => getBlobMock(...a) }));
const { PressView } = await import("../src/components/PressView");

const F = "dali/customers/press/products/p.json";
const product: JsonValue = { views: [{ qid: "page", layers: [
  { qid: "panel", tag: "g", attributes: { transform: "translate(10,20)" }, layers: [
    { qid: "t", layer_type: "textblock", x: 1, y: 2 },
    { qid: "box", tag: "rect" },
  ] },
  { qid: "logo", layer_type: "image", x: 5, y: 5 },
] }] };
const SVG = `<svg xmlns="http://www.w3.org/2000/svg" width="100" height="100"><g data-qid="page">
  <g data-qid="panel" transform="translate(10,20)"><text data-qid="t" x="1" y="2">Hei</text><rect data-qid="box" width="3" height="3"/></g>
  <use data-qid="logo" x="5" y="5"/><script>bad()</script></g></svg>`;

const notify = vi.fn();
const onSaved = vi.fn(() => Promise.resolve());
const show = () => render(<PressView file={F} hash="h0" root={product} refresh={0} notify={notify} onSaved={onSaved} />);
const page = () => screen.getByLabelText("Page");
const el = (q: string) => page().querySelector(`[data-qid="${q}"]`)!;
const lastEdit = () => postMock.mock.calls.at(-1)![1];

beforeEach(() => {
  localStorage.setItem("slayer.press.mode", "advanced"); // these tests use the advanced tools
  postMock.mockReset(); getTextMock.mockReset(); notify.mockReset(); onSaved.mockClear();
  getTextMock.mockResolvedValue({ ok: true, value: SVG });
  postMock.mockResolvedValue({ status: 200, body: { files: [{ file: F, hash: "h1" }], undoId: "u1" } });
});
afterEach(cleanup);

describe("press view", () => {
  it("asks for the qid-marked SVG and inlines it without scripts", async () => {
    show();
    await act(async () => {});
    expect(getTextMock).toHaveBeenCalledWith("/api/preview/map", { product: F, format: "svg", qid: "1" });
    expect(el("t").textContent).toBe("Hei");
    expect(page().querySelector("script")).toBeNull();
  });

  it("a click selects the top-level group, arrows move it as one edit", async () => {
    show();
    await act(async () => {});
    fireEvent.pointerDown(el("t"), { button: 0 });
    fireEvent.pointerUp(el("t"));
    expect(document.querySelector(".press-status")!.textContent).toContain("panel");
    fireEvent.keyDown(page(), { key: "ArrowRight", shiftKey: true });
    await act(async () => {});
    expect(postMock).toHaveBeenCalledTimes(1);
    expect(lastEdit()).toMatchObject({ label: "Move panel", edits: [{ file: F, baseHash: "h0",
      json: [{ op: "set", path: ["views", 0, "layers", 0, "attributes", "transform"], value: "translate(20,20)" }] }] });
    expect(onSaved).toHaveBeenCalled();
  });

  it("double-click enters the group; then a click selects its child", async () => {
    show();
    await act(async () => {});
    fireEvent.doubleClick(el("t"));
    expect(screen.getByRole("toolbar").textContent).toContain("Inside panel");
    fireEvent.pointerDown(el("t"), { button: 0 });
    fireEvent.pointerUp(el("t"));
    fireEvent.keyDown(page(), { key: "ArrowDown" });
    await act(async () => {});
    expect(lastEdit().edits[0].json).toEqual([{ op: "set", path: ["views", 0, "layers", 0, "layers", 0, "y"], value: 3 }]);
  });

  it("shift-click extends the selection and Ctrl-G groups it", async () => {
    show();
    await act(async () => {});
    fireEvent.pointerDown(el("t"), { button: 0 }); fireEvent.pointerUp(el("t"));
    fireEvent.pointerDown(el("logo"), { button: 0, shiftKey: true }); fireEvent.pointerUp(el("logo"));
    fireEvent.keyDown(page(), { key: "g", ctrlKey: true });
    await act(async () => {});
    const json = lastEdit().edits[0].json;
    expect(json.at(-1)).toMatchObject({ op: "insert", path: ["views", 0, "layers"], index: 0, value: { qid: "group", layer_type: "group" } });
    expect(json.at(-1).value.layers.map((l: { qid: string }) => l.qid)).toEqual(["panel", "logo"]);
  });

  it("edits in quick succession are saved one after another on the file as the one before left it", async () => {
    show();
    await act(async () => {});
    fireEvent.pointerDown(el("t"), { button: 0 });
    fireEvent.pointerUp(el("t"));
    fireEvent.keyDown(page(), { key: "ArrowRight" });
    fireEvent.keyDown(page(), { key: "ArrowRight" });
    await act(async () => {});
    expect(postMock).toHaveBeenCalledTimes(2);
    expect(postMock.mock.calls[0]![1].edits[0].baseHash).toBe("h0");
    expect(postMock.mock.calls[1]![1].edits[0].baseHash).toBe("h1");
  });

  it("locked layers are not selected; a refused move is reported", async () => {
    show();
    await act(async () => {});
    fireEvent.click(screen.getByRole("button", { name: "Lock panel" }));
    fireEvent.pointerDown(el("t"), { button: 0 }); fireEvent.pointerUp(el("t"));
    fireEvent.keyDown(page(), { key: "ArrowRight" });
    expect(postMock).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Unlock panel" }));
    fireEvent.click(screen.getByRole("button", { name: "Direct" }));
    fireEvent.pointerDown(el("box"), { button: 0 }); fireEvent.pointerUp(el("box"));
    fireEvent.keyDown(page(), { key: "ArrowRight" });
    expect(postMock).not.toHaveBeenCalled();
    expect(notify).toHaveBeenCalledWith(expect.objectContaining({ kind: "error", text: expect.stringContaining("group it") }));
  });

  it("hovering shows what a click would select: the group, directly the layer; not locked, selected or after leaving", async () => {
    show();
    await act(async () => {});
    const host = () => page().querySelector(".press-host")!;
    fireEvent.pointerMove(el("t"));
    expect(host().getAttribute("data-hover")).toBe("panel");
    fireEvent.click(screen.getByRole("button", { name: "Direct" }));
    fireEvent.pointerMove(el("box"));
    expect(host().getAttribute("data-hover")).toBe("box");
    fireEvent.pointerLeave(host());
    expect(host().getAttribute("data-hover")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Lock panel" }));
    fireEvent.pointerMove(el("t"));
    expect(host().getAttribute("data-hover")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Unlock panel" }));
    fireEvent.pointerDown(el("t"), { button: 0 }); fireEvent.pointerUp(el("t"));
    fireEvent.pointerMove(el("t"));
    expect(host().getAttribute("data-hover")).toBeNull();
    fireEvent.pointerMove(el("logo"));
    expect(host().getAttribute("data-hover")).toBe("logo");
  });

  it("hovering a row of the layer list shows its item on the page; hovering the page marks the row", async () => {
    show();
    await act(async () => {});
    const host = () => page().querySelector(".press-host")!;
    const row = (q: string) => screen.getByRole("button", { name: q }).closest("li")!.querySelector(".press-row")!;
    // the row names the item itself, whatever the tool
    fireEvent.mouseEnter(row("t"));
    expect(host().getAttribute("data-hover")).toBe("t");
    fireEvent.mouseLeave(row("t"));
    expect(host().getAttribute("data-hover")).toBeNull();
    fireEvent.pointerMove(el("t"));
    expect(row("panel").classList.contains("hov")).toBe(true);
    expect(row("t").classList.contains("hov")).toBe(false);
    fireEvent.pointerLeave(host());
    expect(row("panel").classList.contains("hov")).toBe(false);
  });

  it("the name of the selected layer is renamed with what names it, and stays selected", async () => {
    show();
    await act(async () => {});
    fireEvent.click(screen.getByRole("button", { name: "logo" }));
    const name = screen.getByLabelText("Name") as HTMLInputElement;
    expect(name.value).toBe("logo");
    fireEvent.change(name, { target: { value: "panel" } });
    fireEvent.keyDown(name, { key: "Enter" });
    expect(screen.getByRole("alert").textContent).toMatch(/already in use/);
    expect(postMock).not.toHaveBeenCalled();
    fireEvent.change(name, { target: { value: "fmi_logo" } });
    fireEvent.keyDown(name, { key: "Enter" });
    await act(async () => {});
    expect(lastEdit()).toMatchObject({ label: "Rename logo to fmi_logo", edits: [{ json: [{ op: "set", path: ["views", 0, "layers", 1, "qid"], value: "fmi_logo" }] }] });
  });

  it("the layer list: a filter keeps the matches and their groups; groups fold; a selection inside opens its group", async () => {
    show();
    await act(async () => {});
    const names = () => Array.from(document.querySelectorAll(".press-tree .press-name")).map((b) => b.textContent);
    expect(names()).toEqual(["page", "panel", "t", "box", "logo"]);
    fireEvent.change(screen.getByLabelText("Filter layers"), { target: { value: "BOX" } });
    expect(names()).toEqual(["page", "panel", "box"]);
    fireEvent.change(screen.getByLabelText("Filter layers"), { target: { value: "textblock" } });
    expect(names()).toEqual(["page", "panel", "t"]);
    fireEvent.change(screen.getByLabelText("Filter layers"), { target: { value: "" } });
    fireEvent.click(screen.getByRole("button", { name: "Fold panel" }));
    expect(names()).toEqual(["page", "panel", "logo"]);
    fireEvent.click(screen.getByRole("button", { name: "Direct" }));
    fireEvent.pointerDown(el("t"), { button: 0 }); fireEvent.pointerUp(el("t"));
    expect(names()).toEqual(["page", "panel", "t", "box", "logo"]);
    expect(screen.getByRole("button", { name: "Fold panel" })).toBeTruthy();
  });

  it("arranges the stacking order: buttons and Ctrl-[ ] (with Shift to the back or front)", async () => {
    show();
    await act(async () => {});
    fireEvent.pointerDown(el("logo"), { button: 0 }); fireEvent.pointerUp(el("logo"));
    fireEvent.keyDown(page(), { key: "[", ctrlKey: true, shiftKey: true });
    await act(async () => {});
    expect(lastEdit()).toMatchObject({ label: "Send logo to back", edits: [{ json: [
      { op: "remove", path: ["views", 0, "layers", 1] },
      { op: "insert", path: ["views", 0, "layers"], index: 0, value: { qid: "logo" } },
    ] }] });
    fireEvent.click(screen.getByRole("button", { name: "Bring to front" }));
    expect(notify).toHaveBeenCalledWith({ kind: "note", text: "Already there" });
    fireEvent.click(screen.getByRole("button", { name: "Send backward" }));
    await act(async () => {});
    expect(lastEdit()).toMatchObject({ label: "Send logo backward" });
  });

  it("Ctrl-C copies the selection; Ctrl-V pastes it after the selection, a little apart, under a free name", async () => {
    localStorage.clear();
    show();
    await act(async () => {});
    fireEvent.pointerDown(el("logo"), { button: 0 }); fireEvent.pointerUp(el("logo"));
    fireEvent.keyDown(page(), { key: "c", ctrlKey: true });
    expect(notify).toHaveBeenCalledWith({ kind: "note", text: "Copied logo" });
    expect(JSON.parse(localStorage.getItem("slayer.press.clipboard")!)).toMatchObject({ from: F, layers: [{ qid: "logo", layer_type: "image", x: 5, y: 5 }] });
    fireEvent.keyDown(page(), { key: "v", ctrlKey: true });
    await act(async () => {});
    expect(lastEdit()).toMatchObject({ label: "Paste logo_2", edits: [{ json: [
      { op: "insert", path: ["views", 0, "layers"], index: 2, value: { qid: "logo_2", layer_type: "image", x: 15, y: 15 } },
    ] }] });
    // from another product: in place
    localStorage.setItem("slayer.press.clipboard", JSON.stringify({ from: "dali/customers/press/products/other.json", layers: [{ qid: "title", layer_type: "textblock", x: 40, y: 8 }] }));
    fireEvent.keyDown(page(), { key: "v", ctrlKey: true });
    await act(async () => {});
    expect(lastEdit()).toMatchObject({ label: "Paste title", edits: [{ json: [{ op: "insert", value: { qid: "title", x: 40, y: 8 } }] }] });
  });

  it("Print proof opens the PDF the server makes, at the canvas time, in a new tab", async () => {
    localStorage.setItem(`slayer.press.time:${F}`, "2026-11-21T06:00Z");
    const tab = { location: { href: "" }, close: vi.fn() };
    const open = vi.spyOn(window, "open").mockReturnValue(tab as unknown as Window);
    URL.createObjectURL = vi.fn(() => "blob:proof");
    getBlobMock.mockResolvedValue({ ok: true, value: new Blob(["%PDF"], { type: "application/pdf" }) });
    show();
    await act(async () => {});
    fireEvent.click(screen.getByRole("button", { name: "Print proof" }));
    await act(async () => {});
    expect(open).toHaveBeenCalledWith("", "_blank");
    expect(getBlobMock).toHaveBeenCalledWith("/api/preview/map", { product: F, format: "pdf", time: "2026-11-21T06:00:00Z" });
    expect(tab.location.href).toBe("blob:proof");
    getBlobMock.mockResolvedValue({ ok: false, status: 502, body: { error: "upstream", text: "No data" } });
    fireEvent.click(screen.getByRole("button", { name: "Print proof" }));
    await act(async () => {});
    expect(tab.close).toHaveBeenCalled();
    expect(notify).toHaveBeenCalledWith({ kind: "error", text: "The print file could not be made: No data" });
    open.mockRestore();
    localStorage.clear();
  });

  it("shows the server's error text", async () => {
    getTextMock.mockResolvedValue({ ok: false, status: 502, body: { error: "upstream", text: "Unknown layer_type" } });
    show();
    await act(async () => {});
    expect(screen.getByRole("alert").textContent).toBe("Unknown layer_type");
  });

  it("a page failing for a producer names the layers that use it; a click selects one", async () => {
    const p: JsonValue = { views: [{ qid: "page", layers: [{ qid: "snow", layer_type: "image", producer: "kriging_suomi_snow", x: 1, y: 1 }] }] };
    getTextMock.mockResolvedValue({ ok: false, status: 502, body: { error: "upstream", text: "Repository get: No data available for producer 'kriging_suomi_snow'!" } });
    render(<PressView file={F} hash="h0" root={p} refresh={0} notify={notify} onSaved={onSaved} />);
    await act(async () => {});
    expect(screen.getByText(/kriging_suomi_snow is used by/)).toBeTruthy();
    // named under the error and in the data sources of the side panel
    fireEvent.click(screen.getAllByRole("button", { name: "snow" })[0]!);
    expect(screen.getByRole("region", { name: "Properties of snow (image)" })).toBeTruthy();
  });
});

describe("press view redraws", () => {
  it("changes keep coming: the page is still rendered ~12 s after the first one not shown, and ~12 s after the last", async () => {
    vi.useFakeTimers();
    try {
      const r = show();
      await act(async () => {});
      expect(getTextMock).toHaveBeenCalledTimes(1);
      // a change every 5 s: a debounce alone would never render
      for (const [i, h] of ["h1", "h2", "h3"].entries()) {
        r.rerender(<PressView file={F} hash={h} root={product} refresh={0} notify={notify} onSaved={onSaved} />);
        await act(async () => { vi.advanceTimersByTime(i < 2 ? 5000 : 3000); });
      }
      // 13 s after h1
      expect(getTextMock).toHaveBeenCalledTimes(2);
      await act(async () => { vi.advanceTimersByTime(8900); });
      expect(getTextMock).toHaveBeenCalledTimes(2);
      await act(async () => { vi.advanceTimersByTime(200); });
      // 12 s after h3
      expect(getTextMock).toHaveBeenCalledTimes(3);
    } finally { vi.useRealTimers(); }
  });
});

describe("press view slow renders", () => {
  it("a page rendered before a newer change is still shown; an older one never replaces a newer one", async () => {
    vi.useFakeTimers();
    try {
      const r = show();
      await act(async () => {});
      const pending: ((v: unknown) => void)[] = [];
      getTextMock.mockImplementation(() => new Promise((res) => pending.push(res)));
      const page2 = SVG.replace("Hei", "Moi"), page3 = SVG.replace("Hei", "Hej");
      r.rerender(<PressView file={F} hash="h1" root={product} refresh={0} notify={notify} onSaved={onSaved} />);
      await act(async () => { vi.advanceTimersByTime(12_000); });
      expect(pending).toHaveLength(1);
      // a change while that page is rendered; its render starts 12 s later
      r.rerender(<PressView file={F} hash="h2" root={product} refresh={0} notify={notify} onSaved={onSaved} />);
      await act(async () => { pending[0]!({ ok: true, value: page2 }); });
      expect(el("t").textContent).toBe("Moi");
      await act(async () => { vi.advanceTimersByTime(12_000); });
      await act(async () => { pending[1]!({ ok: true, value: page3 }); });
      expect(el("t").textContent).toBe("Hej");
    } finally { vi.useRealTimers(); getTextMock.mockResolvedValue({ ok: true, value: SVG }); }
  });

  it("an error is cleared by a newer page even while changes keep coming", async () => {
    vi.useFakeTimers();
    try {
      const r = show();
      await act(async () => {});
      const pending: ((v: unknown) => void)[] = [];
      getTextMock.mockImplementation(() => new Promise((res) => pending.push(res)));
      r.rerender(<PressView file={F} hash="h1" root={product} refresh={0} notify={notify} onSaved={onSaved} />);
      await act(async () => { vi.advanceTimersByTime(12_000); });
      await act(async () => { pending[0]!({ ok: false, status: 400, body: { text: "Weathermap 'm': a symbol item needs 'symbols'" } }); });
      expect(screen.getByText(/a symbol item needs/)).toBeTruthy();
      r.rerender(<PressView file={F} hash="h2" root={product} refresh={0} notify={notify} onSaved={onSaved} />);
      await act(async () => { vi.advanceTimersByTime(12_000); });
      // a newer change before this page arrives: it is not the latest, yet newer than the error
      r.rerender(<PressView file={F} hash="h3" root={product} refresh={0} notify={notify} onSaved={onSaved} />);
      await act(async () => { pending[1]!({ ok: true, value: SVG.replace("Hei", "Moi") }); });
      expect(el("t").textContent).toBe("Moi");
      expect(screen.queryByText(/a symbol item needs/)).toBeNull();
    } finally { vi.useRealTimers(); getTextMock.mockResolvedValue({ ok: true, value: SVG }); }
  });

  it("a page of another time is not shown once the time has changed", async () => {
    try { localStorage.clear(); } catch { /* none */ }
    show();
    await act(async () => {});
    const pending: ((v: unknown) => void)[] = [];
    getTextMock.mockImplementation(() => new Promise((res) => pending.push(res)));
    const input = screen.getByLabelText("Time (UTC)");
    for (const t of ["2026-11-21T06:00Z", "2026-11-22T06:00Z"]) {
      fireEvent.change(input, { target: { value: t } });
      fireEvent.keyDown(input, { key: "Enter" });
      await act(async () => {});
    }
    expect(pending).toHaveLength(2);
    await act(async () => { pending[0]!({ ok: true, value: SVG.replace("Hei", "Moi") }); });
    expect(el("t").textContent).toBe("Hei");
    await act(async () => { pending[1]!({ ok: true, value: SVG.replace("Hei", "Hej") }); });
    expect(el("t").textContent).toBe("Hej");
    getTextMock.mockResolvedValue({ ok: true, value: SVG });
  });
});

describe("press view time", () => {
  it("a time entered is sent with the render", async () => {
    try { localStorage.clear(); } catch { /* none */ }
    show();
    await act(async () => {});
    const input = screen.getByLabelText("Time (UTC)");
    fireEvent.change(input, { target: { value: "2026-11-21T06:00Z" } });
    fireEvent.keyDown(input, { key: "Enter" });
    await act(async () => {});
    expect(getTextMock).toHaveBeenLastCalledWith("/api/preview/map", { product: F, format: "svg", qid: "1", time: "2026-11-21T06:00:00Z" });
  });
});

describe("press view selection timing", () => {
  it("two clicks before a re-render both count", async () => {
    show();
    await act(async () => {});
    act(() => {
      fireEvent.pointerDown(el("t"), { button: 0 }); fireEvent.pointerUp(el("t"));
      fireEvent.pointerDown(el("logo"), { button: 0, shiftKey: true }); fireEvent.pointerUp(el("logo"));
    });
    expect(document.querySelector(".press-status")!.textContent).toContain("panel, logo");
  });
});

describe("press properties", () => {
  it("edits a setting of the selected layer", async () => {
    show();
    await act(async () => {});
    fireEvent.click(screen.getByRole("button", { name: "Direct" }));
    fireEvent.pointerDown(el("t"), { button: 0 }); fireEvent.pointerUp(el("t"));
    const panel = screen.getByRole("region", { name: "Properties of t (textblock)" });
    const width = panel.querySelector<HTMLInputElement>("#pf-views-0-layers-0-layers-0-width")!;
    fireEvent.change(width, { target: { value: "120" } });
    fireEvent.keyDown(width, { key: "Enter" });
    await act(async () => {});
    expect(lastEdit()).toMatchObject({ label: "Set width", edits: [{ json: [{ op: "set", path: ["views", 0, "layers", 0, "layers", 0, "width"], value: 120 }] }] });
  });
  it("advanced: the selected layer's effects; a new filter is created with the setting in one save", async () => {
    apiMock.mockImplementation(async (path: string) => path === "/api/effects" ? { dir: "dali/resources/filters", filters: [] } : undefined);
    show();
    await act(async () => {});
    fireEvent.click(screen.getByRole("button", { name: "Direct" }));
    fireEvent.pointerDown(el("t"), { button: 0 }); fireEvent.pointerUp(el("t"));
    await act(async () => {});
    expect(screen.getByText("Effects").closest("details")!.open).toBe(false);
    fireEvent.change(screen.getByLabelText("filter"), { target: { value: "highlighter" } });
    await act(async () => {});
    const req = lastEdit();
    expect(req.label).toBe("Set filter");
    expect(req.edits[0]).toEqual({ file: "dali/resources/filters/highlighter.svg", baseHash: "", create: expect.stringContaining('<filter id="highlighter"') });
    expect(req.edits[1]).toMatchObject({ file: F, json: [{ op: "set", path: ["views", 0, "layers", 0, "layers", 0, "attributes"], value: { filter: "url(#highlighter)" } }] });
  });
  it("without a selection edits the press block, creating it", async () => {
    show();
    await act(async () => {});
    const panel = screen.getByRole("region", { name: "Properties of Press settings" });
    fireEvent.change(panel.querySelector("#pf-press-colour_mode")!, { target: { value: "cmyk" } });
    await act(async () => {});
    expect(lastEdit().edits[0].json).toEqual([{ op: "set", path: ["press"], value: { colour_mode: "cmyk" } }]);
  });
  it("refuses a bad number", async () => {
    show();
    await act(async () => {});
    fireEvent.click(screen.getByRole("button", { name: "Direct" }));
    fireEvent.pointerDown(el("logo"), { button: 0 }); fireEvent.pointerUp(el("logo"));
    const x = document.querySelector<HTMLInputElement>("#pf-views-0-layers-1-x")!;
    expect(x.value).toBe("5");
    fireEvent.change(x, { target: { value: "abc" } });
    fireEvent.blur(x);
    expect(x.getAttribute("aria-invalid")).toBe("true");
    expect(postMock).not.toHaveBeenCalled();
  });
});

describe("press view run time", () => {
  it("run time and day shift are sent with the render", async () => {
    try { localStorage.clear(); } catch { /* none */ }
    show();
    await act(async () => {});
    const rt = screen.getByLabelText("Run time (UTC)");
    fireEvent.change(rt, { target: { value: "2026-11-22T13:00Z" } });
    fireEvent.keyDown(rt, { key: "Enter" });
    const ds = screen.getByLabelText("Day shift");
    fireEvent.change(ds, { target: { value: "x" } });
    fireEvent.keyDown(ds, { key: "Enter" });
    expect(notify).toHaveBeenCalledWith({ kind: "error", text: "Day shift must be a whole number of days" });
    fireEvent.change(ds, { target: { value: "-1" } });
    fireEvent.keyDown(ds, { key: "Enter" });
    await act(async () => {});
    expect(getTextMock).toHaveBeenLastCalledWith("/api/preview/map", { product: F, format: "svg", qid: "1", runtime: "2026-11-22T13:00:00Z", dayshift: "-1" });
  });
});

describe("weather map towns", () => {
  const wproduct: JsonValue = { views: [{ qid: "page", layers: [{ qid: "m", layer_type: "weathermap", x: 0, y: 0, towns: [
    { name: "Iisalmi", longitude: 27.2, latitude: 63.6 }, { name: "Keitele", longitude: 26.4, latitude: 63.2 },
  ] }] }] };
  const WSVG = `<svg xmlns="http://www.w3.org/2000/svg" width="100" height="100"><g data-qid="page"><g data-qid="m">
    <g data-qid="m.towns1"><g data-qid="m.towns1/0"><use data-qid="m.towns1/0/s" x="1"/></g><g data-qid="m.towns1/1"><text>-3</text></g></g>
    <g data-qid="m.towns2"><g data-qid="m.towns2/1"><text>-5</text></g></g></g></g></svg>`;
  it("with Direct a click on a town selects that town; arrows move it by its dx, dy; it has its own properties", async () => {
    getTextMock.mockResolvedValue({ ok: true, value: WSVG });
    render(<PressView file={F} hash="h0" root={wproduct} refresh={0} notify={notify} onSaved={onSaved} />);
    await act(async () => {});
    fireEvent.click(screen.getByRole("button", { name: "Direct" }));
    const t = page().querySelector('[data-qid="m.towns2/1"] text')!;
    fireEvent.pointerDown(t, { button: 0 }); fireEvent.pointerUp(t);
    expect(screen.getByRole("region", { name: "Properties of Keitele (town 1 of m)" })).toBeTruthy();
    fireEvent.keyDown(page(), { key: "ArrowLeft" });
    await act(async () => {});
    expect(lastEdit()).toMatchObject({ edits: [{ json: [{ op: "set", path: ["views", 0, "layers", 0, "towns", 1, "dx"], value: -1 }] }] });
  });
});

describe("regional map", () => {
  it("the weather map form opens the region picker", async () => {
    const wm: JsonValue = { views: [{ qid: "page", layers: [{ qid: "m", layer_type: "weathermap", x: 0, y: 0, width: 200, height: 240, towns: [] }] }] };
    getTextMock.mockResolvedValue({ ok: true, value: `<svg xmlns="http://www.w3.org/2000/svg" width="100" height="100"><g data-qid="page"><g data-qid="m"><rect width="5" height="5"/></g></g></svg>` });
    apiMock.mockImplementation((path: string) => Promise.resolve(path === "/api/press/region-sources" ? { configured: false, sources: [] } : undefined));
    render(<PressView file={F} hash="h0" root={wm} refresh={0} notify={notify} onSaved={onSaved} />);
    await act(async () => {});
    fireEvent.pointerDown(el("m"), { button: 0 }); fireEvent.pointerUp(el("m"));
    fireEvent.click(screen.getByRole("button", { name: "Region…" }));
    await act(async () => {});
    expect(screen.getByRole("dialog", { name: "Region" })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(screen.queryByRole("dialog", { name: "Region" })).toBeNull();
  });
});

describe("regional map of a map with times side by side", () => {
  it("Make a repeat turns the map into a repeat, one copy per time", async () => {
    const wm: JsonValue = { views: [{ qid: "page", layers: [{ qid: "m", layer_type: "weathermap", towns: [],
      times: [{ at: { day: 1, hour: 12 } }, { at: { day: 1, hour: 20 }, dx: 113 }] }] }] };
    getTextMock.mockResolvedValue({ ok: true, value: `<svg xmlns="http://www.w3.org/2000/svg" width="100" height="100"><g data-qid="page"><g data-qid="m"><rect width="5" height="5"/></g></g></svg>` });
    apiMock.mockImplementation((path: string) => Promise.resolve(path === "/api/press/region-sources" ? { configured: false, sources: [] } : undefined));
    render(<PressView file={F} hash="h0" root={wm} refresh={0} notify={notify} onSaved={onSaved} />);
    await act(async () => {});
    fireEvent.pointerDown(el("m"), { button: 0 }); fireEvent.pointerUp(el("m"));
    fireEvent.click(screen.getByRole("button", { name: "Region…" }));
    await act(async () => {});
    fireEvent.click(screen.getByRole("button", { name: "Make a repeat" }));
    await act(async () => {});
    expect(lastEdit()).toMatchObject({ label: "Repeat m per time", edits: [{ json: [
      { op: "remove", path: ["views", 0, "layers", 0] },
      { op: "insert", path: ["views", 0, "layers"], index: 0, value: { qid: "m_times", layer_type: "repeat", grid: { dx: 113 } } },
    ] }] });
  });
});

describe("press view stations", () => {
  it("direct selection picks a pointgrid station; arrows move its place", async () => {
    const pg: JsonValue = { views: [{ qid: "map", layers: [{ qid: "pg", layer_type: "pointgrid", locations: [
      { name: "Oulu", longitude: 25.5, latitude: 65 }, { name: "Turku", longitude: 22.3, latitude: 60.4, place: { x: 10, y: 20 } }] }] }] };
    getTextMock.mockResolvedValue({ ok: true, value: `<svg xmlns="http://www.w3.org/2000/svg" width="100" height="100"><g data-qid="map"><g data-qid="pg">
      <g data-qid="pg/0" data-x="50" data-y="10"><text>-3</text></g><g data-qid="pg/1" data-x="10" data-y="20"><text>1</text></g></g></g></svg>` });
    render(<PressView file={F} hash="h0" root={pg} refresh={0} notify={notify} onSaved={onSaved} />);
    await act(async () => {});
    fireEvent.click(screen.getByRole("button", { name: "Direct" }));
    const t = page().querySelector('[data-qid="pg/0"] text')!;
    fireEvent.pointerDown(t, { button: 0 }); fireEvent.pointerUp(t);
    expect(screen.getByRole("region", { name: "Properties of Oulu (station 0 of pg)" })).toBeTruthy();
    fireEvent.keyDown(page(), { key: "ArrowLeft" });
    await act(async () => {});
    expect(lastEdit().edits[0].json).toEqual([{ op: "set", path: ["views", 0, "layers", 0, "locations", 0, "place"], value: { dx: -1, dy: 0 } }]);
  });
});

describe("press properties of a struct-or-string setting", () => {
  it("the string format of a time cell is a text field, applied as a string", async () => {
    const { SettingField } = await import("../src/components/PressProperties");
    const { structSettings } = await import("@smartmet-layer-editor/core");
    const doc = structSettings("Press table cells").find((d) => d.name === "format")!;
    const set = vi.fn();
    render(<dl><SettingField doc={doc} value="%H.%M" path={["views", 0, "layers", 0, "cells", 0, "format"]} disabled={false} set={set} onEdit={vi.fn()} /></dl>);
    const input = screen.getByLabelText("format") as HTMLInputElement;
    expect(input.tagName).toBe("INPUT");
    expect(input.value).toBe("%H.%M");
    fireEvent.change(input, { target: { value: "%H:%M" } });
    fireEvent.blur(input);
    expect(set).toHaveBeenCalledWith("%H:%M");
  });
});

describe("shaped textblock", () => {
  it("its properties leave out x, y and width unless the file has them", async () => {
    const shaped: JsonValue = { views: [{ qid: "page", layers: [
      { qid: "s", layer_type: "textblock", text: "x", shape: [[0, 0], [50, 0], [25, 40]] },
      { qid: "s2", layer_type: "textblock", text: "x", x: 3, shape: [[0, 0], [50, 0], [25, 40]] },
    ] }] };
    getTextMock.mockResolvedValue({ ok: true, value: `<svg xmlns="http://www.w3.org/2000/svg" width="100" height="100"><g data-qid="page"><text data-qid="s">x</text><text data-qid="s2">x</text></g></svg>` });
    render(<PressView file={F} hash="h0" root={shaped} refresh={0} notify={notify} onSaved={onSaved} />);
    await act(async () => {});
    fireEvent.pointerDown(el("s"), { button: 0 }); fireEvent.pointerUp(el("s"));
    const panel = screen.getByRole("region", { name: "Properties of s (textblock)" });
    expect(panel.querySelector("#pf-views-0-layers-0-x")).toBeNull();
    expect(panel.querySelector("#pf-views-0-layers-0-width")).toBeNull();
    expect(panel.querySelector("#pf-views-0-layers-0-shape")).not.toBeNull();
    fireEvent.pointerDown(el("s2"), { button: 0 }); fireEvent.pointerUp(el("s2"));
    const label = screen.getByRole("region", { name: "Properties of s2 (textblock)" }).querySelector('label[for="pf-views-0-layers-1-x"]')!;
    expect(label.getAttribute("title")).toMatch(/Ignored: the shape sets/);
  });
});

describe("align and distribute", () => {
  // jsdom has no SVG geometry: a box from each element's x, y, width, height, and translations only
  class M {
    constructor(public a = 1, public b = 0, public c = 0, public d = 1, public e = 0, public f = 0) {}
    inverse() { return new M(1, 0, 0, 1, -this.e, -this.f); }
    multiply(o: M) { return new M(1, 0, 0, 1, this.e + o.e, this.f + o.f); }
  }
  class P { constructor(public x = 0, public y = 0) {} matrixTransform(m: M) { return new P(this.x + m.e, this.y + m.f); } }
  const proto = SVGElement.prototype as unknown as Record<string, unknown>;
  const saved = { bbox: proto.getBBox, ctm: proto.getScreenCTM, M: (globalThis as Record<string, unknown>).DOMMatrix, P: (globalThis as Record<string, unknown>).DOMPoint };
  beforeEach(() => {
    (globalThis as Record<string, unknown>).DOMMatrix = M;
    (globalThis as Record<string, unknown>).DOMPoint = P;
    proto.getBBox = function (this: Element) { const n = (k: string) => Number(this.getAttribute(k) ?? 0); return { x: n("x"), y: n("y"), width: n("width"), height: n("height") }; };
    proto.getScreenCTM = function () { return new M(); };
  });
  afterEach(() => {
    proto.getBBox = saved.bbox; proto.getScreenCTM = saved.ctm;
    (globalThis as Record<string, unknown>).DOMMatrix = saved.M; (globalThis as Record<string, unknown>).DOMPoint = saved.P;
  });
  const aproduct: JsonValue = { views: [{ qid: "page", layers: [
    { qid: "a", layer_type: "image", x: 10, y: 10 },
    { qid: "b", layer_type: "image", x: 50, y: 30 },
    { qid: "c", layer_type: "image", x: 100, y: 5 },
  ] }] };
  const ASVG = `<svg xmlns="http://www.w3.org/2000/svg" width="200" height="100" viewBox="0 0 200 100"><g data-qid="page">
    <rect data-qid="a" x="10" y="10" width="20" height="10"/><rect data-qid="b" x="50" y="30" width="40" height="20"/><rect data-qid="c" x="100" y="5" width="10" height="40"/></g></svg>`;
  const showA = async () => {
    getTextMock.mockResolvedValue({ ok: true, value: ASVG });
    render(<PressView file={F} hash="h0" root={aproduct} refresh={0} notify={notify} onSaved={onSaved} />);
    await act(async () => {});
  };
  const pick = (...qs: string[]) => qs.forEach((q, i) => { fireEvent.pointerDown(el(q), { button: 0, shiftKey: i > 0 }); fireEvent.pointerUp(el(q)); });

  it("the buttons wait for a selection; distributing for three items", async () => {
    await showA();
    expect((screen.getByRole("button", { name: "Align left" }) as HTMLButtonElement).disabled).toBe(true);
    pick("a", "b");
    expect((screen.getByRole("button", { name: "Align left" }) as HTMLButtonElement).disabled).toBe(false);
    expect((screen.getByRole("button", { name: "Distribute horizontally" }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.pointerDown(el("c"), { button: 0, shiftKey: true }); fireEvent.pointerUp(el("c"));
    expect((screen.getByRole("button", { name: "Distribute horizontally" }) as HTMLButtonElement).disabled).toBe(false);
  });

  it("aligns the selection to its outer box as one edit", async () => {
    await showA();
    pick("a", "b", "c");
    fireEvent.click(screen.getByRole("button", { name: "Align left" }));
    await act(async () => {});
    expect(lastEdit()).toMatchObject({ label: "Align left", edits: [{ json: [
      { op: "set", path: ["views", 0, "layers", 1, "x"], value: 10 },
      { op: "set", path: ["views", 0, "layers", 2, "x"], value: 10 },
    ] }] });
  });

  it("a drag snaps to the edges of the other items and of the page, with a guide; Alt drags freely", async () => {
    await showA();
    // a (10..30) dragged right by 38: its left edge 48 is 2 from b's left edge 50
    fireEvent.pointerDown(el("a"), { button: 0, clientX: 0, clientY: 0 });
    fireEvent.pointerMove(el("a"), { clientX: 38, clientY: 0 });
    expect(document.querySelectorAll(".press-overlay line.press-guide")).toHaveLength(1);
    fireEvent.pointerUp(el("a"));
    await act(async () => {});
    expect(lastEdit()).toMatchObject({ label: "Move a", edits: [{ json: [{ op: "set", path: ["views", 0, "layers", 0, "x"], value: 50 }] }] });
    expect(document.querySelectorAll(".press-overlay line.press-guide")).toHaveLength(0);
    fireEvent.pointerDown(el("a"), { button: 0, clientX: 0, clientY: 0 });
    fireEvent.pointerMove(el("a"), { clientX: 38, clientY: 0, altKey: true });
    fireEvent.pointerUp(el("a"));
    await act(async () => {});
    expect(lastEdit()).toMatchObject({ edits: [{ json: [{ op: "set", path: ["views", 0, "layers", 0, "x"], value: 48 }] }] });
  });

  it("a layer inside a group snaps to the items around its group too", async () => {
    const gproduct: JsonValue = { views: [{ qid: "page", layers: [
      { qid: "g", layer_type: "group", layers: [{ qid: "a", layer_type: "image", x: 10, y: 10 }] },
      { qid: "b", layer_type: "image", x: 50, y: 30 },
    ] }] };
    getTextMock.mockResolvedValue({ ok: true, value: `<svg xmlns="http://www.w3.org/2000/svg" width="200" height="100" viewBox="0 0 200 100"><g data-qid="page">
      <g data-qid="g"><rect data-qid="a" x="10" y="10" width="20" height="10"/></g><rect data-qid="b" x="50" y="30" width="40" height="20"/></g></svg>` });
    render(<PressView file={F} hash="h0" root={gproduct} refresh={0} notify={notify} onSaved={onSaved} />);
    await act(async () => {});
    fireEvent.click(screen.getByRole("button", { name: "Direct" }));
    fireEvent.pointerDown(el("a"), { button: 0, clientX: 0, clientY: 0 });
    fireEvent.pointerMove(el("a"), { clientX: 38, clientY: 0 });
    fireEvent.pointerUp(el("a"));
    await act(async () => {});
    expect(lastEdit()).toMatchObject({ label: "Move a", edits: [{ json: [{ op: "set", path: ["views", 0, "layers", 0, "layers", 0, "x"], value: 50 }] }] });
  });

  it("a drag on empty page selects the items its rectangle touches; Shift adds", async () => {
    await showA();
    const svg = page().querySelector("svg")!;
    fireEvent.pointerDown(svg, { button: 0, clientX: 0, clientY: 0 });
    fireEvent.pointerMove(svg, { clientX: 60, clientY: 40 });
    expect(document.querySelectorAll(".press-overlay rect.press-marquee")).toHaveLength(1);
    fireEvent.pointerUp(svg, { clientX: 60, clientY: 40 });
    expect(document.querySelectorAll(".press-overlay rect.press-marquee")).toHaveLength(0);
    expect(screen.getByText("2 items selected")).toBeTruthy();
    fireEvent.pointerDown(svg, { button: 0, clientX: 95, clientY: 0, shiftKey: true });
    fireEvent.pointerMove(svg, { clientX: 120, clientY: 20, shiftKey: true });
    fireEvent.pointerUp(svg, { clientX: 120, clientY: 20, shiftKey: true });
    expect(screen.getByText("3 items selected")).toBeTruthy();
    // a click on empty page still clears
    fireEvent.pointerDown(svg, { button: 0, clientX: 150, clientY: 90 });
    fireEvent.pointerUp(svg, { clientX: 150, clientY: 90 });
    expect(screen.queryByText(/items selected/)).toBeNull();
  });

  it("the status line gives the selection's place and size, also in millimetres", async () => {
    await showA();
    pick("b");
    expect(screen.getByLabelText("Selection size").textContent).toBe("x 50 y 30 · 40 × 20 pt (14.1 × 7.1 mm)");
    pick("a", "b");
    expect(screen.getByLabelText("Selection size").textContent).toBe("x 10 y 10 · 80 × 40 pt (28.2 × 14.1 mm)");
  });

  it("Move content: a drag pans the selected map's area; the zoom buttons scale it", async () => {
    const area = { projection: { crs: "EPSG:3067", x1: 400000, y1: 6800000, x2: 600000, y2: 7100000 } };
    const mp: JsonValue = { views: [{ qid: "page", layers: [{ qid: "m", layer_type: "weathermap", x: 0, y: 0, width: 200, height: 300, area }] }] };
    getTextMock.mockResolvedValue({ ok: true, value: `<svg xmlns="http://www.w3.org/2000/svg" width="200" height="300" viewBox="0 0 200 300"><g data-qid="page">
      <g data-qid="m"><rect data-qid="m.background" x="0" y="0" width="200" height="300"/></g></g></svg>` });
    render(<PressView file={F} hash="h0" root={mp} refresh={0} notify={notify} onSaved={onSaved} />);
    await act(async () => {});
    fireEvent.pointerDown(el("m.background"), { button: 0, clientX: 0, clientY: 0 }); fireEvent.pointerUp(el("m.background"));
    fireEvent.click(screen.getByRole("button", { name: "Move content" }));
    expect(screen.getByRole("button", { name: "Move content" }).getAttribute("aria-pressed")).toBe("true");
    fireEvent.pointerDown(el("m.background"), { button: 0, clientX: 0, clientY: 0 });
    fireEvent.pointerMove(el("m.background"), { clientX: 10, clientY: 20 });
    fireEvent.pointerUp(el("m.background"), { clientX: 10, clientY: 20 });
    await act(async () => {});
    expect(lastEdit()).toMatchObject({ label: "Move the content of m", edits: [{ json: [{ op: "set", path: ["views", 0, "layers", 0, "area"],
      value: { projection: { crs: "EPSG:3067", x1: 390000, x2: 590000, y1: 6820000, y2: 7120000 } } }] }] });
    fireEvent.click(screen.getByRole("button", { name: "Zoom content in" }));
    await act(async () => {});
    expect(lastEdit()).toMatchObject({ label: "Zoom the content of m in", edits: [{ json: [{ op: "set", path: ["views", 0, "layers", 0, "area"],
      value: { projection: { x1: 420000, x2: 580000, y1: 6830000, y2: 7070000 } } }] }] });
  });

  it("Move content: a drag inside the map pans it even where another layer lies on top", async () => {
    const area = { projection: { crs: "EPSG:3067", x1: 400000, y1: 6800000, x2: 600000, y2: 7100000 } };
    const mp: JsonValue = { views: [{ qid: "page", layers: [{ qid: "m", layer_type: "weathermap", x: 0, y: 0, width: 200, height: 300, area },
      { qid: "logo", layer_type: "image", x: 40, y: 40 }] }] };
    getTextMock.mockResolvedValue({ ok: true, value: `<svg xmlns="http://www.w3.org/2000/svg" width="200" height="300" viewBox="0 0 200 300"><g data-qid="page">
      <g data-qid="m"><rect data-qid="m.background" x="0" y="0" width="200" height="300"/></g><rect data-qid="logo" x="40" y="40" width="20" height="20"/></g></svg>` });
    render(<PressView file={F} hash="h0" root={mp} refresh={0} notify={notify} onSaved={onSaved} />);
    await act(async () => {});
    el("m").getBoundingClientRect = () => ({ left: 0, top: 0, right: 200, bottom: 300, width: 200, height: 300, x: 0, y: 0, toJSON: () => ({}) }) as DOMRect;
    fireEvent.pointerDown(el("m.background"), { button: 0, clientX: 0, clientY: 0 }); fireEvent.pointerUp(el("m.background"));
    fireEvent.click(screen.getByRole("button", { name: "Move content" }));
    fireEvent.pointerDown(el("logo"), { button: 0, clientX: 50, clientY: 50 });
    fireEvent.pointerMove(el("logo"), { clientX: 60, clientY: 70 });
    fireEvent.pointerUp(el("logo"), { clientX: 60, clientY: 70 });
    await act(async () => {});
    expect(lastEdit()).toMatchObject({ label: "Move the content of m" });
  });

  it("one item aligns to the page; distributing evens the gaps", async () => {
    await showA();
    pick("b");
    fireEvent.click(screen.getByRole("button", { name: "Align bottom" }));
    await act(async () => {});
    expect(lastEdit()).toMatchObject({ label: "Align bottom", edits: [{ json: [{ op: "set", path: ["views", 0, "layers", 1, "y"], value: 80 }] }] });
    pick("a", "b", "c");
    fireEvent.click(screen.getByRole("button", { name: "Distribute horizontally" }));
    await act(async () => {});
    expect(lastEdit()).toMatchObject({ label: "Distribute horizontally", edits: [{ json: [{ op: "set", path: ["views", 0, "layers", 1, "x"], value: 45 }] }] });
  });
});

describe("add layer", () => {
  const add = (kind: string) => fireEvent.change(screen.getByLabelText("Add layer"), { target: { value: kind } });

  it("without a selection: on top of the first view, then selected", async () => {
    show();
    await act(async () => {});
    add("textblock");
    await act(async () => {});
    expect(lastEdit()).toMatchObject({ label: "Add text block textblock", edits: [{ file: F, baseHash: "h0",
      json: [{ op: "insert", path: ["views", 0, "layers"], index: 2, value: { qid: "textblock", layer_type: "textblock", x: 20, y: 20, text: { fi: "Teksti" } } }] }] });
  });

  it("after the selected layer, or into the group being edited", async () => {
    show();
    await act(async () => {});
    fireEvent.click(screen.getByRole("button", { name: "logo" }));
    add("timetext");
    await act(async () => {});
    expect(lastEdit().edits[0].json[0]).toMatchObject({ op: "insert", path: ["views", 0, "layers"], index: 2, value: { layer_type: "timetext" } });
    fireEvent.doubleClick(el("t"));
    add("chart");
    await act(async () => {});
    expect(lastEdit().edits[0].json[0]).toMatchObject({ op: "insert", path: ["views", 0, "layers", 0, "layers"], index: 2, value: { layer_type: "chart" } });
  });

  it("an image asks for its symbol among those an image can show", async () => {
    apiMock.mockImplementation((path: string) => Promise.resolve(path === "/api/press/symbols"
      ? { customer: "press", products: [], uses: {}, sets: [], framed: ["logo/fmi", "maps/finland"] } : { text: '<svg viewBox="0 0 1 1"/>' }));
    show();
    await act(async () => {});
    add("image");
    await act(async () => {});
    expect(postMock).not.toHaveBeenCalled();
    const dialog = screen.getByRole("dialog", { name: "Image: choose a symbol" });
    expect(apiMock).toHaveBeenCalledWith("/api/press/symbols", { customer: "press" });
    fireEvent.change(screen.getByLabelText("Filter symbols"), { target: { value: "fin" } });
    expect((screen.getByLabelText("Symbol") as HTMLSelectElement).value).toBe("maps/finland");
    fireEvent.click(screen.getByRole("button", { name: "Add image" }));
    await act(async () => {});
    expect(dialog.isConnected).toBe(false);
    expect(lastEdit().edits[0].json[0].value).toMatchObject({ layer_type: "image", symbol: "maps/finland" });
  });

  it("the chooser says when the customer has no usable symbols, and Esc cancels", async () => {
    apiMock.mockResolvedValue({ customer: "press", products: [], uses: {}, sets: [{ set: "w", names: ["s1"] }], framed: [] });
    show();
    await act(async () => {});
    add("image");
    await act(async () => {});
    expect(screen.getByRole("dialog").textContent).toMatch(/no symbols an image can show/);
    expect((screen.getByRole("button", { name: "Add image" }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.keyDown(document, { key: "Escape" });
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(postMock).not.toHaveBeenCalled();
  });
});

describe("press catalogue", () => {
  it("a click on a card inserts the component as a group after the selected layer and selects it; what the customer lacks is greyed", async () => {
    apiMock.mockImplementation((path: string) => Promise.resolve(path === "/api/press/blocks" ? {
      customer: "press", shapes: [{ name: "finland", value: "json:shapes/finland.json", file: "f" }],
      areas: [{ name: "finland", file: "a", bounds: [17.6, 58.9, 33.7, 70.8], aspect: 1.64 }],
      symbolSets: [{ set: "fmi/table", file: "s", parameter: "WeatherSymbol3", values: { "1": "symbol_1" }, scale: 0.9 }],
      isobands: [{ name: "temperature", value: "json:isobands/temperature.json", file: "i" }],
      tableStylesheet: { value: "table.css", file: "t", exists: false, canCreate: true }, superblocks: [],
    } : { text: "" }));
    show();
    await act(async () => {});
    fireEvent.pointerDown(el("logo"), { button: 0 }); fireEvent.pointerUp(el("logo"));
    fireEvent.click(screen.getByRole("button", { name: "Catalogue…" }));
    await act(async () => {});
    const dialog = screen.getByRole("dialog", { name: "Catalogue" });
    // no sun_times superblock: its card is greyed with the reason
    expect((screen.getByRole("button", { name: /Aurinko/ }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.change(screen.getByLabelText("Filter the catalogue"), { target: { value: "eurooppa" } });
    expect(screen.queryByRole("button", { name: /Kotimaa/ })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: /Eurooppa \(European cities\)/ }));
    await act(async () => {});
    expect(dialog.isConnected).toBe(false);
    const json = lastEdit().edits[0].json[0];
    expect(json).toMatchObject({ op: "insert", path: ["views", 0, "layers"], index: 2,
      value: { qid: "table_europe", layer_type: "group", layers: [{ qid: "table_europe_title" }, { qid: "table_europe_table", layer_type: "table" }] } });
    expect(lastEdit().label).toBe("Add Eurooppa (European cities) table_europe");
  });

  it("a second component goes below the first one before the page shows it", async () => {
    apiMock.mockImplementation((path: string) => Promise.resolve(path === "/api/press/blocks" ? {
      customer: "press", shapes: [], areas: [], isobands: [], tableStylesheet: { value: "table.css", file: "t", exists: false, canCreate: true }, superblocks: [],
      symbolSets: [{ set: "fmi/table", file: "s", parameter: "WeatherSymbol3", values: { "1": "symbol_1" }, scale: 0.9 }],
    } : { text: "" }));
    const r = show();
    await act(async () => {});
    const pick = async (name: RegExp) => {
      fireEvent.click(screen.getByRole("button", { name: "Catalogue…" }));
      await act(async () => {});
      fireEvent.click(screen.getByRole("button", { name }));
      await act(async () => {});
    };
    await pick(/Kotimaa/);
    const first = lastEdit().edits[0].json[0].value;
    // the product as saved: the first table is in the file, not yet drawn
    const views = (product as { views: { qid: string; layers: JsonValue[] }[] }).views;
    const saved: JsonValue = { views: [{ ...views[0]!, layers: [...views[0]!.layers, first] }] };
    r.rerender(<PressView file={F} hash="h1" root={saved} refresh={0} notify={notify} onSaved={onSaved} />);
    await pick(/Eurooppa \(European cities\)/);
    const second = lastEdit().edits[0].json[0];
    expect(second).toMatchObject({ op: "insert", index: 3, value: { qid: "table_europe", x: first.x, y: first.y + 14 + 10 + 10 * 11 + 8 } });
  });
});

describe("repeat in the press view", () => {
  const rproduct: JsonValue = { views: [{ qid: "page", layers: [
    { qid: "days", layer_type: "repeat", x: 10, y: 10, count: 2, grid: { dx: 30 }, layers: [{ qid: "day", layer_type: "timetext", x: 0, y: 5 }] },
    { qid: "logo", layer_type: "image", x: 5, y: 5 },
  ] }] };
  const RSVG = `<svg xmlns="http://www.w3.org/2000/svg" width="100" height="100"><g data-qid="page">
    <g data-qid="days"><text data-qid="days.day.0">ma</text><g transform="translate(30,0)"><text data-qid="days.day.1">ti</text></g></g>
    <use data-qid="logo" x="5" y="5"/></g></svg>`;
  const showR = () => render(<PressView file={F} hash="h0" root={rproduct} refresh={0} notify={notify} onSaved={onSaved} />);

  it("a click on a copy selects the repeat and shows its form; directly, the inner layer moves for all copies", async () => {
    getTextMock.mockResolvedValue({ ok: true, value: RSVG });
    showR();
    await act(async () => {});
    fireEvent.pointerDown(el("days.day.1"), { button: 0 });
    fireEvent.pointerUp(el("days.day.1"));
    expect(document.querySelector(".press-status")!.textContent).toContain("days");
    expect(screen.getByRole("region", { name: "Repeat" })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: /^Direct/ }));
    fireEvent.pointerDown(el("days.day.1"), { button: 0 });
    fireEvent.pointerUp(el("days.day.1"));
    expect(document.querySelector(".press-status")!.textContent).toContain("day");
    expect(screen.getByText(/Inside the repeat days/)).toBeTruthy();
    fireEvent.keyDown(page(), { key: "ArrowDown" });
    await act(async () => {});
    expect(lastEdit()).toMatchObject({ label: "Move day", edits: [{ json: [{ op: "set", path: ["views", 0, "layers", 0, "layers", 0, "y"], value: 6 }] }] });
  });

  it("hovering a copy shows the repeat, directly its inner layer", async () => {
    getTextMock.mockResolvedValue({ ok: true, value: RSVG });
    showR();
    await act(async () => {});
    const host = () => page().querySelector(".press-host")!;
    fireEvent.pointerMove(el("days.day.1"));
    expect(host().getAttribute("data-hover")).toBe("days");
    fireEvent.click(screen.getByRole("button", { name: /^Direct/ }));
    fireEvent.pointerMove(el("days.day.1"));
    expect(host().getAttribute("data-hover")).toBe("day");
  });

  it("Repeat wraps the selected layer into a repeat of two copies", async () => {
    getTextMock.mockResolvedValue({ ok: true, value: RSVG });
    showR();
    await act(async () => {});
    fireEvent.pointerDown(el("logo"), { button: 0 });
    fireEvent.pointerUp(el("logo"));
    fireEvent.click(screen.getByRole("button", { name: "Repeat" }));
    await act(async () => {});
    expect(lastEdit()).toMatchObject({ label: "Repeat logo", edits: [{ json: [
      { op: "remove", path: ["views", 0, "layers", 1] },
      { op: "insert", path: ["views", 0, "layers"], index: 1, value: { qid: "logo_repeat", layer_type: "repeat", count: 2, layers: [{ qid: "logo" }] } },
    ] }] });
  });
});

describe("simple and advanced mode", () => {
  const sproduct: JsonValue = { views: [{ qid: "page", layers: [{ qid: "logo", layer_type: "image", x: 5, y: 5 }, { qid: "box", tag: "rect" }] }],
    template: { fields: [{ label: "Logo x", qid: "logo", key: "x" }] } };
  const SSVG = `<svg xmlns="http://www.w3.org/2000/svg" width="100" height="100"><g data-qid="page"><use data-qid="logo" x="5" y="5"/><rect data-qid="box" width="3" height="3"/></g></svg>`;
  const showS = async (mode?: string) => {
    if (mode) localStorage.setItem("slayer.press.mode", mode); else localStorage.removeItem("slayer.press.mode");
    getTextMock.mockResolvedValue({ ok: true, value: SSVG });
    render(<PressView file={F} hash="h0" root={sproduct} refresh={0} notify={notify} onSaved={onSaved} />);
    await act(async () => {});
  };
  it("simple is the default: the basic tools only, and of a layer only its template fields", async () => {
    await showS();
    expect((screen.getByLabelText("Advanced") as HTMLInputElement).checked).toBe(false);
    for (const name of ["Direct", "Group", "Repeat", "Align left", "Bring to front", "Catalogue…", "Add block…"]) expect(screen.queryByRole("button", { name })).toBeNull();
    expect(screen.getByRole("button", { name: "Select" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Print proof" })).toBeTruthy();
    fireEvent.pointerDown(el("logo"), { button: 0 }); fireEvent.pointerUp(el("logo"));
    const props = screen.getByRole("region", { name: "Properties of logo (image)" });
    expect(props.querySelector("#pf-views-0-layers-0-x")).toBeTruthy();
    expect(props.querySelector("#pf-views-0-layers-0-y")).toBeNull();
    expect(screen.queryByLabelText("Name")).toBeNull();
  });
  it("a layer without template fields says where its settings are", async () => {
    await showS();
    fireEvent.pointerDown(el("box"), { button: 0 }); fireEvent.pointerUp(el("box"));
    expect(screen.getByText(/No template fields in box/)).toBeTruthy();
  });
  it("Advanced shows every tool and setting, and is remembered", async () => {
    await showS();
    fireEvent.click(screen.getByLabelText("Advanced"));
    expect(screen.getByRole("button", { name: "Direct" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Align left" })).toBeTruthy();
    expect(localStorage.getItem("slayer.press.mode")).toBe("advanced");
    fireEvent.pointerDown(el("logo"), { button: 0 }); fireEvent.pointerUp(el("logo"));
    expect(screen.getByRole("region", { name: "Properties of logo (image)" }).querySelector("#pf-views-0-layers-0-y")).toBeTruthy();
    cleanup();
    await showS("advanced");
    expect((screen.getByLabelText("Advanced") as HTMLInputElement).checked).toBe(true);
  });
});
