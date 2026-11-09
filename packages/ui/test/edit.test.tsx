import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { EditorView } from "@codemirror/view";
import { formatCompactMapped } from "@smartmet-layer-editor/core";
import type { FileDto, HistoryDto, ProductDto, StatusDto, TreeDto } from "@smartmet-layer-editor/server/dto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { formatRoute } from "../src/route";

const apiMock = vi.fn();
const postMock = vi.fn();
vi.mock("../src/api", async (orig) => ({
  ...(await orig<typeof import("../src/api")>()),
  api: (...a: unknown[]) => apiMock(...a),
  post: (...a: unknown[]) => postMock(...a),
}));
const { FileView } = await import("../src/components/FileView");
const { ProductView } = await import("../src/components/ProductView");
const { CSS_REFUSED, lineDiff, privateCopyName, repointEdit, cssEdits } = await import("../src/edit/session");

const F = "wms/customers/fmi/layers/isobands/temp.json";
const P = "wms/customers/fmi/products/x/foo.json";
const P2 = "wms/customers/fmi/products/x/bar.json";
const COPY = "wms/customers/fmi/layers/isobands/temp-foo.json";
const CSS = "wms/customers/fmi/layers/isobands/temp.css";

const jsonText = '{\n  "a": 1,\n  "b": [1, 2]\n}\n';
const fileDto = (over: Partial<FileDto> = {}): FileDto => {
  const text = over.text ?? jsonText;
  return { file: F, kind: "json", text, compact: formatCompactMapped(text), hash: "h1", issues: [], usedBy: [], duplicates: [], ...over };
};
const cssText = ".temp_0 {\n  fill: red;\n  stroke: none;\n}\n";
const cssDto = (over: Partial<FileDto> = {}): FileDto => ({ file: CSS, kind: "css", text: cssText, hash: "c1", issues: [], usedBy: [], duplicates: [], ...over });
const productText = '{\n  "views": [ { "layers": [ "json:isobands/temp.json", { "qid": "x" } ] } ]\n}\n';

/** Answers api() by path (and file param) from the given table; unknown paths reject. */
function serve(table: Record<string, unknown | (() => unknown)>) {
  apiMock.mockImplementation((path: string, params?: Record<string, string>) => {
    const key = params?.file ? `${path}?${params.file}` : path;
    const v = key in table ? table[key] : table[path];
    if (v === undefined) return Promise.reject(new Error(`unexpected ${key}`));
    return Promise.resolve(typeof v === "function" ? (v as () => unknown)() : v);
  });
}

const editor = () => EditorView.findFromDOM(document.querySelector(".cm-editor") as HTMLElement)!;
const editorText = () => editor().state.doc.toString();
/** Replaces the first occurrence of `from` in the editor with `to`, as a user edit. */
function type(from: string, to: string) {
  const v = editor();
  const at = v.state.doc.toString().indexOf(from);
  expect(at).toBeGreaterThanOrEqual(0);
  act(() => { v.dispatch({ changes: { from: at, to: at + from.length, insert: to }, userEvent: "input" }); });
}
const flush = () => act(async () => {});
const saveButton = () => screen.getByRole("button", { name: "Save" });
const ok = (files: { file: string; hash: string }[]) => ({ status: 200, body: { files, undoId: "u1" } });

beforeEach(() => { apiMock.mockReset(); postMock.mockReset(); location.hash = ""; });
afterEach(cleanup);

async function showFile(d: FileDto, fromProduct?: string, change = { seq: 0 } as { seq: number; files?: string[] }) {
  const view = render(<FileView route={{ view: "file", file: d.file }} change={change} fromProduct={fromProduct} />);
  await flush();
  return view;
}

