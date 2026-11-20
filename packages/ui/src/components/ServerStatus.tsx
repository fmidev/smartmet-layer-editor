// The status bar's SmartMet Server item; a click shows the details (log, reason, note) and, for a
// managed server, a Restart button.
import { useEffect, useRef, useState } from "react";
import type { SmartmetStatusDto } from "@smartmet-layer-editor/server/dto";
import { getJson, post } from "../api";

export function serverLabel(s: SmartmetStatusDto | undefined): string {
  if (!s || s.mode === "off") return "off";
  if (s.mode === "external") {
    if (s.state === "unreachable") return "external (unreachable)";
    if (s.rootCheck === "mismatch") return "external (reads other files?)";
    if (s.rootCheck === "checking") return "external (checking)";
    return "external";
  }
  if (s.state === "exited") return s.exitCode === undefined || s.exitCode === null ? "stopped" : `stopped (exit ${s.exitCode})`;
  if (s.state === "unreachable") return "unreachable";
  return s.state; // starting, ready
}

export function ServerStatus({ status }: { status: SmartmetStatusDto | undefined }) {
  const [open, setOpen] = useState(false);
  const [full, setFull] = useState<SmartmetStatusDto>();
  const [message, setMessage] = useState<string>();
  const [busy, setBusy] = useState(false);
  const seq = useRef(0);
  const label = serverLabel(status);

  // The details (log and errors are only in GET /api/smartmet); again when the state changes while open.
  const stateKey = `${status?.mode}/${status?.state}/${status?.pid ?? ""}`;
  useEffect(() => {
    if (!open) return;
    const n = ++seq.current;
    getJson<SmartmetStatusDto>("/api/smartmet", undefined).then((r) => {
      if (n !== seq.current) return;
      if (r.ok) setFull(r.value); else setMessage(`Could not read the server status (${r.status})`);
    }, (e: unknown) => { if (n === seq.current) setMessage(e instanceof Error ? e.message : String(e)); });
  }, [open, stateKey]);

  const restart = () => {
    setBusy(true); setMessage(undefined);
    post<unknown>("/api/smartmet/restart", {}).then((r) => {
      setBusy(false);
      setMessage(r.status === 202 ? "Restarting…" : r.status === 409 ? "Only a server started by the editor can be restarted" : `Restart failed (${r.status})`);
    }, (e: unknown) => { setBusy(false); setMessage(e instanceof Error ? e.message : String(e)); });
  };

  const s = full ?? status;
  return (
    <span className="server-status">
      <button className={`server-${status?.mode === "external" && status.rootCheck === "mismatch" && status.state === "ready" ? "mismatch" : (status?.state ?? "off")}`} aria-expanded={open} onClick={() => setOpen((o) => !o)}>SmartMet Server: {label}</button>
      {open && (
        <div className="server-popover" role="dialog" aria-label="SmartMet Server">
          <div className="server-popover-head">
            <strong>SmartMet Server: {label}</strong>
            {s?.mode === "managed" && <button disabled={busy} onClick={restart}>Restart</button>}
            <button aria-label="Close" onClick={() => setOpen(false)}>×</button>
          </div>
          {s?.url && <p>URL: <code>{s.url}</code>{s.pid !== undefined ? ` (pid ${s.pid})` : ""}</p>}
          {s?.roots && s.roots.length > 0 && <p>Roots: {s.roots.join(", ")}</p>}
          {s?.rootCheck === "verified" && <p>Reads this checkout: verified with a hidden test layer.</p>}
          {s?.reason && <p className={s.rootCheck === "checking" ? "note" : s.rootCheck === "unknown" ? "warn" : "error"}>{s.reason}</p>}
          {s?.note && <p className="warn">{s.note}</p>}
          {message && <p className="note" role="status">{message}</p>}
          {full?.errors && full.errors.length > 0 && (<><h4>Errors</h4><pre className="server-log">{full.errors.join("\n")}</pre></>)}
          {full?.log && full.log.length > 0 && (<><h4>Log</h4><pre className="server-log">{full.log.join("\n")}</pre></>)}
        </div>
      )}
    </span>
  );
}
