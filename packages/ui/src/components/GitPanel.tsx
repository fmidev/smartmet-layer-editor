// The git panel (spec §7.2): start a change on a feature branch, review and lint the changed files,
// commit the chosen ones and open a pull request. Git's own messages are shown verbatim.
//
// Policy (the checkout's .slayer.json, git.requirePullRequest, default true): changes reach the default
// branch through a pull request ("Create pull request" pushes the feature branch and opens one). Pushing
// directly to the default branch is then an emergency path for a critical fix only: collapsed, drawn in
// red, and confirmed by typing the branch name. Where pull requests are not required, it is an ordinary
// button with an ordinary confirmation.
import { useEffect, useRef, useState } from "react";
import type { GhUnavailableDto, GitChangeStatus, GitErrorDto, GitPrResponse, GitPushDefaultResponse, GitPushResponse, GitStatusDto, LintResultDto } from "@smartmet-layer-editor/server/dto";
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
  /** the emergency push dialog is open; typed: the confirmation typed so far */
  const [emergency, setEmergency] = useState<{ typed: string }>();
  const [emergencyNote, setEmergencyNote] = useState<{ ok: boolean; text: string }>();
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
  // Pushed before (an upstream): a pull request can still be created (again, e.g. after gh failed).
  const canPush = busy === undefined && feature && ((git.ahead ?? 0) > 0 || git.upstream !== undefined);
  const titleOk = title.trim() !== "" && title.trim() !== prefix.trim();
  const def = git.defaultBranch ?? "main";
  const requirePr = git.requirePullRequest !== false;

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

  /** The gh step of a pull request; without gh, the browser's link. */
  const createPr = async () => {
    try {
      const r = await post<GitPrResponse | GhUnavailableDto | GitErrorDto>("/api/git/pr", { title: title.trim(), body: "" });
      if (r.status === 200) setPr({ url: (r.body as GitPrResponse).prUrl });
      else if ((r.body as { error?: string }).error === "gh-unavailable") {
        const url = (r.body as GhUnavailableDto).prUrl;
        setPr({ note: "gh is not installed or not logged in to this host: open the pull request in the browser.", ...(url ? { url } : {}) });
      } else setPr({ error: refusal(r.status, r.body) });
    } catch (e) { setPr({ error: errorText(e) }); }
  };

  /** The default path: push the feature branch, then open the pull request. */
  const pullRequest = () => run("pr", async () => {
    setPushError(undefined); setPushed(undefined); setPr(undefined); setEmergencyNote(undefined);
    try {
      const r = await post<GitPushResponse | GitErrorDto>("/api/git/push", {});
      if (r.status !== 200) { setPushError(refusal(r.status, r.body)); return; }
      setPushed(r.body as GitPushResponse);
      refreshGit();
    } catch (e) { setPushError(errorText(e)); return; }
    await createPr();
  });

  const pushDefault = (typed: string) => run("emergency", async () => {
    setEmergencyNote(undefined); setPushError(undefined); setPushed(undefined); setPr(undefined);
    try {
      const r = await post<GitPushDefaultResponse | GitErrorDto>("/api/git/push-default", { confirm: typed });
      setEmergency(undefined);
      if (r.status === 200) {
        const to = (r.body as GitPushDefaultResponse).branch;
        setEmergencyNote({ ok: true, text: requirePr
          ? `${git.branch} was pushed directly to ${to} WITHOUT review. Tell the team, and have the change reviewed afterwards.`
          : `Pushed ${git.branch} to ${to}.` });
        refreshGit();
      } else setEmergencyNote({ ok: false, text: refusal(r.status, r.body) });
    } catch (e) { setEmergency(undefined); setEmergencyNote({ ok: false, text: errorText(e) }); }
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
        <h3>Pull request</h3>
        <p className="note">{requirePr ? `Changes reach ${def} through a pull request: this` : "This"} pushes {feature ? git.branch : "the feature branch"} and opens a pull request.</p>
        <label>Pull request title{" "}
          <input value={title} size={50} onChange={(e) => setTitle(e.target.value.replace(/[\r\n]/g, " "))} />
        </label>{" "}
        <button className="primary" disabled={!canPush || !titleOk}
          title={!feature ? "Only a feature/<TICKET> branch is pushed" : !canPush && busy === undefined ? "No commits to push" : !titleOk ? "Enter a title" : undefined}
          onClick={() => void pullRequest()}>{busy === "pr" ? "Creating…" : "Create pull request"}</button>
        {pushError && <pre className="error git-message" role="alert">{pushError}</pre>}
        {pushed && (
          <div className="git-pr">
            <span>Pushed {git.branch}.</span>{" "}
            {pr?.url && !pr.note && <p>Pull request: <NewTab href={pr.url}>{pr.url}</NewTab></p>}
            {pr?.note && <p className="note">{pr.note}</p>}
            {pr?.error && <pre className="error git-message" role="alert">{pr.error}</pre>}
            {(pr?.note || pr?.error) && prLink && <NewTab href={prLink}>Open pull request</NewTab>}
          </div>
        )}
      </section>

      {!requirePr && (
        <section className="git-section">
          <h3>Push to {def}</h3>
          <p className="note">Pull requests are not required in this project (<code>.slayer.json</code>): {feature ? git.branch : "the feature branch"} can
            be pushed to {def} directly. The push is never forced.</p>
          <button disabled={busy !== undefined || !feature}
            onClick={() => { setEmergencyNote(undefined); setEmergency({ typed: def }); }}>{busy === "emergency" ? "Pushing…" : `Push to ${def}…`}</button>
          {emergencyNote && <pre className={emergencyNote.ok ? "note git-message" : "error git-message"} role={emergencyNote.ok ? "status" : "alert"}>{emergencyNote.text}</pre>}
        </section>
      )}

      {requirePr && <details className="git-danger">
        <summary>⚠ Emergency only: push directly to {def} without a pull request</summary>
        <div className="git-danger-body">
          <p><strong>Do not use this for normal work.</strong> It bypasses review and puts your commits on {def} at once,
            where they are deployed as they are. Use it only for a critical fix that cannot wait for a pull request,
            and tell the team afterwards.</p>
          <p>The push is never forced: git refuses it unless {def} can be fast-forwarded to {feature ? git.branch : "the feature branch"}.</p>
          <button className="danger" disabled={busy !== undefined || !feature}
            onClick={() => { setEmergencyNote(undefined); setEmergency({ typed: "" }); }}>Push directly to {def}…</button>
          {emergencyNote && (
            <pre className={emergencyNote.ok ? "git-message danger-text" : "error git-message"} role="alert">{emergencyNote.text}</pre>
          )}
        </div>
      </details>}

      {emergency && !requirePr && (
        <ConfirmDialog title={`Push to ${def}?`} confirm={busy === "emergency" ? "Pushing…" : `Push to ${def}`} cancel="Cancel"
          confirmDisabled={busy !== undefined} onConfirm={() => void pushDefault(def)} onCancel={() => setEmergency(undefined)}>
          <p>Push the commits of {git.branch} to {def} without a pull request?</p>
        </ConfirmDialog>
      )}

      {emergency && requirePr && (
        <ConfirmDialog danger title={`Push directly to ${def} without review?`} confirm={busy === "emergency" ? "Pushing…" : `Push to ${def} now`} cancel="Cancel"
          confirmDisabled={busy !== undefined || emergency.typed !== def}
          onConfirm={() => void pushDefault(emergency.typed)} onCancel={() => setEmergency(undefined)}>
          <p className="danger-text"><strong>This breaks the pull request policy.</strong> The commits of {git.branch} go
            straight to {def} with nobody reviewing them.</p>
          <p>Only for a critical fix that has to be out now. Otherwise cancel and create a pull request.</p>
          <label>Type <code>{def}</code> to confirm{" "}
            <input value={emergency.typed} spellCheck={false} autoComplete="off" aria-label={`Type ${def} to confirm`}
              onChange={(e) => setEmergency({ typed: e.target.value.trim() })} />
          </label>
        </ConfirmDialog>
      )}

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
