import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import type { DuplicatesDto, GitStatusDto, ProductDto, RefactorPreviewDto, RefactorRequest, SuggestionsDto } from "@smartmet-layer-editor/server/dto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { formatRoute, parseRoute, stashedFiles } from "../src/route";

const apiMock = vi.fn();
const postMock = vi.fn();
vi.mock("../src/api", async (orig) => ({
  ...(await orig<typeof import("../src/api")>()),
  api: (...a: unknown[]) => apiMock(...a),
  post: (...a: unknown[]) => postMock(...a),
}));
const { ApiError, publishServerEvent } = await import("../src/api");
const { Suggestions } = await import("../src/components/Suggestions");
const { DuplicatesView } = await import("../src/components/DuplicatesView");
const { CHECK_TIMEOUT_MS, RefactorDialog, RefactorHost } = await import("../src/components/RefactorDialog");
const { ProductView } = await import("../src/components/ProductView");
const { GitPanel } = await import("../src/components/GitPanel");

const P = "wms/customers/fmi/products/a.json";
const Q = "wms/customers/fmi/products/b.json";
const INC = "wms/customers/fmi/layers/inc.json";
const useInc: RefactorRequest = { kind: "use-include", args: { product: P, path: ["layers", 0], include: INC } };
const merge: RefactorRequest = { kind: "merge-variants", args: { products: [P, Q] } };

const suggestions: SuggestionsDto = { indexing: false, suggestions: [
  { kind: "use-include", message: "This block equals inc.json", savingLines: 12, target: { path: ["layers", 0], include: INC, name: "inc" }, refactor: useInc },
] };

const preview = (ok: boolean): RefactorPreviewDto => ({
  planId: "plan1", kind: "use-include", title: "Use inc.json in a.json",
  diff: [{ file: P, old: '{\n  "a": 1,\n  "b": 2\n}', new: '{\n  "a": 1,\n  "b": "json:inc"\n}' }, { file: INC, new: "{}" }],
  proof: ok ? { ok: true, checked: 7, differences: [] }
    : { ok: false, checked: 7, differences: [{ product: P, variant: "v1", what: "title", detail: "Temperature → Temp" }] },
  baseHashes: { [P]: "h1", [INC]: "" },
});

const feature: GitStatusDto = { isRepo: true, branch: "feature/ABC-12", defaultBranch: "main", onDefault: false, ahead: 0, behind: 0, ticket: "ABC-12",
  changed: [{ file: P, status: "modified", staged: false }, { file: INC, status: "untracked", staged: false }, { file: Q, status: "modified", staged: false }], otherChanges: 0 };

beforeEach(() => {
  apiMock.mockReset(); postMock.mockReset();
  try { sessionStorage.clear(); } catch { /* none */ }
});
afterEach(() => { cleanup(); window.location.hash = ""; });

const button = (name: string | RegExp) => screen.getByRole("button", { name }) as HTMLButtonElement;