describe("editing a JSON file", () => {
  it("save sends minimal edits", async () => {
    const after = jsonText.replace("2]", "3]");
    let current = fileDto();
    serve({ "/api/file": () => current });
    await showFile(current);
    expect(document.querySelector(".editbar .dirty")).toBeNull();
    type("2", "3");
    expect(screen.getByText("● modified")).toBeTruthy();
    postMock.mockImplementation(async () => { current = fileDto({ text: after, hash: "h2" }); return ok([{ file: F, hash: "h2" }]); });
    // Ctrl-S saves too
    act(() => { fireEvent.keyDown(editor().contentDOM, { key: "s", ctrlKey: true }); });
    await flush();
    expect(postMock).toHaveBeenCalledTimes(1);
    expect(postMock).toHaveBeenCalledWith("/api/edit", { edits: [{ file: F, baseHash: "h1", json: [{ op: "set", path: ["b", 1], value: 3 }] }], label: `Edit ${F}` });
    expect(editorText()).toBe(formatCompactMapped(after).text); // reloaded from the server
    expect(screen.queryByText("● modified")).toBeNull();
    expect((saveButton() as HTMLButtonElement).disabled).toBe(true);
  });

  it("save refused shows reason", async () => {
    serve({ "/api/file": fileDto() });
    await showFile(fileDto());
    type("1,", "1,,");
    fireEvent.click(saveButton());
    await flush();
    expect(postMock).not.toHaveBeenCalled();
    expect(screen.getByRole("alert").textContent).toBe("JSON syntax error at line 1: PropertyNameExpected");
    // a server refusal (422) shows its reason too
    cleanup();
    await showFile(fileDto());
    type("2", "3");
    postMock.mockResolvedValue({ status: 422, body: { error: "refused", file: F, reason: "duplicate key on the path" } });
    fireEvent.click(saveButton());
    await flush();
    expect(screen.getByRole("alert").textContent).toBe("duplicate key on the path");
    expect(screen.getByText("● modified")).toBeTruthy();
  });

  it("conflict dialog", async () => {
    const onDisk = jsonText.replace('"a": 1', '"a": 5');
    let current = fileDto();
    serve({ "/api/file": () => current });
    await showFile(current);
    type("2", "3");
    postMock.mockResolvedValue({ status: 409, body: { error: "conflict", file: F, currentHash: "h9", currentText: onDisk } });
    fireEvent.click(saveButton());
    await flush();
    const dialog = screen.getByRole("dialog");
    expect(dialog.textContent).toContain(`${F} changed on disk`);
    fireEvent.click(screen.getByRole("button", { name: "Show diff" }));
    const rows = [...dialog.querySelectorAll("tbody tr")].map((r) => [r.className, ...[...r.querySelectorAll("td")].map((td) => td.textContent)]);
    expect(rows).toContainEqual(["diff-change", '  "a": 5,', '  "a": 1,']);
    expect(rows).toContainEqual(["diff-change", '  "b": [1, 2]', '  "b": [1, 3]']);
    current = fileDto({ text: onDisk, hash: "h9" });
    fireEvent.click(screen.getByRole("button", { name: "Reload (discard my edit)" }));
    await flush();
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(editorText()).toBe(formatCompactMapped(onDisk).text);
    expect(screen.queryByText("● modified")).toBeNull();
  });

  it("usage dialog for shared file", async () => {
    const users = [{ file: P, name: "foo" }, { file: P2, name: "bar" }];
    serve({ "/api/file": fileDto({ usedBy: users }) });
    await showFile(fileDto({ usedBy: users }));
    type("2", "3");
    const dialog = screen.getByRole("dialog");
    expect(dialog.textContent).toContain(`${F} is used by 2 products`);
    expect([...dialog.querySelectorAll(".usage-list a")].map((a) => a.textContent)).toEqual(["foo", "bar"]);
    expect(screen.queryByRole("button", { name: "Make a private copy for this product" })).toBeNull(); // not from a product
    fireEvent.click(screen.getByRole("button", { name: "Edit the shared file" }));
    expect(screen.queryByRole("dialog")).toBeNull();
    type("1,", "7,"); // no second question
    expect(screen.queryByRole("dialog")).toBeNull();
    postMock.mockResolvedValue(ok([{ file: F, hash: "h2" }]));
    fireEvent.click(saveButton());
    await flush();
    expect(postMock.mock.calls[0][1]).toMatchObject({ edits: [{ file: F, baseHash: "h1" }] });
  });

  it("usage dialog cancel discards the edit", async () => {
    const users = [{ file: P, name: "foo" }, { file: P2, name: "bar" }];
    serve({ "/api/file": fileDto({ usedBy: users }) });
    await showFile(fileDto({ usedBy: users }));
    type("2", "3");
    fireEvent.click(screen.getByRole("button", { name: "Cancel (discard my edit)" }));
    expect(editorText()).toBe(formatCompactMapped(jsonText).text);
    expect(screen.queryByText("● modified")).toBeNull();
  });

  it("private copy batch", async () => {
    const users = [{ file: P, name: "foo" }, { file: P2, name: "bar" }];
    serve({ [`/api/file?${F}`]: fileDto({ usedBy: users }), [`/api/file?${P}`]: { file: P, kind: "json", text: productText, hash: "hp", issues: [] } });
    await showFile(fileDto({ usedBy: users }), P);
    type("2", "3");
    await flush(); // the product file is read for the repoint edit
    expect((screen.getByLabelText("Copy name") as HTMLInputElement).value).toBe(COPY);
    fireEvent.click(screen.getByRole("button", { name: "Make a private copy for this product" }));
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(screen.getByText(`Saves to a private copy ${COPY}`)).toBeTruthy();
    postMock.mockResolvedValue(ok([{ file: COPY, hash: "h1" }, { file: COPY, hash: "hc" }, { file: P, hash: "hp2" }]));
    fireEvent.click(saveButton());
    await flush();
    expect(postMock).toHaveBeenCalledWith("/api/edit", {
      copies: [{ from: F, to: COPY }],
      edits: [
        { file: COPY, baseHash: "h1", json: [{ op: "set", path: ["b", 1], value: 3 }] },
        { file: P, baseHash: "hp", json: [{ op: "set", path: ["views", 0, "layers", 0], value: "json:isobands/temp-foo.json" }] },
      ],
      label: `Private copy ${COPY} for ${P}`,
    });
    expect(location.hash).toBe(formatRoute({ view: "file", file: COPY }));
  });

  it("private copy refused when the product names the file twice or not at all", async () => {
    const users = [{ file: P, name: "foo" }, { file: P2, name: "bar" }];
    const twice = '{ "layers": [ "json:isobands/temp.json", "json:/customers/fmi/layers/isobands/temp.json" ] }';
    serve({ [`/api/file?${F}`]: fileDto({ usedBy: users }), [`/api/file?${P}`]: { file: P, kind: "json", text: twice, hash: "hp", issues: [] } });
    await showFile(fileDto({ usedBy: users }), P);
    type("2", "3");
    await flush();
    expect(screen.getByRole("alert").textContent).toMatch(/names .* 2 times/);
    expect((screen.getByRole("button", { name: "Make a private copy for this product" }) as HTMLButtonElement).disabled).toBe(true);
    expect(repointEdit(P, '{ "layers": [ "json:other.json" ] }', F, COPY)).toMatchObject({ ok: false });
  });

  it("external change banner", async () => {
    let current = fileDto();
    serve({ "/api/file": () => current });
    const { rerender } = await showFile(current);
    type("2", "3");
    // own write / unrelated event: hash unchanged, no banner, edit kept
    rerender(<FileView route={{ view: "file", file: F }} change={{ seq: 1, files: [F] }} />);
    await flush();
    expect(screen.queryByText(/Changed on disk/)).toBeNull();
    current = fileDto({ text: jsonText.replace('"a": 1', '"a": 5'), hash: "h2" });
    rerender(<FileView route={{ view: "file", file: F }} change={{ seq: 2, files: [F] }} />);
    await flush();
    expect(screen.getByRole("alert").textContent).toContain("Changed on disk");
    expect(editorText()).toContain("[ 1, 3 ]"); // still my text
    fireEvent.click(screen.getByRole("button", { name: "Keep editing (save will conflict)" }));
    expect(screen.queryByText(/Changed on disk/)).toBeNull();
    rerender(<FileView route={{ view: "file", file: F }} change={{ seq: 3, files: [F] }} />);
    await flush();
    fireEvent.click(screen.getByRole("button", { name: "Reload" }));
    await flush();
    expect(editorText()).toContain('"a": 5');
    expect(screen.queryByText("● modified")).toBeNull();
  });
});

