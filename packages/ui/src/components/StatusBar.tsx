import type { HistoryDto, StatusDto } from "@smartmet-layer-editor/server/dto";
import type { Connection } from "../api";
import { ServerStatus } from "./ServerStatus";

export interface HistoryControls {
  history?: HistoryDto;
  busy: boolean;
  message?: string;
  onUndo: () => void;
  onRedo: () => void;
}

export function StatusBar({ status, connection, undo }: { status: StatusDto | undefined; connection: Connection; undo?: HistoryControls }) {
  const idx = status?.index;
  const u = undo?.history?.undo?.[0], r = undo?.history?.redo?.[0];
  return (
    <footer className="statusbar">
      <span className="checkout">{status?.checkout ?? ""}</span>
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
      {connection !== "open" && <span className="lost" role="alert">{connection === "closed" ? "Connection lost: reload the page" : "Connection lost: reconnecting…"}</span>}
    </footer>
  );
}