describe("refactoring UI", () => {
  it("suggestion shown and dismissed", async () => {
    apiMock.mockResolvedValue(suggestions);
    const view = render(<Suggestions product={P} change={{ seq: 0 }} />);
    await act(async () => {});
    // Opening a product only peeks: it never starts an analysis.
    expect(apiMock).toHaveBeenCalledWith("/api/suggestions", { product: P, peek: "1" });
    expect(screen.getByText(/This block equals inc\.json/)).toBeTruthy();
    expect(screen.getByText(/saves 12 lines/)).toBeTruthy();
    fireEvent.click(button("Dismiss"));
    expect(screen.queryByText(/This block equals inc\.json/)).toBeNull();
    // Remembered for the session: a new view does not show it again.
    view.unmount();
    render(<Suggestions product={P} change={{ seq: 0 }} />);
    await act(async () => {});
    expect(screen.queryByText(/This block equals inc\.json/)).toBeNull();
    // An analysis event makes it peek again (still dismissed).
    const calls = apiMock.mock.calls.length;
    await act(async () => { publishServerEvent({ type: "analysis", what: "report", state: "ready", generation: 2 }); });
    expect(apiMock.mock.calls.length).toBe(calls + 1);
    expect(apiMock).toHaveBeenLastCalledWith("/api/suggestions", { product: P, peek: "1" });
  });

  it("a change marks suggestions out of date without fetching", async () => {
    apiMock.mockResolvedValue(suggestions);
    const view = render(<Suggestions product={P} change={{ seq: 0 }} />);
    await act(async () => {});
    expect(screen.queryByRole("button", { name: "Check for suggestions" })).toBeNull();
    const calls = apiMock.mock.calls.length;
    view.rerender(<Suggestions product={P} change={{ seq: 1, files: [P] }} />);
    await act(async () => {});
    expect(apiMock.mock.calls.length).toBe(calls);
    expect(screen.getAllByText(/may be out of date/).length).toBe(2);
    // The button asks for an analysis (no peek); while it runs, a note.
    apiMock.mockResolvedValueOnce({ ...suggestions, indexing: true, updating: true, stale: true });
    await act(async () => { fireEvent.click(button("Check for suggestions")); });
    expect(apiMock).toHaveBeenLastCalledWith("/api/suggestions", { product: P });
    expect(screen.getByText(/Analysing the checkout for suggestions/)).toBeTruthy();
    await act(async () => { publishServerEvent({ type: "analysis", what: "report", state: "ready", generation: 3 }); });
    expect(screen.queryAllByText(/may be out of date/)).toEqual([]);
    cleanup();
    // Never analysed: the button is offered.
    apiMock.mockResolvedValue({ suggestions: [], indexing: false, unanalysed: true });
    render(<Suggestions product={P} change={{ seq: 0 }} />);
    await act(async () => {});
    expect(screen.getByText(/has not been analysed/)).toBeTruthy();
    expect(button("Check for suggestions")).toBeTruthy();
  });

  it("suggestion opens the refactoring dialog", async () => {
    apiMock.mockResolvedValue({ ...suggestions, stale: true });
    postMock.mockResolvedValue({ status: 200, body: preview(true) });
    render(<RefactorHost><Suggestions product={P} change={{ seq: 0 }} /></RefactorHost>);
    await act(async () => {});
    expect(screen.getAllByText(/may be out of date/).length).toBe(2);
    await act(async () => { fireEvent.click(button("Preview…")); });
    expect(postMock).toHaveBeenCalledWith("/api/refactor/preview", useInc);
    expect(screen.getByRole("dialog")).toBeTruthy();
  });

  it("dialog survives a merge that deletes the open product", async () => {
    const N = "wms/customers/fmi/products/a-variants.json";
    const text = '{\n  "title": "A"\n}';
    const product: ProductDto = {
      product: { file: P, name: "a", layerName: "a", root: "wms", customer: "fmi" }, text, hash: "h1",
      raw: { text, sourceLines: [1, 2, 3] }, qids: [], ids: [], hasVariants: false, issues: [],
      layers: [{ index: 0, name: "a", resolved: { text, spans: [] }, outline: [] }],
    };
    let gone = false;
    apiMock.mockImplementation((path: string) => path === "/api/suggestions"
      ? Promise.resolve({ indexing: false, suggestions: [{ kind: "variant-of", message: "a and b differ only in title", savingLines: 20, target: { product: P, group: [P, Q], differing: [["title"]] }, refactor: merge }] })
      : gone ? Promise.reject(new ApiError("Request failed (404)", 404)) : Promise.resolve(product));
    window.location.hash = formatRoute({ view: "product", file: P });
    const view = render(<RefactorHost><ProductView route={{ view: "product", file: P, mode: "resolved" }} change={{ seq: 0 }} /></RefactorHost>);
    await act(async () => {});
    postMock.mockResolvedValueOnce({ status: 200, body: { ...preview(true), kind: "merge-variants", title: "Merge 2 products into variants of a-variants.json",
      diff: [{ file: P, old: text }, { file: Q, old: text }, { file: N, new: "{}" }] } });
    await act(async () => { fireEvent.click(button("Preview…")); });
    postMock.mockResolvedValueOnce({ status: 200, body: { files: [{ file: P, hash: "" }, { file: Q, hash: "" }, { file: N, hash: "n" }], undoId: "u9", serverCheck: { status: "pending" } } });
    await act(async () => { fireEvent.click(button("Apply")); });
    // The open product was deleted: the view shows the merged product instead.
    expect(window.location.hash).toBe(formatRoute({ view: "product", file: N }));
    gone = true;
    view.rerender(<RefactorHost><ProductView route={{ view: "product", file: P, mode: "resolved" }} change={{ seq: 1, files: [P, Q, N] }} /></RefactorHost>);
    await act(async () => {});
    expect(screen.getByText(`Product not found: ${P}`)).toBeTruthy();
    // …and the dialog is still there, with the server check, Undo and Commit.
    expect(screen.getByRole("dialog")).toBeTruthy();
    expect(screen.getByRole("link", { name: N })).toBeTruthy();
    await act(async () => {
      publishServerEvent({ type: "refactor-check", planId: "plan1", ok: false, checked: 2, total: 3, truncated: false, waited: "changed", differences: [{ layer: "fmi:a", what: "title", detail: "A → B" }] });
    });
    expect(screen.getByText(/A → B/)).toBeTruthy();
    expect(button("Undo")).toBeTruthy();
    expect(button("Commit this refactoring")).toBeTruthy();
  });

  it("server check that never reports times out", async () => {
    vi.useFakeTimers();
    try {
      postMock.mockResolvedValueOnce({ status: 200, body: preview(true) });
      render(<RefactorDialog request={useInc} onClose={() => {}} />);
      await act(async () => {});
      postMock.mockResolvedValueOnce({ status: 200, body: { files: [{ file: P, hash: "h2" }], undoId: "u7", serverCheck: { status: "pending" } } });
      await act(async () => { fireEvent.click(button("Apply")); });
      expect(screen.queryByRole("button", { name: "Undo" })).toBeNull();
      await act(async () => { await vi.advanceTimersByTimeAsync(CHECK_TIMEOUT_MS); });
      expect(screen.getByText(/server check did not report/)).toBeTruthy();
      expect(button("Undo")).toBeTruthy();
    } finally { vi.useRealTimers(); }
  });

  it("report paginates: 25 at first, show more, capped lists expand", async () => {
    const files = Array.from({ length: 60 }, (_, i) => {
      const fs = [`wms/r/a${i}.json`, `wms/r/b${i}.json`];
      return { files: fs, bytes: 10, keep: fs[0], reason: "r", savingLines: 100 - i, savingBytes: 10, refactor: { kind: "consolidate" as const, args: { files: fs, keep: fs[0] } } };
    });
    const occ = Array.from({ length: 8 }, (_, i) => ({ file: `wms/customers/fmi/products/o${i}.json`, path: ["layers", 0] as (string | number)[] }));
    const report: DuplicatesDto = {
      indexing: false, files, limit: 100, totals: { files: 60, blocks: 1, variants: 0 }, variants: [],
      blocks: [{ hash: "abcdef123456", text: "{}", lines: 5, occurrences: occ, more: 3, allOccurrences: [...occ, ...[8, 9, 10].map((i) => ({ file: `wms/customers/fmi/products/o${i}.json`, path: ["layers", 0] as (string | number)[] }))], savingLines: 5, savingBytes: 50 }],
    };
    apiMock.mockResolvedValue(report);
    render(<RefactorHost><DuplicatesView /></RefactorHost>);
    await act(async () => {});
    const sections = screen.getAllByRole("region");
    expect(sections[0].querySelectorAll("li.dup-item").length).toBe(25);
    expect(sections[0].textContent).toContain("25 of 60");
    expect(sections[0].querySelectorAll("button").length).toBeGreaterThanOrEqual(26); // Consolidate each + Show more
    await act(async () => { fireEvent.click(within(sections[0] as HTMLElement).getByRole("button", { name: "Show 25 more" })); });
    expect(sections[0].querySelectorAll("li.dup-item").length).toBe(50);
    expect(sections[0].textContent).toContain("50 of 60");
    await act(async () => { fireEvent.click(within(sections[0] as HTMLElement).getByRole("button", { name: "Show 10 more" })); });
    expect(sections[0].textContent).toContain("60 of 60");
    expect(within(sections[0] as HTMLElement).queryByRole("button", { name: /Show/ })).toBeNull();
    // occurrences: five, then "+6 more" (3 listed behind the button, 3 the server left out)
    expect(sections[1].querySelectorAll(".dup-item ul li a").length).toBe(5);
    await act(async () => { fireEvent.click(within(sections[1] as HTMLElement).getByRole("button", { name: "+6 more" })); });
    expect(sections[1].querySelectorAll(".dup-item ul li a").length).toBe(8);
    expect(sections[1].textContent).toContain("+3 more not listed");
    expect(sections[1].textContent).toContain("11 occurrences");
    // extract-include still gets every occurrence
    postMock.mockResolvedValueOnce({ status: 422, body: { error: "refused", reason: "x" } });
    await act(async () => { fireEvent.click(button("Extract to include…")); });
    const req = postMock.mock.calls.at(-1)![1] as RefactorRequest;
    expect((req.args as { occurrences: unknown[] }).occurrences.length).toBe(11);
  });

  it("show more refetches with a larger limit when the sent entries run out", async () => {
    const mk = (n: number): DuplicatesDto => ({
      indexing: false, limit: n, totals: { files: 0, blocks: 130, variants: 0 }, files: [], variants: [],
      blocks: Array.from({ length: n }, (_, i) => ({ hash: `h${String(i).padStart(10, "0")}`, text: "{}", lines: 3, occurrences: [{ file: "wms/customers/fmi/products/a.json", path: ["layers", i] }], savingLines: 1000 - i, savingBytes: 1 })),
    });
    apiMock.mockImplementation(async (url: string) => mk(url.includes("limit=200") ? 130 : 100));
    render(<RefactorHost><DuplicatesView /></RefactorHost>);
    await act(async () => {});
    expect(apiMock).toHaveBeenLastCalledWith("/api/duplicates?limit=100");
    const sec = () => screen.getAllByRole("region")[1] as HTMLElement;
    for (let k = 0; k < 3; k++) await act(async () => { fireEvent.click(within(sec()).getByRole("button", { name: /Show \d+ more/ })); });
    expect(sec().textContent).toContain("100 of 130");
    expect(apiMock).toHaveBeenCalledTimes(1);
    await act(async () => { fireEvent.click(within(sec()).getByRole("button", { name: "Show 25 more" })); });
    expect(apiMock).toHaveBeenLastCalledWith("/api/duplicates?limit=200");
    expect(sec().textContent).toContain("125 of 130");
    await act(async () => { fireEvent.click(within(sec()).getByRole("button", { name: "Show 5 more" })); });
    expect(sec().textContent).toContain("130 of 130");
    expect(within(sec()).queryByRole("button", { name: /Show/ })).toBeNull();
  });

  it("report sections ranked", async () => {
    const report: DuplicatesDto = {
      indexing: false,
      files: [
        { files: [INC, "wms/customers/fmi/layers/inc2.json"], bytes: 40, keep: INC, reason: "most used", savingLines: 3, savingBytes: 40, refactor: { kind: "consolidate", args: { files: [INC, "wms/customers/fmi/layers/inc2.json"], keep: INC } } },
        { files: ["wms/resources/x.json", "wms/resources/y.json"], bytes: 900, keep: "wms/resources/x.json", reason: "shorter name", savingLines: 30, savingBytes: 900, refactor: { kind: "consolidate", args: { files: ["wms/resources/x.json", "wms/resources/y.json"], keep: "wms/resources/x.json" } } },
      ],
      blocks: [
        { hash: "abcdef123456", text: '{ "isobands": [] }', lines: 5, occurrences: [{ file: P, path: ["layers", 1] }, { file: Q, path: ["layers", 1] }], savingLines: 5, savingBytes: 50 },
        { hash: "ffff00001111", text: '{ "a": 1 }', lines: 9, occurrences: [{ file: P, path: ["layers", 2] }], existingInclude: INC, savingLines: 8, savingBytes: 80 },
      ],
      variants: [
        { products: [P, Q], differing: [{ path: ["title"], values: { [P]: "A", [Q]: "B" } }], addsQids: 0, blockers: [], savingLines: 40, savingBytes: 1000, refactor: merge },
        { products: [P, "wms/customers/fmi/products/c.json"], differing: [], addsQids: 0, blockers: ["c.json has no title"], savingLines: 50, savingBytes: 1200 },
        { products: [Q, "wms/customers/fmi/products/d.json"], differing: [{ path: ["layers", 0, "parameter"], values: {} }], addsQids: 2, blockers: [], savingLines: 20, savingBytes: 500, refactor: { kind: "merge-variants", args: { products: [Q, "wms/customers/fmi/products/d.json"] } } },
      ],
      totals: { files: 2, blocks: 2, variants: 3 },
      limit: 100,
    };
    apiMock.mockResolvedValue(report);
    render(<RefactorHost><DuplicatesView /></RefactorHost>);
    await act(async () => {});
    const sections = screen.getAllByRole("region");
    expect(sections.map((s) => s.getAttribute("aria-label"))).toEqual(["Duplicate files", "Repeated blocks", "Variant groups"]);
    const savings = (i: number) => [...sections[i].querySelectorAll(".saving")].map((e) => e.textContent);
    expect(savings(0)).toEqual(["saves 30 lines (900 bytes)", "saves 3 lines (40 bytes)"]);
    expect(savings(1)).toEqual(["saves 8 lines (80 bytes)", "saves 5 lines (50 bytes)"]);
    expect(savings(2)).toEqual(["saves 50 lines (1200 bytes)", "saves 40 lines (1000 bytes)", "saves 20 lines (500 bytes)"]);
    // Each item has its action; a blocked variant group shows why and has none.
    expect(sections[0].querySelectorAll("button").length).toBe(2);
    expect(screen.getByText(/c\.json has no title/)).toBeTruthy();
    const items = sections[2].querySelectorAll("li.dup-item");
    expect(items[0].querySelector("button")).toBeNull();
    expect(items[1].querySelector("button")?.textContent).toBe("Merge into variants…");
    expect(items[2].textContent).toMatch(/adds 2 qids/);
    // A repeated block: extract with a file name (default offered), or use the existing include.
    const name = screen.getByRole("textbox", { name: /New include file/ }) as HTMLInputElement;
    expect(name.value).toMatch(/^wms\/customers\/fmi\/layers\/.+\.json$/);
    fireEvent.change(name, { target: { value: "wms/customers/fmi/layers/bands.json" } });
    postMock.mockResolvedValueOnce({ status: 422, body: { error: "refused", reason: "wms/customers/fmi/layers/bands.json already exists" } });
    await act(async () => { fireEvent.click(button("Extract to include…")); });
    expect(postMock).toHaveBeenCalledWith("/api/refactor/preview", { kind: "extract-include", args: { occurrences: report.blocks[0].occurrences, newFile: "wms/customers/fmi/layers/bands.json" } });
    expect(screen.getByText("wms/customers/fmi/layers/bands.json already exists")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Apply" })).toBeNull();
    fireEvent.click(button("Close"));
    // The group that needs added qids: the dialog says the proof will likely fail.
    postMock.mockResolvedValueOnce({ status: 200, body: { ...preview(false), kind: "merge-variants" } });
    await act(async () => { fireEvent.click(items[2].querySelector("button")!); });
    expect(screen.getByText(/proof will likely fail/)).toBeTruthy();
    expect(button("Apply").disabled).toBe(true);
    // A change (e.g. the applied refactoring) asks for the report again.
    const calls = apiMock.mock.calls.length;
    await act(async () => { publishServerEvent({ type: "changed", files: [P] }); });
    expect(apiMock.mock.calls.length).toBe(calls + 1);
    await act(async () => { publishServerEvent({ type: "reconnected" }); });
    expect(apiMock.mock.calls.length).toBe(calls + 2);
  });

  it("dialog shows diff and proof, apply disabled on failure", async () => {
    postMock.mockResolvedValueOnce({ status: 200, body: preview(false) });
    render(<RefactorDialog request={useInc} onClose={() => {}} />);
    await act(async () => {});
    expect(screen.getByText("Use inc.json in a.json")).toBeTruthy();
    expect(screen.getByLabelText(`Diff of ${P}`)).toBeTruthy();
    expect(screen.getByLabelText(`Diff of ${INC}`).textContent).toMatch(/new file/);
    expect(screen.getByText(/"json:inc"/)).toBeTruthy();
    expect(screen.getByText(/Temperature → Temp/)).toBeTruthy();
    expect(button("Apply").disabled).toBe(true);
    cleanup();
    postMock.mockResolvedValueOnce({ status: 200, body: preview(true) });
    render(<RefactorDialog request={useInc} onClose={() => {}} />);
    await act(async () => {});
    expect(screen.getByText(/✓ 7 products and variants identical/)).toBeTruthy();
    expect(button("Apply").disabled).toBe(false);
  });

  it("retries while the analysis is updating", async () => {
    vi.useFakeTimers();
    try {
      postMock.mockResolvedValueOnce({ status: 503, body: { error: "analysis-updating", reason: "wait" } })
        .mockResolvedValueOnce({ status: 200, body: preview(true) });
      render(<RefactorDialog request={useInc} onClose={() => {}} />);
      await act(async () => {});
      expect(screen.getByText(/Analysing the checkout… retrying/)).toBeTruthy();
      await act(async () => { await vi.advanceTimersByTimeAsync(5000); });
      expect(postMock).toHaveBeenCalledTimes(2);
      expect(screen.getByText(/✓ 7 products and variants identical/)).toBeTruthy();
    } finally { vi.useRealTimers(); }
  });

  it("server check result and undo offer", async () => {
    postMock.mockResolvedValueOnce({ status: 200, body: preview(true) });
    render(<RefactorDialog request={useInc} onClose={() => {}} />);
    await act(async () => {});
    postMock.mockResolvedValueOnce({ status: 200, body: { files: [{ file: P, hash: "h2" }], undoId: "u7", serverCheck: { status: "pending" } } });
    await act(async () => { fireEvent.click(button("Apply")); });
    expect(postMock).toHaveBeenCalledWith("/api/refactor/apply", { planId: "plan1" });
    expect(screen.getByText(/Checking against the SmartMet Server/)).toBeTruthy();
    await act(async () => {
      publishServerEvent({ type: "refactor-check", planId: "other", ok: true, checked: 1, total: 1, truncated: false, waited: "changed", differences: [] });
    });
    expect(screen.getByText(/Checking against the SmartMet Server/)).toBeTruthy();
    await act(async () => {
      publishServerEvent({ type: "refactor-check", planId: "plan1", ok: false, checked: 3, total: 3, truncated: false, waited: "changed",
        differences: [{ layer: "fmi:a", what: "stage4", detail: "isobands differ" }] });
    });
    expect(screen.getByText(/isobands differ/)).toBeTruthy();
    postMock.mockResolvedValueOnce({ status: 200, body: { files: [{ file: P, hash: "h1" }], undoId: "" } });
    await act(async () => { fireEvent.click(button("Undo")); });
    expect(postMock).toHaveBeenLastCalledWith("/api/undo", { id: "u7" });
    expect(screen.getByText(/Undone/)).toBeTruthy();
  });

  it("server check skipped and ok", async () => {
    postMock.mockResolvedValueOnce({ status: 200, body: preview(true) });
    render(<RefactorDialog request={useInc} onClose={() => {}} />);
    await act(async () => {});
    postMock.mockResolvedValueOnce({ status: 200, body: { files: [{ file: P, hash: "h2" }], undoId: "u7", serverCheck: { status: "pending" } } });
    await act(async () => { fireEvent.click(button("Apply")); });
    await act(async () => {
      publishServerEvent({ type: "refactor-check", planId: "plan1", ok: true, checked: 3, total: 3, truncated: false, waited: "changed", differences: [] });
    });
    expect(screen.getByText(/✓ The SmartMet Server publishes 3 layers identically/)).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Undo" })).toBeNull();
    cleanup();
    postMock.mockResolvedValueOnce({ status: 200, body: preview(true) });
    render(<RefactorDialog request={useInc} onClose={() => {}} />);
    await act(async () => {});
    postMock.mockResolvedValueOnce({ status: 200, body: { files: [{ file: P, hash: "h2" }], undoId: "u7", serverCheck: { status: "skipped", reason: "no SmartMet Server is running" } } });
    await act(async () => { fireEvent.click(button("Apply")); });
    expect(screen.getByText(/Server check skipped: no SmartMet Server is running/)).toBeTruthy();
  });

  it("apply conflict offers a new preview", async () => {
    postMock.mockResolvedValueOnce({ status: 200, body: preview(true) });
    render(<RefactorDialog request={useInc} onClose={() => {}} />);
    await act(async () => {});
    postMock.mockResolvedValueOnce({ status: 409, body: { error: "conflict", file: P, currentHash: "zz" } });
    await act(async () => { fireEvent.click(button("Apply")); });
    expect(screen.getByText(new RegExp(`${P} changed since the preview`))).toBeTruthy();
    postMock.mockResolvedValueOnce({ status: 200, body: preview(true) });
    await act(async () => { fireEvent.click(button("Preview again")); });
    expect(postMock).toHaveBeenLastCalledWith("/api/refactor/preview", useInc);
    expect(button("Apply").disabled).toBe(false);
  });

  it("commit this refactoring preselects files", async () => {
    postMock.mockResolvedValueOnce({ status: 200, body: preview(true) });
    const onClose = vi.fn();
    render(<RefactorDialog request={useInc} onClose={onClose} />);
    await act(async () => {});
    postMock.mockResolvedValueOnce({ status: 200, body: { files: [{ file: P, hash: "h2" }, { file: INC, hash: "h3" }], undoId: "u7", serverCheck: { status: "skipped", reason: "x" } } });
    await act(async () => { fireEvent.click(button("Apply")); });
    fireEvent.click(button("Commit this refactoring"));
    expect(onClose).toHaveBeenCalled();
    const route = parseRoute(window.location.hash);
    expect(route).toEqual({ view: "git", files: [P, INC], title: "Use inc.json in a.json" });
    expect(formatRoute(route)).toBe(window.location.hash);
    cleanup();
    render(<GitPanel git={feature} onGit={() => {}} preset={{ files: [P, INC], title: "Use inc.json in a.json" }} />);
    await act(async () => {});
    const boxes = screen.getAllByRole("checkbox", { name: /^Include / }) as HTMLInputElement[];
    expect(boxes.map((b) => b.checked)).toEqual([true, true, false]);
    expect((screen.getByRole("textbox", { name: "Commit message" }) as HTMLTextAreaElement).value).toBe("[ABC-12] Use inc.json in a.json");
    fireEvent.click(boxes[2]);
    expect(boxes[2].checked).toBe(true);
  });

  it("commit this refactoring waits for the server check", async () => {
    postMock.mockResolvedValueOnce({ status: 200, body: preview(true) });
    render(<RefactorDialog request={useInc} onClose={() => {}} />);
    await act(async () => {});
    postMock.mockResolvedValueOnce({ status: 200, body: { files: [{ file: P, hash: "h2" }], undoId: "u7", serverCheck: { status: "pending" } } });
    await act(async () => { fireEvent.click(button("Apply")); });
    expect(button("Commit this refactoring").disabled).toBe(true);
    await act(async () => {
      publishServerEvent({ type: "refactor-check", planId: "plan1", ok: true, checked: 2, total: 2, truncated: false, waited: "changed", differences: [] });
    });
    expect(button("Commit this refactoring").disabled).toBe(false);
  });

  it("a large refactoring hands its files over in the page", async () => {
    const many = Array.from({ length: 60 }, (_, i) => `wms/customers/fmi/products/p${i}.json`);
    postMock.mockResolvedValueOnce({ status: 200, body: { ...preview(true), diff: many.map((file) => ({ file, old: "{}", new: "{ }" })) } });
    render(<RefactorDialog request={useInc} onClose={() => {}} />);
    await act(async () => {});
    postMock.mockResolvedValueOnce({ status: 200, body: { files: [], undoId: "u7", serverCheck: { status: "skipped", reason: "x" } } });
    await act(async () => { fireEvent.click(button("Apply")); });
    fireEvent.click(button("Commit this refactoring"));
    const route = parseRoute(window.location.hash);
    expect(route.view === "git" && route.files === undefined && route.handoff !== undefined).toBe(true);
    if (route.view === "git" && route.handoff !== undefined) expect(stashedFiles(route.handoff)).toEqual(many);
  });

  it("refactoring disabled: the report and suggestions say why and offer no actions", async () => {
    const why = "Refactoring is disabled: the checkout contains symlinks (wms/customers/b/layers), which the equivalence proof does not model.";
    const report: DuplicatesDto = {
      indexing: false, refactorDisabled: why,
      files: [{ files: [INC, "wms/customers/fmi/layers/inc2.json"], bytes: 40, keep: INC, reason: "most used", savingLines: 3, savingBytes: 40, refactor: { kind: "consolidate", args: { files: [INC, "wms/customers/fmi/layers/inc2.json"], keep: INC } } }],
      blocks: [
        { hash: "abcdef123456", text: "{}", lines: 5, occurrences: [{ file: P, path: ["layers", 1] }, { file: Q, path: ["layers", 1] }], savingLines: 5, savingBytes: 50 },
        { hash: "ffff00001111", text: "{}", lines: 9, occurrences: [{ file: P, path: ["layers", 2] }], existingInclude: INC, savingLines: 8, savingBytes: 80 },
      ],
      variants: [{ products: [P, Q], differing: [], addsQids: 0, blockers: [], savingLines: 40, savingBytes: 1000, refactor: merge }],
      totals: { files: 1, blocks: 1, variants: 1 },
      limit: 100,
    };
    apiMock.mockResolvedValue(report);
    render(<RefactorHost><DuplicatesView /></RefactorHost>);
    await act(async () => {});
    expect(screen.getByRole("alert").textContent).toBe(why);
    for (const name of [/Consolidate/, /Extract to include/, /Use include/, /Merge into variants/]) expect(screen.queryByRole("button", { name })).toBeNull();
    cleanup();
    apiMock.mockResolvedValue({ ...suggestions, refactorDisabled: why });
    render(<RefactorHost><Suggestions product={P} change={{ seq: 0 }} /></RefactorHost>);
    await act(async () => {});
    expect(screen.getByText(/This block equals inc\.json/)).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Preview…" })).toBeNull();
    expect(screen.getByText(why)).toBeTruthy();
  });
});
