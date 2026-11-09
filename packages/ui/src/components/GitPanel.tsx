// The git panel (spec §7.2): start a change on a feature branch, review and lint the changed files,
// commit the chosen ones, push and open a pull request. Git's own messages are shown verbatim.
import { useEffect, useRef, useState } from "react";
import type { GhUnavailableDto, GitChangeStatus, GitErrorDto, GitPrResponse, GitPushResponse, GitStatusDto, LintResultDto } from "@smartmet-layer-editor/server/dto";
import { api, post } from "../api";
import { formatRoute } from "../route";
import { ConfirmDialog } from "./ConfirmDialog";
import { DiffView } from "./DiffView";
import { LintList, lintBlocks } from "./LintList";

/** As the server's: the TICKET of a feature/<TICKET> branch. */
export const TICKET = /^[A-Z][A-Z0-9]{1,15}-\d{1,7}$/;

const LETTER: Record<GitChangeStatus, string> = { modified: "M", added: "A", deleted: "D", renamed: "R", untracked: "?" };

const errorText = (e: unknown) => (e instanceof Error ? e.message : String(e));

/** The message of a refused git request: git's output for a 409, the error for a 400. */
function refusal(status: number, body: unknown): string {
  const b = body as Partial<GitErrorDto> & { error?: string; reason?: string } | undefined;
  if (typeof b?.message === "string" && b.message !== "") return b.message;
  if (typeof b?.reason === "string") return b.reason;
  if (typeof b?.error === "string") return b.error;
  return `Request failed (${status})`;
}

const NewTab = ({ href, children }: { href: string; children: React.ReactNode }) => (
  <a href={href} target="_blank" rel="noopener noreferrer">{children}</a>
);

/** Shown above product and file views while the checkout is on its default branch. */
export function GitBanner({ git }: { git?: GitStatusDto }) {
  if (!git?.isRepo || !git.onDefault) return null;
  return (
    <div className="banner git-banner" role="note">
      You are editing on {git.branch ?? git.defaultBranch ?? "main"}. Start a change to work on a feature branch.{" "}
      <button onClick={() => { window.location.hash = formatRoute({ view: "git" }); }}>Start a change</button>
    </div>
  );
}

/** A handoff into the panel (e.g. "Commit this refactoring"): only `files` start ticked, `title` follows the [TICKET] prefix. */
export interface GitPreset { files?: string[]; title?: string }

