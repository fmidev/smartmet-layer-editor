import type { StatusDto } from "@tessera/server/dto";

export function StatusBar({ status, connected }: { status: StatusDto | undefined; connected: boolean }) {
  const idx = status?.index;
  return (
    <footer className="statusbar">
      <span className="checkout">{status?.checkout ?? ""}</span>
      <span>{idx ? (idx.state === "building" ? `Indexing ${idx.done} / ${idx.total}` : "Index ready") : ""}</span>
      {!connected && <span className="lost" role="alert">Connection lost: reload to reconnect</span>}
    </footer>
  );
}