describe("no silent loss of edits", () => {
  const deferred = <T,>() => { let resolve!: (v: T) => void; const promise = new Promise<T>((r) => { resolve = r; }); return { promise, resolve }; };

  it("the editor stays read-only after a save until the reload is applied", async () => {
    const after = jsonText.replace("2]", "3]");
    serve({ "/api/file": fileDto() });
    await showFile(fileDto());
    type("2", "3");
    const reloadDto = deferred<FileDto>();
    apiMock.mockImplementation(() => reloadDto.promise);
    postMock.mockResolvedValue(ok([{ file: F, hash: "h2" }]));
    fireEvent.click(saveButton());
    await flush();
    expect(postMock).toHaveBeenCalledTimes(1);
    expect(editor().state.readOnly).toBe(true); // saved, reload pending: typing is blocked
    expect(screen.getByRole("button", { name: "Saving…" })).toBeTruthy();
    await act(async () => { reloadDto.resolve(fileDto({ text: after, hash: "h2" })); });
    expect(editor().state.readOnly).toBe(false);
    expect(editorText()).toBe(formatCompactMapped(after).text);
  });

  it("a refetch with a new hash while dirty keeps the text and shows the banner (file and product)", async () => {
    serve({ "/api/file": fileDto() });
    const { rerender } = await showFile(fileDto());
    type("2", "3");
    const next = deferred<FileDto>();
    apiMock.mockImplementation(() => next.promise);
    rerender(<FileView route={{ view: "file", file: F }} change={{ seq: 1, files: [F] }} />);
    await act(async () => { next.resolve(fileDto({ text: jsonText.replace('"a": 1', '"a": 5'), hash: "h2" })); });
    expect(editorText()).toContain("[ 1, 3 ]");
    expect(screen.getByText("● modified")).toBeTruthy();
    expect(screen.getByRole("alert").textContent).toContain("Changed on disk");
    cleanup();

    const pdto = (text: string, hash: string): ProductDto => ({ product: { file: P, name: "foo", root: "wms", customer: "fmi" }, raw: formatCompactMapped(text), text, hash, qids: [], ids: [],
      hasVariants: false, layers: [{ index: 0, outline: [], resolved: { text: "{}", spans: [] } }], issues: [] });
    serve({ "/api/product": pdto(productText, "hp") });
    const pv = render(<ProductView route={{ view: "product", file: P, mode: "raw" }} change={{ seq: 0 }} />);
    await flush();
    type('"x"', '"y"');
    const pnext = deferred<ProductDto>();
    apiMock.mockImplementation(() => pnext.promise);
    pv.rerender(<ProductView route={{ view: "product", file: P, mode: "raw" }} change={{ seq: 1, files: [P] }} />);
    await act(async () => { pnext.resolve(pdto(productText.replace('"x"', '"z"'), "hp2")); });
    expect(editorText()).toContain('"y"');
    expect(screen.getByRole("alert").textContent).toContain("Changed on disk");
  });

  it("our own write is not reported as a change on disk", async () => {
    const after = jsonText.replace("2]", "3]");
    let current = fileDto();
    serve({ "/api/file": () => current });
    const { rerender } = await showFile(current);
    type("2", "3");
    // the server answers the save, but the reload still sees the old file (e.g. a slow index)
    postMock.mockResolvedValue(ok([{ file: F, hash: "h2" }]));
    fireEvent.click(saveButton());
    await flush();
    type("1,", "7,"); // dirty again on the old base
    current = fileDto({ text: after, hash: "h2" }); // the changed event's refetch sees our own write
    rerender(<FileView route={{ view: "file", file: F }} change={{ seq: 1, files: [F] }} />);
    await flush();
    expect(screen.queryByText(/Changed on disk/)).toBeNull();
    expect(editorText()).toContain("7,");
  });

  it("a second Ctrl-S while saving sends one POST", async () => {
    serve({ "/api/file": fileDto() });
    await showFile(fileDto());
    type("2", "3");
    const answer = deferred<unknown>();
    postMock.mockImplementation(() => answer.promise);
    act(() => {
      fireEvent.keyDown(editor().contentDOM, { key: "s", ctrlKey: true });
      fireEvent.keyDown(editor().contentDOM, { key: "s", ctrlKey: true });
    });
    await act(async () => { answer.resolve(ok([{ file: F, hash: "h2" }])); });
    expect(postMock).toHaveBeenCalledTimes(1);
  });

  it("Ctrl-Z works after a refused save", async () => {
    serve({ "/api/file": fileDto() });
    await showFile(fileDto());
    type("2", "3");
    postMock.mockResolvedValue({ status: 422, body: { error: "refused", file: F, reason: "no" } });
    fireEvent.click(saveButton());
    await flush();
    expect(screen.getByRole("alert").textContent).toBe("no");
    expect(editor().state.readOnly).toBe(false);
    act(() => { fireEvent.keyDown(editor().contentDOM, { key: "z", ctrlKey: true }); });
    expect(editorText()).toBe(formatCompactMapped(jsonText).text);
    expect(screen.queryByText("● modified")).toBeNull();
  });

  it("a copy target that exists asks for another name", async () => {
    const users = [{ file: P, name: "foo" }, { file: P2, name: "bar" }];
    serve({ [`/api/file?${F}`]: fileDto({ usedBy: users }), [`/api/file?${P}`]: { file: P, kind: "json", text: productText, hash: "hp", issues: [] },
      "/api/tree": { checkout: "/co", roots: [] } });
    await showFile(fileDto({ usedBy: users }), P);
    type("2", "3");
    await flush();
    fireEvent.click(screen.getByRole("button", { name: "Make a private copy for this product" }));
    postMock.mockResolvedValue({ status: 409, body: { error: "conflict", file: COPY, currentHash: "hx", currentText: "{}" } });
    fireEvent.click(saveButton());
    await flush();
    expect(screen.getByRole("dialog").textContent).toContain("is used by 2 products");
    expect((screen.getByLabelText("Copy name") as HTMLInputElement).value).toBe(COPY);
    expect([...screen.getAllByRole("alert")].map((a) => a.textContent)).toContain(`${COPY} already exists; choose another name`);
    expect((screen.getByRole("button", { name: "Make a private copy for this product" }) as HTMLButtonElement).disabled).toBe(true);
    const other = COPY.replace("temp-foo", "temp-foo2");
    fireEvent.change(screen.getByLabelText("Copy name"), { target: { value: other } });
    fireEvent.click(screen.getByRole("button", { name: "Make a private copy for this product" }));
    expect(screen.getByText(`Saves to a private copy ${other}`)).toBeTruthy();
  });

  it("private copy: shadowed json: names and bad copy names are refused", () => {
    // "isobands/temp.json" from the product's customer finds layers/isobands/temp.json first; a name
    // whose earlier candidate exists elsewhere does not load F
    const shadow = "wms/temp.json"; // the root candidate for "/temp.json"... and for "temp.json" after layers
    const known = new Set([F, "wms/customers/fmi/layers/temp.json", shadow]);
    const ref = '{ "layers": [ "json:temp.json" ] }';
    expect(repointEdit(P, ref, "wms/resources/layers/temp.json", "wms/resources/layers/temp-foo.json", known)).toMatchObject({ ok: false });
    expect(repointEdit(P, ref, "wms/customers/fmi/layers/temp.json", "wms/customers/fmi/layers/temp-foo.json", known)).toEqual({
      ok: true, edits: [{ op: "set", path: ["layers", 0], value: "json:temp-foo.json" }] });
    expect(repointEdit(P, productText, F, "wms/customers/fmi/layers/../x.json", known)).toMatchObject({ ok: false, reason: expect.stringContaining('"./" or ".."') });
    expect(repointEdit(P, productText, F, "wms/customers/fmi/layers/./x.json", known)).toMatchObject({ ok: false });
    expect(repointEdit(P, productText, F, shadow, known)).toMatchObject({ ok: false, reason: `${shadow} already exists; choose another name` });
  });
});