export function GitPanel({ git, onGit, preset }: { git?: GitStatusDto; onGit: (s: GitStatusDto) => void; preset?: GitPreset }) {
  const [busy, setBusy] = useState<string>();
  const [ticket, setTicket] = useState("");
  const [startError, setStartError] = useState<string>();
  // Files whose tick differs from the default (all ticked, or with a preset only its files).
  const [flipped, setFlipped] = useState<Set<string>>(() => new Set());
  const presetFiles = preset?.files ? new Set(preset.files) : undefined;
  const ticked = (file: string) => flipped.has(file) !== (presetFiles ? presetFiles.has(file) : true);
  const suffix = preset?.title ?? "";
  const [diffFile, setDiffFile] = useState<string>();
  const [lint, setLint] = useState<LintResultDto>();
  const [lintError, setLintError] = useState<string>();
  const prefix = git?.ticket ? `[${git.ticket}] ` : "";
  const [message, setMessage] = useState(prefix + suffix);
  const shownPrefix = useRef(prefix);
  const [override, setOverride] = useState(false);
  const [commitNote, setCommitNote] = useState<{ ok: boolean; text: string; files?: string[] }>();
  const [pushError, setPushError] = useState<string>();
  const [pushed, setPushed] = useState<GitPushResponse>();
  const [title, setTitle] = useState("");
  const [pr, setPr] = useState<{ url?: string; note?: string; error?: string }>();
  const [discarding, setDiscarding] = useState<{ file: string; status: GitChangeStatus }>();
  const [discardError, setDiscardError] = useState<string>();

  // A new ticket (another branch) replaces an untouched prefix.
  useEffect(() => {
    const old = shownPrefix.current;
    shownPrefix.current = prefix;
    setMessage((m) => (m.trim() === "" || m === old ? prefix : m === old + suffix ? prefix + suffix : m));
    setTitle((t) => (t.trim() === "" || t === old ? prefix : t));
  }, [prefix]);

  // An override covers the files and lint results it was given for: a new selection asks again.
  const selectionKey = (git?.changed ?? []).filter((c) => ticked(c.file)).map((c) => c.file).join("\0");
  useEffect(() => { setOverride(false); }, [selectionKey]);

  if (!git) return <p className="note">Loading git status…</p>;
  if (!git.isRepo) return <p className="note">The checkout is not a git repository.</p>;

  const changed = git.changed;
  const selected = changed.filter((c) => ticked(c.file)).map((c) => c.file);
  const chosen = new Set(selected);
  const lintNow = lint && { tools: lint.tools, problems: lint.problems.filter((p) => chosen.has(p.file)) };
  const blocked = lintNow !== undefined && lintBlocks(lintNow);
  const onlyPrefix = message.trim() === "" || message.trim() === prefix.trim();
  const feature = git.branch?.startsWith("feature/") === true && !git.detached;
  const canCommit = busy === undefined && feature && selected.length > 0 && !onlyPrefix && (!blocked || override);
  const canPush = busy === undefined && feature && (git.ahead ?? 0) > 0;

  const run = async (what: string, f: () => Promise<void>) => {
    setBusy(what);
    try { await f(); } finally { setBusy(undefined); }
  };

  const start = () => run("start", async () => {
    setStartError(undefined);
    try {
      const r = await post<GitStatusDto | GitErrorDto>("/api/git/start", { ticket });
      if (r.status === 200) { setTicket(""); onGit(r.body as GitStatusDto); } else setStartError(refusal(r.status, r.body));
    } catch (e) { setStartError(errorText(e)); }
  });

  // The SSE git event follows too; this does not wait for it.
  const refreshGit = () => {
    api<GitStatusDto>("/api/git/status").then((s) => { if (s) onGit(s); }, () => { /* the event still updates it */ });
  };

  const runLint = () => run("lint", async () => {
    setLintError(undefined); setOverride(false);
    try { setLint(await api<LintResultDto>("/api/lint/changed")); } catch (e) { setLintError(errorText(e)); }
  });

  const commit = () => run("commit", async () => {
    setCommitNote(undefined);
    try {
      const r = await post<{ commit: string } | GitErrorDto | { error: "lint"; lint: LintResultDto }>("/api/git/commit",
        { files: selected, message, ...(blocked && override ? { overrideLint: true } : {}) });
      if (r.status === 200) {
        const hash = (r.body as { commit: string }).commit;
        setCommitNote({ ok: true, text: `Committed ${hash.slice(0, 7)}` });
        setTitle(message.split("\n")[0].trim());
        setMessage(prefix); setOverride(false); setLint(undefined); setPushed(undefined); setPr(undefined);
        refreshGit();
      } else if (r.status === 422 && (r.body as { error?: string }).error === "lint") {
        setLint((r.body as { lint: LintResultDto }).lint);
        setOverride(false);
        setCommitNote({ ok: false, text: "The linters block the commit: fix the problems, or tick \"Commit anyway (linter problems)\"." });
      } else {
        const b = r.body as Partial<GitErrorDto>;
        setCommitNote({ ok: false, text: refusal(r.status, r.body), ...(b.files ? { files: b.files } : {}) });
      }
    } catch (e) { setCommitNote({ ok: false, text: errorText(e) }); }
  });

  const push = () => run("push", async () => {
    setPushError(undefined); setPushed(undefined); setPr(undefined);
    try {
      const r = await post<GitPushResponse | GitErrorDto>("/api/git/push", {});
      if (r.status === 200) { setPushed(r.body as GitPushResponse); refreshGit(); } else setPushError(refusal(r.status, r.body));
    } catch (e) { setPushError(errorText(e)); }
  });

  const createPr = () => run("pr", async () => {
    setPr(undefined);
    try {
      const r = await post<GitPrResponse | GhUnavailableDto | GitErrorDto>("/api/git/pr", { title: title.trim(), body: "" });
      if (r.status === 200) setPr({ url: (r.body as GitPrResponse).prUrl });
      else if ((r.body as { error?: string }).error === "gh-unavailable") {
        const url = (r.body as GhUnavailableDto).prUrl;
        setPr({ note: "gh is not installed or not logged in to this host: open the pull request in the browser.", ...(url ? { url } : {}) });
      } else setPr({ error: refusal(r.status, r.body) });
    } catch (e) { setPr({ error: errorText(e) }); }
  });

  const discard = (file: string) => run("discard", async () => {
    setDiscardError(undefined);
    try {
      const r = await post<GitStatusDto | GitErrorDto>("/api/git/discard", { file, confirm: "discard" });
      setDiscarding(undefined);
      if (r.status === 200) { onGit(r.body as GitStatusDto); if (diffFile === file) setDiffFile(undefined); }
      else setDiscardError(`${file}: ${refusal(r.status, r.body)}`);
    } catch (e) { setDiscarding(undefined); setDiscardError(errorText(e)); }
  });

  const toggle = (file: string) => setFlipped((u) => {
    const n = new Set(u);
    if (n.has(file)) n.delete(file); else n.add(file);
    return n;
  });
  const prLink = pr?.url ?? pushed?.prUrl;
  const ticketBad = ticket !== "" && !TICKET.test(ticket);

  return (
    <div className="git-panel">
      <header className="phead">
        <h2>Git</h2>
        <span className={git.onDefault ? "git-branch on-default" : "git-branch"}>{git.detached ? "detached HEAD" : git.branch ?? "(no branch)"}</span>
        {(git.ahead !== undefined || git.behind !== undefined) && (
          <span className="note" title={git.upstream ? `Against ${git.upstream}` : `Against origin/${git.defaultBranch ?? "main"}`}>
            {git.ahead ?? 0} ahead, {git.behind ?? 0} behind
          </span>
        )}
        {git.remote?.webUrl && <NewTab href={git.remote.webUrl}>{git.remote.webUrl}</NewTab>}
      </header>

      <section className="git-section">
        <h3>Start a change</h3>
        {git.onDefault && <p className="note">You are on {git.branch}. Changes are committed on a feature branch feature/&lt;TICKET&gt;.</p>}
        <label>Ticket{" "}
          <input value={ticket} placeholder="ABC-123" spellCheck={false} onChange={(e) => setTicket(e.target.value.trim())}
            onKeyDown={(e) => { if (e.key === "Enter" && TICKET.test(ticket) && busy === undefined) void start(); }} />
        </label>{" "}
        <button disabled={!TICKET.test(ticket) || busy !== undefined} onClick={() => void start()}>{busy === "start" ? "Starting…" : "Start"}</button>
        {ticketBad && <span className="error"> Ticket like ABC-123: capital letters and digits, a dash, a number</span>}
        {startError && <pre className="error git-message" role="alert">{startError}</pre>}
      </section>

      <section className="git-section">
        <h3>Changed files</h3>
        {changed.length === 0 ? <p className="note">No changes under wms, dali and csection.</p> : (
          <table className="git-files">
            <tbody>
              {changed.map((c) => (
                <tr key={c.file}>
                  <td><input type="checkbox" aria-label={`Include ${c.file}`} checked={ticked(c.file)} onChange={() => toggle(c.file)} /></td>
                  <td className="git-letter" title={`${c.status}${c.staged ? ", staged" : ""}`}>{LETTER[c.status]}</td>
                  <td>{c.status === "deleted" ? c.file : <a href={formatRoute({ view: "file", file: c.file })}>{c.file}</a>}</td>
                  <td>
                    <button aria-pressed={diffFile === c.file} onClick={() => setDiffFile(diffFile === c.file ? undefined : c.file)}>Diff</button>{" "}
                    <button disabled={busy !== undefined} onClick={() => { setDiscardError(undefined); setDiscarding({ file: c.file, status: c.status }); }}>Discard</button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
        {git.otherChanges > 0 && <p className="note">{git.otherChanges} other {git.otherChanges === 1 ? "change" : "changes"} outside wms, dali and csection (not shown, never committed here).</p>}
        {discardError && <pre className="error git-message" role="alert">{discardError}</pre>}
        {diffFile && <DiffView file={diffFile} onClose={() => setDiffFile(undefined)} />}
      </section>

      <section className="git-section">
        <h3>Lint</h3>
        <button disabled={busy !== undefined || changed.length === 0} onClick={() => void runLint()}>{busy === "lint" ? "Linting…" : "Lint changed files"}</button>
        {lintError && <p className="error" role="alert">{lintError}</p>}
        {lint && <LintList lint={lint} />}
      </section>

      <section className="git-section">
        <h3>Commit</h3>
        {!feature && <p className="note">Commit on a feature branch: start a change first.</p>}
        <label className="git-message-field">Commit message
          <textarea rows={3} value={message} onChange={(e) => setMessage(e.target.value)} />
        </label>
        {blocked && (
          <label><input type="checkbox" checked={override} onChange={(e) => setOverride(e.target.checked)} /> Commit anyway (linter problems)</label>
        )}
        <div>
          <button disabled={!canCommit} onClick={() => void commit()}>{busy === "commit" ? "Committing…" : "Commit"}</button>{" "}
          <span className="note">{selected.length} of {changed.length} files</span>
        </div>
        {commitNote && (
          <div className={commitNote.ok ? "note" : "error"} role={commitNote.ok ? "status" : "alert"}>
            <pre className="git-message">{commitNote.text}</pre>
            {commitNote.files && <ul>{commitNote.files.map((f) => <li key={f}>{f}</li>)}</ul>}
          </div>
        )}
      </section>

      <section className="git-section">
        <h3>Push</h3>
        <button disabled={!canPush} title={!feature ? "Only a feature/<TICKET> branch is pushed" : (git.ahead ?? 0) === 0 ? "No commits to push" : undefined}
          onClick={() => void push()}>{busy === "push" ? "Pushing…" : "Push"}</button>
        {pushError && <pre className="error git-message" role="alert">{pushError}</pre>}
        {pushed && (
          <div className="git-pr">
            <span>Pushed {git.branch}.</span>{" "}
            {pushed.prUrl && <NewTab href={pushed.prUrl}>Open pull request</NewTab>}
            <div>
              <label>Pull request title{" "}
                <input value={title} size={50} onChange={(e) => setTitle(e.target.value.replace(/[\r\n]/g, " "))} />
              </label>{" "}
              <button disabled={busy !== undefined || title.trim() === "" || title.trim() === prefix.trim()} onClick={() => void createPr()}>
                {busy === "pr" ? "Creating…" : "Create PR with gh"}
              </button>
            </div>
            {pr?.note && <p className="note">{pr.note}</p>}
            {pr?.error && <pre className="error git-message" role="alert">{pr.error}</pre>}
            {pr?.url && !pr.note && <p>Pull request: <NewTab href={pr.url}>{pr.url}</NewTab></p>}
            {pr?.note && prLink && prLink !== pushed.prUrl && <NewTab href={prLink}>Open pull request</NewTab>}
          </div>
        )}
      </section>

      {discarding && (
        <ConfirmDialog title="Discard changes?" confirm="Discard changes" cancel="Keep" confirmDisabled={busy !== undefined}
          onConfirm={() => void discard(discarding.file)} onCancel={() => setDiscarding(undefined)}>
          <p>Discard the changes to <code>{discarding.file}</code>?</p>
          <p className="note">{discarding.status === "untracked" || discarding.status === "added" || discarding.status === "renamed"
            ? "The new file is removed; Undo in the status bar brings it back."
            : "The file is restored from the last commit. This cannot be undone in the editor."}</p>
        </ConfirmDialog>
      )}
    </div>
  );
}
