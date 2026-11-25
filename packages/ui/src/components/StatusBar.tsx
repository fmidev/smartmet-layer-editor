import type { GitStatusDto, HistoryDto, StatusDto } from "@smartmet-layer-editor/server/dto";
import type { Connection } from "../api";
import { formatRoute } from "../route";
import { ServerStatus } from "./ServerStatus";
import { HelpButton } from "../help/Help";

export interface HistoryControls {
  history?: HistoryDto;
  busy: boolean;
  message?: string;
  onUndo: () => void;
  onRedo: () => void;
}

/** The branch, linking to the git panel; red with "editing on main" on the default branch. */
function Branch({ git }: { git: GitStatusDto }) {
  const name = git.detached ? "detached HEAD" : git.branch ?? "(no branch)";
  return (
    <a className={git.onDefault ? "git-branch on-default" : "git-branch"} href={formatRoute({ view: "git" })} title="Git: changes, commit and push">
      <span>{name}</span>{git.onDefault && <span> (editing on {git.branch ?? "main"})</span>}
    </a>
  );
}

export function StatusBar({ status, connection, undo, git }: { status: StatusDto | undefined; connection: Connection; undo?: HistoryControls; git?: GitStatusDto }) {
  const idx = status?.index;
  const u = undo?.history?.undo?.[0], r = undo?.history?.redo?.[0];
  return (
    <footer className="statusbar">
      <span className="checkout">{status?.checkout ?? ""}</span>
      {git?.isRepo && <Branch git={git} />}
      <span>{idx ? (idx.state === "building" ? `Indexing ${idx.done} / ${idx.total}` : idx.state === "failed" ? "Index failed; see the server log" : "Index ready") : ""}</span>
      {status && <ServerStatus status={status.smartmet} />}
      {undo && (
        <span className="history">
          <button disabled={!u || undo.busy} title={u ? `Undo: ${u.label}` : "Nothing to undo"} onClick={undo.onUndo}>Undo</button>
          <button disabled={!r || undo.busy} title={r ? `Redo: ${r.label}` : "Nothing to redo"} onClick={undo.onRedo}>Redo</button>
          {u && <span className="note history-label">{u.label}</span>}
          {undo.message && <span className="error" role="alert">{undo.message}</span>}
        </span>
      )}
      <HelpButton />
      {connection !== "open" && <span className="lost" role="alert">{connection === "closed" ? "Connection lost: reload the page" : "Connection lost: reconnecting…"}</span>}
    </footer>
  );
}