describe("editing CSS", () => {
  it("css value edit saves setDecl", async () => {
    serve({ "/api/file": cssDto() });
    await showFile(cssDto());
    expect(screen.getByText(/Only declaration values can be changed here/)).toBeTruthy();
    type("red", "#00ff00");
    postMock.mockResolvedValue(ok([{ file: CSS, hash: "c2" }]));
    fireEvent.click(saveButton());
    await flush();
    expect(postMock).toHaveBeenCalledWith("/api/edit", { edits: [{ file: CSS, baseHash: "c1", css: [{ op: "setDecl", className: "temp_0", prop: "fill", value: "#00ff00" }] }], label: `Edit ${CSS}` });
  });

  it("css structural edit refused", async () => {
    serve({ "/api/file": cssDto() });
    await showFile(cssDto());
    type("  stroke: none;\n", "  stroke: none;\n  opacity: 0.5;\n");
    fireEvent.click(saveButton());
    await flush();
    expect(postMock).not.toHaveBeenCalled();
    expect(screen.getByRole("alert").textContent).toBe(CSS_REFUSED);
    expect(cssEdits(cssText, cssText.replace(".temp_0", ".temp_1"))).toEqual({ ok: false, reason: CSS_REFUSED });
    expect(cssEdits(cssText, cssText.replace("red", "red /* x */"))).toEqual({ ok: false, reason: CSS_REFUSED });
  });
});

