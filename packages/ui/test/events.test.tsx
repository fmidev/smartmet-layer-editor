import { act, cleanup, render, screen } from "@testing-library/react";
import type { GitStatusDto, StatusDto, TreeDto } from "@smartmet-layer-editor/server/dto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { events } from "../src/api";

class FakeES {
  static last: FakeES;
  static CLOSED = 2;
  readyState = 0;
  closed = false;
  onopen?: () => void; onerror?: () => void; onmessage?: (m: { data: string }) => void;
  constructor(public url: string) { FakeES.last = this; }
  close() { this.closed = true; }
}

beforeEach(() => { vi.stubGlobal("EventSource", FakeES); sessionStorage.setItem("smartmet-layer-editor.token", "t k"); });
afterEach(() => { cleanup(); vi.unstubAllGlobals(); sessionStorage.clear(); vi.resetModules(); });

describe("events", () => {
  it("uses ?token=, reports state, parses messages and closes on cleanup", () => {
    const got: unknown[] = []; const states: string[] = [];
    const stop = events((e) => got.push(e), (c) => states.push(c));
    const es = FakeES.last;
    expect(es.url).toBe("/api/events?token=t%20k");
    es.onopen!(); es.readyState = 0; es.onerror!(); es.readyState = 2; es.onerror!();
    es.onmessage!({ data: JSON.stringify({ type: "changed", files: ["a"] }) });
    es.onmessage!({ data: "not json" });
    expect(states).toEqual(["open", "reconnecting", "closed"]);
    expect(got).toEqual([{ type: "changed", files: ["a"] }]);
    stop();
    expect(es.closed).toBe(true);
  });
});

