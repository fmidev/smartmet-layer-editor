import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import type { GitDiffDto, GitStatusDto, LintResultDto } from "@smartmet-layer-editor/server/dto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { formatRoute } from "../src/route";

const apiMock = vi.fn();
const postMock = vi.fn();
vi.mock("../src/api", async (orig) => ({
  ...(await orig<typeof import("../src/api")>()),
  api: (...a: unknown[]) => apiMock(...a),
  post: (...a: unknown[]) => postMock(...a),
}));
const { GitPanel, GitBanner } = await import("../src/components/GitPanel");
const { StatusBar } = await import("../src/components/StatusBar");

const A = "wms/customers/c/products/a.json", B = "wms/customers/c/layers/b.svg";
const onMain: GitStatusDto = { isRepo: true, branch: "main", defaultBranch: "main", onDefault: true, ahead: 0, behind: 0, changed: [], otherChanges: 0, remote: { name: "origin", webUrl: "https://github.com/fmi/wms-conf" } };
const feature: GitStatusDto = { isRepo: true, branch: "feature/ABC-12", defaultBranch: "main", onDefault: false, ahead: 0, behind: 0, ticket: "ABC-12",
  changed: [{ file: A, status: "modified", staged: false }, { file: B, status: "untracked", staged: false }], otherChanges: 1, remote: { name: "origin", webUrl: "https://github.com/fmi/wms-conf" } };
const clean: LintResultDto = { tools: [{ name: "eslint", available: true, ran: true }, { name: "vnu", available: true, ran: true }], problems: [] };

const refreshed: GitStatusDto = { ...feature, ahead: 1, changed: [] };
beforeEach(() => {
  apiMock.mockReset(); postMock.mockReset();
  apiMock.mockImplementation((path: string) => Promise.resolve(path === "/api/git/status" ? refreshed : undefined));
});
afterEach(() => { cleanup(); window.location.hash = ""; });

const show = async (git: GitStatusDto, onGit = vi.fn()) => {
  const view = render(<GitPanel git={git} onGit={onGit} />);
  await act(async () => {});
  return { view, onGit };
};
const button = (name: string | RegExp) => screen.getByRole("button", { name }) as HTMLButtonElement;
const textbox = (name: string | RegExp) => screen.getByRole("textbox", { name }) as HTMLInputElement;