describe("product Raw tab", () => {
  const pdto = (over: Partial<ProductDto> = {}): ProductDto => ({
    product: { file: P, name: "foo", root: "wms", customer: "fmi" }, raw: formatCompactMapped(productText), text: productText, hash: "hp", qids: [], ids: [],
    hasVariants: false, layers: [{ index: 0, outline: [], resolved: { text: "{}", spans: [] } }], issues: [], ...over,
  });

  it("raw is editable and saves; resolved is read-only", async () => {
    serve({ "/api/product": pdto() });
    render(<ProductView route={{ view: "product", file: P, mode: "raw" }} change={{ seq: 0 }} />);
    await flush();
    expect(editor().state.readOnly).toBe(false);
    type('"x"', '"y"');
    postMock.mockResolvedValue(ok([{ file: P, hash: "hp2" }]));
    fireEvent.click(saveButton());
    await flush();
    expect(postMock).toHaveBeenCalledWith("/api/edit", { edits: [{ file: P, baseHash: "hp", json: [{ op: "set", path: ["views", 0, "layers", 1, "qid"], value: "y" }] }], label: `Edit ${P}` });
    cleanup();
    render(<ProductView route={{ view: "product", file: P, mode: "resolved" }} change={{ seq: 0 }} />);
    await flush();
    expect(editor().state.readOnly).toBe(true);
    expect(screen.queryByRole("button", { name: "Save" })).toBeNull();
  });
});

