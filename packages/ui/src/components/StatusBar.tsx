import type { StatusDto } from "@smartmet-layer-editor/server/dto";
import type { Connection } from "../api";

export function StatusBar({ status, connection }: { status: StatusDto | undefined; connection: Connection }) {
  const idx = status?.index;
  return (
    <footer className="statusbar">
      <span className="checkout">{status?.checkout ?? ""}</span>
      <span>{idx ? (idx.state === "building" ? `Indexing ${idx.done} / ${idx.total}` : idx.state === "failed" ? "Index failed; see the server log" : "Index ready") : ""}</span>
      {connection !== "open" && <span className="lost" role="alert">{connection === "closed" ? "Connection lost: reload the page" : "Connection lost: reconnecting…"}</span>}
    </footer>
  );
}