describe("App resync", () => {
  const status = (state: "building" | "ready"): StatusDto => ({ checkout: "/co", roots: [], index: { state, done: 1, total: 2 }, smartmet: { mode: "off", state: "off" } });
  const tree: TreeDto = { checkout: "/co", roots: [] };

  async function setup() {
    vi.resetModules();
    const calls: string[] = [];
    let statusState: "building" | "ready" = "building";
    const pending: { path: string; resolve: (v: unknown) => void }[] = [];
    vi.doMock("../src/api", async (orig) => ({
      ...(await orig<typeof import("../src/api")>()),
      api: vi.fn((path: string) => { calls.push(path); return Promise.resolve(path === "/api/status" ? status(statusState) : tree); }),
    }));
    const { App } = await import("../src/App");
    render(<App />);
    await act(async () => {});
    return { calls, setReady: () => { statusState = "ready"; }, pending };
  }

  it("refetches status and tree after a reconnect, with both notice texts", async () => {
    const { calls, setReady } = await setup();
    expect(screen.getByText("Indexing 1 / 2")).toBeTruthy();
    const es = FakeES.last;
    calls.length = 0;
    act(() => { es.readyState = 0; es.onerror!(); });
    expect(screen.getByText("Connection lost: reconnecting…")).toBeTruthy();
    setReady();
    await act(async () => { es.onopen!(); });
    expect(calls.sort()).toEqual(["/api/git/status", "/api/status", "/api/tree"]);
    expect(screen.getByText("Index ready")).toBeTruthy();
    expect(screen.queryByText(/Connection lost/)).toBeNull();
    act(() => { es.readyState = 2; es.onerror!(); });
    expect(screen.getByText("Connection lost: reload the page")).toBeTruthy();
  });

  it("an index event before the first status refetches status", async () => {
    vi.resetModules();
    let resolveStatus!: (s: StatusDto) => void;
    const api = vi.fn((path: string) => path === "/api/status" ? new Promise<StatusDto>((r) => { resolveStatus = r; }) : Promise.resolve(tree));
    vi.doMock("../src/api", async (orig) => ({ ...(await orig<typeof import("../src/api")>()), api }));
    const { App } = await import("../src/App");
    render(<App />);
    await act(async () => {});
    await act(async () => { FakeES.last.onmessage!({ data: JSON.stringify({ type: "index", state: "ready", done: 2, total: 2 }) }); });
    expect(api.mock.calls.filter((c) => c[0] === "/api/status").length).toBe(2);
    await act(async () => { resolveStatus(status("ready")); });
    expect(screen.getByText("Index ready")).toBeTruthy();
  });

  it("an older tree response never overwrites a newer one", async () => {
    vi.resetModules();
    const resolvers: ((t: TreeDto) => void)[] = [];
    const api = vi.fn((path: string) => path === "/api/status" ? Promise.resolve(status("ready"))
      : path === "/api/history" ? Promise.resolve({ undo: [], redo: [] }) : path === "/api/git/status" ? Promise.reject(new Error("no git"))
      : new Promise<TreeDto>((r) => resolvers.push(r)));
    vi.doMock("../src/api", async (orig) => ({ ...(await orig<typeof import("../src/api")>()), api }));
    const { App } = await import("../src/App");
    render(<App />);
    await act(async () => {});
    await act(async () => { FakeES.last.onmessage!({ data: JSON.stringify({ type: "changed", files: ["x"] }) }); });
    expect(resolvers.length).toBe(2);
    const t = (name: string): TreeDto => ({ checkout: "/co", roots: [{ root: "wms", resources: [], customers: [{ name, products: [], layerFiles: [] }] }] });
    await act(async () => { resolvers[1](t("newer")); });
    await act(async () => { resolvers[0](t("older")); });
    expect(document.querySelector(".home")!.textContent).toContain("Roots1Products0");
    expect(screen.queryByText("older")).toBeNull();
    expect(screen.getByText("newer")).toBeTruthy();
  });

  it("a history event (the branch changed) shows its reason and reloads the history", async () => {
    const { calls } = await setup();
    const before = calls.filter((c) => c === "/api/history").length;
    await act(async () => { FakeES.last.onmessage!({ data: JSON.stringify({ type: "history", reason: "The branch changed from main to feature/A1-1: the undo history was cleared." }) }); });
    expect(screen.getByText(/the undo history was cleared/)).toBeTruthy();
    expect(calls.filter((c) => c === "/api/history").length).toBe(before + 1);
  });

  it("the git event updates the branch in the status bar", async () => {
    await setup();
    expect(document.querySelector(".git-branch")).toBeNull(); // the mocked git status is not a repository
    const git: GitStatusDto = { isRepo: true, branch: "main", defaultBranch: "main", onDefault: true, changed: [], otherChanges: 0 };
    await act(async () => { FakeES.last.onmessage!({ data: JSON.stringify({ type: "git", status: git }) }); });
    expect(document.querySelector(".git-branch.on-default")!.textContent).toBe("main (editing on main)");
    await act(async () => { FakeES.last.onmessage!({ data: JSON.stringify({ type: "git", status: { ...git, branch: "feature/A1-1", onDefault: false, ticket: "A1-1" } }) }); });
    expect(document.querySelector(".git-branch")!.textContent).toBe("feature/A1-1");
    expect(document.querySelector(".on-default")).toBeNull();
  });

  it("the product view shows the editing-on-main banner from the git status", async () => {
    vi.resetModules();
    window.location.hash = "#/product/" + encodeURIComponent("wms/customers/c/products/p.json");
    const git: GitStatusDto = { isRepo: true, branch: "main", defaultBranch: "main", onDefault: true, changed: [], otherChanges: 0 };
    const api = vi.fn((path: string) => path === "/api/status" ? Promise.resolve(status("ready")) : path === "/api/tree" ? Promise.resolve(tree)
      : path === "/api/git/status" ? Promise.resolve(git) : new Promise(() => {})); // the product stays loading
    vi.doMock("../src/api", async (orig) => ({ ...(await orig<typeof import("../src/api")>()), api }));
    const { App } = await import("../src/App");
    render(<App />);
    await act(async () => {});
    const banner = document.querySelector(".view-col .git-banner")!;
    expect(banner.textContent).toContain("You are editing on main. Start a change to work on a feature branch.");
    expect(document.querySelector(".view-col")!.textContent).toContain("Loading…"); // the product view below it
    await act(async () => { FakeES.last.onmessage!({ data: JSON.stringify({ type: "git", status: { ...git, branch: "feature/A1-1", onDefault: false } }) }); });
    expect(document.querySelector(".git-banner")).toBeNull();
    window.location.hash = "";
  });

  it("a load error is cleared when a later load succeeds", async () => {
    vi.resetModules();
    let failTree = true;
    const api = vi.fn((path: string) => path === "/api/status" ? Promise.resolve(status("ready"))
      : failTree ? Promise.reject(new Error("Request failed (500)")) : Promise.resolve(tree));
    vi.doMock("../src/api", async (orig) => ({ ...(await orig<typeof import("../src/api")>()), api }));
    const { App } = await import("../src/App");
    render(<App />);
    await act(async () => {});
    expect(screen.getByRole("alert").textContent).toBe("Request failed (500)");
    failTree = false;
    await act(async () => { FakeES.last.onmessage!({ data: JSON.stringify({ type: "changed", files: ["x"] }) }); });
    expect(screen.queryByRole("alert")).toBeNull();
    expect(document.querySelector(".home")).toBeTruthy();
  });

  it("index events carry builtAt; a failed build is shown", async () => {
    await setup();
    await act(async () => { FakeES.last.onmessage!({ data: JSON.stringify({ type: "index", state: "failed", done: 1, total: 2 }) }); });
    expect(screen.getByText("Index failed; see the server log")).toBeTruthy();
    expect((screen.getByRole("searchbox") as HTMLInputElement).disabled).toBe(true);
    await act(async () => { FakeES.last.onmessage!({ data: JSON.stringify({ type: "index", state: "ready", done: 2, total: 2, builtAt: "2026-11-07T10:00:00.000Z" }) }); });
    expect(screen.getByText("Index ready")).toBeTruthy();
    expect((screen.getByRole("searchbox") as HTMLInputElement).disabled).toBe(false);
  });
});