describe("git", () => {
  it("banner on main", async () => {
    render(<GitBanner git={onMain} />);
    expect(screen.getByText(/You are editing on main\. Start a change to work on a feature branch\./)).toBeTruthy();
    fireEvent.click(button("Start a change"));
    expect(window.location.hash).toBe("#/git");
    cleanup();
    const { container } = render(<GitBanner git={feature} />);
    expect(container.textContent).toBe("");
    cleanup();
    // The status bar: the branch, red with "editing on main" on the default branch.
    render(<StatusBar status={undefined} connection="open" git={onMain} />);
    const b = screen.getByText(/editing on main/);
    expect(b.closest(".git-branch")?.className).toMatch(/on-default/);
    cleanup();
    render(<StatusBar status={undefined} connection="open" git={feature} />);
    expect(screen.getByText("feature/ABC-12")).toBeTruthy();
    expect(screen.queryByText(/editing on main/)).toBeNull();
  });

  it("start change validates ticket", async () => {
    const { onGit } = await show(onMain);
    expect(screen.getByText("main")).toBeTruthy();
    expect(screen.getByRole("link", { name: "https://github.com/fmi/wms-conf" }).getAttribute("rel")).toBe("noopener noreferrer");
    const start = button("Start");
    fireEvent.change(textbox("Ticket"), { target: { value: "abc-1" } });
    expect(start.disabled).toBe(true);
    expect(screen.getByText(/Ticket like ABC-123/)).toBeTruthy();
    fireEvent.change(textbox("Ticket"), { target: { value: "ABC-12" } });
    expect(start.disabled).toBe(false);
    postMock.mockResolvedValueOnce({ status: 409, body: { error: "git", message: "error: Your local changes would be overwritten by checkout" } });
    await act(async () => { fireEvent.click(start); });
    expect(postMock).toHaveBeenCalledWith("/api/git/start", { ticket: "ABC-12" });
    expect(screen.getByText("error: Your local changes would be overwritten by checkout")).toBeTruthy();
    expect(onGit).not.toHaveBeenCalled();
    postMock.mockResolvedValueOnce({ status: 200, body: feature });
    await act(async () => { fireEvent.click(start); });
    expect(onGit).toHaveBeenCalledWith(feature);
  });

  it("changed files and diff", async () => {
    await show(feature);
    const boxes = screen.getAllByRole("checkbox", { name: /^Include / }) as HTMLInputElement[];
    expect(boxes.map((b) => b.checked)).toEqual([true, true]);
    expect(screen.getByText("M")).toBeTruthy();
    expect(screen.getByText("?")).toBeTruthy();
    expect(screen.getByText(/1 other change outside/)).toBeTruthy();
    const old = Array.from({ length: 20 }, (_, i) => `line ${i}`);
    const now = old.map((l, i) => (i === 10 ? "changed" : l));
    const diff: GitDiffDto = { file: A, old: old.join("\n"), new: now.join("\n") };
    apiMock.mockResolvedValueOnce(diff);
    await act(async () => { fireEvent.click(screen.getAllByRole("button", { name: "Diff" })[0]); });
    expect(apiMock).toHaveBeenCalledWith("/api/git/diff", { file: A });
    const rows = [...document.querySelectorAll("table.diff tbody tr")];
    // 3 context lines on each side of the change, skipped regions marked.
    expect(rows.filter((r) => r.className === "diff-same").length).toBe(6);
    expect(rows.filter((r) => r.className === "diff-change").length).toBe(1);
    expect(rows.filter((r) => r.className === "diff-skip").length).toBe(2);
    expect(screen.queryByText("line 2")).toBeNull();
    expect(screen.getAllByText("line 7").length).toBe(2); // both sides
    // A new file: all lines added, no phantom empty deletion.
    apiMock.mockResolvedValueOnce({ file: B, new: "<svg/>" } satisfies GitDiffDto);
    await act(async () => { fireEvent.click(screen.getAllByRole("button", { name: "Diff" })[1]); });
    const rows2 = [...document.querySelectorAll("table.diff tbody tr")];
    expect(rows2.map((r) => r.className)).toEqual(["diff-add"]);
  });

  it("commit only on a feature branch", async () => {
    await show({ ...onMain, changed: feature.changed });
    fireEvent.change(textbox("Commit message"), { target: { value: "x" } });
    expect(button("Commit").disabled).toBe(true);
    expect(screen.getByText(/start a change first/)).toBeTruthy();
  });

  it("commit prefilled message", async () => {
    const { onGit } = await show(feature);
    const msg = textbox("Commit message");
    expect(msg.value).toBe("[ABC-12] ");
    const commit = button("Commit");
    expect(commit.disabled).toBe(true);
    fireEvent.change(msg, { target: { value: "[ABC-12] Fix colours" } });
    expect(commit.disabled).toBe(false);
    // Unticking a file leaves it out of the commit.
    fireEvent.click(screen.getByRole("checkbox", { name: `Include ${B}` }));
    postMock.mockResolvedValueOnce({ status: 200, body: { commit: "abcdef1234567" } });
    await act(async () => { fireEvent.click(commit); });
    expect(postMock).toHaveBeenCalledWith("/api/git/commit", { files: [A], message: "[ABC-12] Fix colours" });
    expect(screen.getByText(/Committed abcdef1/)).toBeTruthy();
    expect(apiMock).toHaveBeenCalledWith("/api/git/status");
    expect(onGit).toHaveBeenCalledWith(refreshed); // without waiting for the SSE event
    expect(textbox("Commit message").value).toBe("[ABC-12] ");
  });

  it("lint blocks commit until override", async () => {
    await show(feature);
    const lint: LintResultDto = {
      tools: [{ name: "eslint", available: true, ran: true }, { name: "vnu", available: false, ran: false, reason: "java is not installed" }],
      problems: [{ file: A, line: 7, column: 3, severity: "error", rule: "no-dupe-keys", message: "Duplicate key 'a'", tool: "eslint" }],
    };
    apiMock.mockResolvedValueOnce(lint);
    await act(async () => { fireEvent.click(button("Lint changed files")); });
    expect(apiMock).toHaveBeenCalledWith("/api/lint/changed");
    expect(screen.getByRole("link", { name: /7:3/ }).getAttribute("href")).toBe(formatRoute({ view: "file", file: A, line: 7 }));
    expect(screen.getByText(/java is not installed/)).toBeTruthy();
    expect(screen.getByText(/SVG files need "Commit anyway/)).toBeTruthy();
    expect(screen.getByText(/resources\/ is not linted/)).toBeTruthy();
    fireEvent.change(textbox("Commit message"), { target: { value: "[ABC-12] x" } });
    const commit = button("Commit");
    expect(commit.disabled).toBe(true);
    const anyway = screen.getByRole("checkbox", { name: /Commit anyway \(linter problems\)/ });
    fireEvent.click(anyway);
    expect(commit.disabled).toBe(false);
    postMock.mockResolvedValueOnce({ status: 200, body: { commit: "1234567abc" } });
    await act(async () => { fireEvent.click(commit); });
    expect(postMock).toHaveBeenCalledWith("/api/git/commit", { files: [A, B], message: "[ABC-12] x", overrideLint: true });
  });

  it("a stale override is not sent", async () => {
    await show(feature);
    const lint: LintResultDto = { tools: clean.tools, problems: [{ file: A, line: 1, severity: "error", message: "Bad", tool: "eslint" }] };
    apiMock.mockResolvedValueOnce(lint);
    await act(async () => { fireEvent.click(button("Lint changed files")); });
    fireEvent.change(textbox("Commit message"), { target: { value: "[ABC-12] x" } });
    fireEvent.click(screen.getByRole("checkbox", { name: /Commit anyway/ }));
    expect(button("Commit").disabled).toBe(false);
    // Leaving out the file with the problem: nothing blocks, and the override is not sent.
    fireEvent.click(screen.getByRole("checkbox", { name: `Include ${A}` }));
    expect(screen.queryByRole("checkbox", { name: /Commit anyway/ })).toBeNull();
    postMock.mockResolvedValueOnce({ status: 200, body: { commit: "1111111aaa" } });
    await act(async () => { fireEvent.click(button("Commit")); });
    expect(postMock).toHaveBeenLastCalledWith("/api/git/commit", { files: [B], message: "[ABC-12] x" });
    // Ticking it back asks again; so does a new lint run.
    fireEvent.click(screen.getByRole("checkbox", { name: `Include ${A}` }));
    fireEvent.change(textbox("Commit message"), { target: { value: "[ABC-12] y" } });
    apiMock.mockResolvedValueOnce(lint);
    await act(async () => { fireEvent.click(button("Lint changed files")); });
    expect((screen.getByRole("checkbox", { name: /Commit anyway/ }) as HTMLInputElement).checked).toBe(false);
    fireEvent.click(screen.getByRole("checkbox", { name: /Commit anyway/ }));
    apiMock.mockResolvedValueOnce(lint);
    await act(async () => { fireEvent.click(button("Lint changed files")); });
    expect((screen.getByRole("checkbox", { name: /Commit anyway/ }) as HTMLInputElement).checked).toBe(false);
    expect(button("Commit").disabled).toBe(true);
  });

  it("server-side lint refusal (422) shows the problems and asks for the override", async () => {
    await show(feature);
    fireEvent.change(textbox("Commit message"), { target: { value: "[ABC-12] x" } });
    const lint: LintResultDto = { tools: clean.tools, problems: [{ file: B, line: 2, severity: "error", message: "Bad SVG", tool: "vnu" }] };
    postMock.mockResolvedValueOnce({ status: 422, body: { error: "lint", lint } });
    await act(async () => { fireEvent.click(button("Commit")); });
    expect(screen.getByText("Bad SVG")).toBeTruthy();
    expect(button("Commit").disabled).toBe(true);
    postMock.mockResolvedValueOnce({ status: 409, body: { error: "changed-since-lint", message: "Files changed while they were linted; lint and commit again", files: [A] } });
    fireEvent.click(screen.getByRole("checkbox", { name: /Commit anyway/ }));
    await act(async () => { fireEvent.click(button("Commit")); });
    expect(screen.getByText(/Files changed while they were linted/)).toBeTruthy();
  });

  it("create pull request pushes and opens the PR", async () => {
    await show({ ...feature, changed: [], ahead: 0 });
    expect(button("Create pull request").disabled).toBe(true);
    cleanup();
    const { onGit } = await show({ ...feature, changed: [], ahead: 2 });
    expect(button("Create pull request").disabled).toBe(true); // the title is only the prefix
    fireEvent.change(textbox("Pull request title"), { target: { value: "[ABC-12] New colours" } });
    expect(button("Create pull request").disabled).toBe(false);
    postMock.mockResolvedValueOnce({ status: 409, body: { error: "git", message: "fatal: Authentication failed" } });
    await act(async () => { fireEvent.click(button("Create pull request")); });
    expect(screen.getByText(/fatal: Authentication failed/)).toBeTruthy();
    expect(postMock).toHaveBeenCalledTimes(1); // no PR without the push
    // gh unavailable: said so; the browser link is offered.
    const compare = "https://github.com/fmi/wms-conf/compare/main...feature/ABC-12?expand=1";
    postMock.mockResolvedValueOnce({ status: 200, body: { pushed: true, prUrl: compare } });
    postMock.mockResolvedValueOnce({ status: 409, body: { error: "gh-unavailable", prUrl: compare } });
    await act(async () => { fireEvent.click(button("Create pull request")); });
    expect(postMock.mock.calls.at(-2)).toEqual(["/api/git/push", {}]);
    expect(postMock.mock.calls.at(-1)).toEqual(["/api/git/pr", { title: "[ABC-12] New colours", body: "" }]);
    expect(onGit).toHaveBeenCalledWith(refreshed);
    expect(screen.queryByText(/fatal: Authentication failed/)).toBeNull();
    expect(screen.getByText(/gh is not installed or not logged in/)).toBeTruthy();
    const link = screen.getByRole("link", { name: "Open pull request" });
    expect(link.getAttribute("href")).toBe(compare);
    expect(link.getAttribute("target")).toBe("_blank");
    expect(link.getAttribute("rel")).toBe("noopener noreferrer");
    // with gh
    postMock.mockResolvedValueOnce({ status: 200, body: { pushed: true, prUrl: compare } });
    postMock.mockResolvedValueOnce({ status: 200, body: { prUrl: "https://github.com/fmi/wms-conf/pull/5" } });
    await act(async () => { fireEvent.click(button("Create pull request")); });
    expect(screen.getByRole("link", { name: "https://github.com/fmi/wms-conf/pull/5" }).getAttribute("target")).toBe("_blank");
    expect(postMock).not.toHaveBeenCalledWith("/api/git/push-default", expect.anything());
  });

  it("emergency push to the default branch needs the typed branch name", async () => {
    await show({ ...feature, changed: [], ahead: 1, defaultBranch: "main" });
    expect(screen.getByText(/Emergency only: push directly to main/)).toBeTruthy();
    fireEvent.click(button("Push directly to main…"));
    const dialog = screen.getByRole("alertdialog");
    expect(dialog.className).toContain("danger");
    expect(dialog.textContent).toContain("breaks the pull request policy");
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(screen.queryByRole("alertdialog")).toBeNull();
    fireEvent.click(button("Push directly to main…"));
    expect(button("Push to main now").disabled).toBe(true);
    fireEvent.change(screen.getByRole("textbox", { name: "Type main to confirm" }), { target: { value: "master" } });
    expect(button("Push to main now").disabled).toBe(true);
    fireEvent.change(screen.getByRole("textbox", { name: "Type main to confirm" }), { target: { value: "main" } });
    postMock.mockResolvedValueOnce({ status: 200, body: { pushed: true, branch: "main" } });
    await act(async () => { fireEvent.click(button("Push to main now")); });
    expect(postMock).toHaveBeenCalledWith("/api/git/push-default", { confirm: "main" });
    expect(screen.queryByRole("alertdialog")).toBeNull();
    expect(screen.getByText(/pushed directly to main WITHOUT review/)).toBeTruthy();
  });

  it("without required pull requests the push to the default branch is ordinary", async () => {
    await show({ ...feature, changed: [], ahead: 1, defaultBranch: "main", requirePullRequest: false });
    expect(screen.queryByText(/Emergency only/)).toBeNull();
    expect(screen.getByText(/Pull requests are not required in this project/)).toBeTruthy();
    fireEvent.click(button("Push to main…"));
    const dialog = screen.getByRole("alertdialog");
    expect(dialog.className).not.toContain("danger");
    expect(screen.queryByRole("textbox", { name: /to confirm/ })).toBeNull();
    postMock.mockResolvedValueOnce({ status: 200, body: { pushed: true, branch: "main" } });
    await act(async () => { fireEvent.click(button("Push to main")); });
    expect(postMock).toHaveBeenCalledWith("/api/git/push-default", { confirm: "main" });
    expect(screen.getByText("Pushed feature/ABC-12 to main.")).toBeTruthy();
    expect(button("Create pull request")).toBeTruthy(); // still offered
  });

  it("discard confirms", async () => {
    const { onGit } = await show(feature);
    fireEvent.click(screen.getAllByRole("button", { name: "Discard" })[0]);
    const dialog = screen.getByRole("alertdialog");
    expect(dialog.textContent).toContain(A);
    fireEvent.click(screen.getByRole("button", { name: "Keep" }));
    expect(screen.queryByRole("alertdialog")).toBeNull();
    expect(postMock).not.toHaveBeenCalled();
    fireEvent.click(screen.getAllByRole("button", { name: "Discard" })[0]);
    const after = { ...feature, changed: feature.changed.slice(1) };
    postMock.mockResolvedValueOnce({ status: 200, body: after });
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Discard changes" })); });
    expect(postMock).toHaveBeenCalledWith("/api/git/discard", { file: A, confirm: "discard" });
    expect(onGit).toHaveBeenCalledWith(after);
    expect(screen.queryByRole("alertdialog")).toBeNull();
  });

  it("discarding a renamed file says it can be undone", async () => {
    await show({ ...feature, changed: [{ file: A, status: "renamed", staged: true }] });
    fireEvent.click(button("Discard"));
    expect(screen.getByRole("alertdialog").textContent).toContain("Undo in the status bar brings it back");
  });
});