describe("helpers", () => {
  it("private copy name", () => {
    expect(privateCopyName(F, P)).toBe(COPY);
  });

  it("line diff pairs changes and keeps equal lines", () => {
    expect(lineDiff("a\nb\nc", "a\nB\nc\nd")).toEqual([
      { kind: "same", left: "a", right: "a" }, { kind: "change", left: "b", right: "B" },
      { kind: "same", left: "c", right: "c" }, { kind: "add", right: "d" }]);
    expect(lineDiff("a\nb", "b")).toEqual([{ kind: "del", left: "a" }, { kind: "same", left: "b", right: "b" }]);
    const big = (p: string) => Array.from({ length: 2500 }, (_, i) => `${p}${i}`).join("\n");
    const rows = lineDiff(`h\n${big("x")}\nt`, `h\n${big("y")}\nt`); // beyond the LCS table limit
    expect(rows.length).toBe(2502);
    expect(rows[1]).toEqual({ kind: "change", left: "x0", right: "y0" });
  });
});

describe("App", () => {
  class FakeES { static last: FakeES; onopen?: () => void; onerror?: () => void; onmessage?: (m: { data: string }) => void; constructor() { FakeES.last = this; } close() {} }
  const status: StatusDto = { checkout: "/co", roots: [], index: { state: "ready", done: 1, total: 1 }, smartmet: { mode: "off", state: "off" } };
  const tree: TreeDto = { checkout: "/co", roots: [] };
  beforeEach(() => { vi.stubGlobal("EventSource", FakeES); });
  afterEach(() => { vi.unstubAllGlobals(); });

  it("undo button calls api", async () => {
    let history: HistoryDto = { undo: [{ id: "u1", label: `Edit ${F}`, files: [F] }], redo: [] };
    serve({ "/api/status": status, "/api/tree": tree, "/api/history": () => history });
    const { App } = await import("../src/App");
    render(<App />);
    await flush();
    const undo = screen.getByRole("button", { name: "Undo" }) as HTMLButtonElement;
    expect(undo.title).toBe(`Undo: Edit ${F}`);
    expect((screen.getByRole("button", { name: "Redo" }) as HTMLButtonElement).disabled).toBe(true);
    postMock.mockImplementation(async () => { history = { undo: [], redo: [{ id: "u1", label: `Edit ${F}`, files: [F] }] }; return ok([{ file: F, hash: "h0" }]); });
    fireEvent.click(undo);
    await flush();
    expect(postMock).toHaveBeenCalledWith("/api/undo", { id: "u1" });
    expect((screen.getByRole("button", { name: "Undo" }) as HTMLButtonElement).disabled).toBe(true);
    const redo = screen.getByRole("button", { name: "Redo" }) as HTMLButtonElement;
    postMock.mockResolvedValue({ status: 409, body: { error: "history-changed" } });
    fireEvent.click(redo);
    await flush();
    expect(postMock).toHaveBeenLastCalledWith("/api/redo", { id: "u1" });
    expect(screen.getByRole("alert").textContent).toBe("The history changed meanwhile; try again");
  });

  it("leaving with unsaved edits asks in-page", async () => {
    const confirmSpy = vi.spyOn(window, "confirm");
    location.hash = formatRoute({ view: "file", file: F });
    serve({ "/api/status": status, "/api/tree": tree, "/api/history": { undo: [], redo: [] }, "/api/file": fileDto() });
    const { App } = await import("../src/App");
    render(<App />);
    await flush();
    type("2", "3");
    const before = new Event("beforeunload", { cancelable: true });
    window.dispatchEvent(before);
    expect(before.defaultPrevented).toBe(true);
    act(() => { location.hash = "#/problems"; window.dispatchEvent(new HashChangeEvent("hashchange")); });
    expect(screen.getByRole("alertdialog").textContent).toContain("not saved");
    expect(location.hash).toBe(formatRoute({ view: "file", file: F }));
    fireEvent.click(screen.getByRole("button", { name: "Stay" }));
    // a line change on the same file keeps the editor without asking
    act(() => { location.hash = formatRoute({ view: "file", file: F, line: 2 }); window.dispatchEvent(new HashChangeEvent("hashchange")); });
    expect(screen.queryByRole("alertdialog")).toBeNull();
    expect(editorText()).toContain("[ 1, 3 ]");
    act(() => { location.hash = "#/problems"; window.dispatchEvent(new HashChangeEvent("hashchange")); });
    serve({ "/api/status": status, "/api/tree": tree, "/api/history": { undo: [], redo: [] }, "/api/problems": { products: [], indexing: false } });
    fireEvent.click(screen.getByRole("button", { name: "Discard and leave" }));
    await flush();
    expect(location.hash).toBe("#/problems");
    expect(document.querySelector(".cm-editor")).toBeNull();
    expect(confirmSpy).not.toHaveBeenCalled();
  });
});
