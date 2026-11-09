import { useMemo, useState } from "react";
import type { ConflictDto } from "@smartmet-layer-editor/server/dto";
import { lineDiff } from "../edit/session";

/** A save was refused because the file changed on disk (409). */
export function ConflictDialog({ conflict, mine, onReload, onClose }: {
  conflict: ConflictDto;
  /** The file text my edit would have produced. */
  mine?: string;
  onReload: () => void;
  onClose: () => void;
}) {
  const [showDiff, setShowDiff] = useState(false);
  const current = conflict.currentText;
  const rows = useMemo(() => showDiff && current !== undefined && mine !== undefined ? lineDiff(current, mine) : undefined, [showDiff, current, mine]);
  return (
    <div className="dialog-backdrop">
      <div className="dialog wide" role="dialog" aria-modal="true" aria-labelledby="conflict-title">
        <h3 id="conflict-title">{conflict.file} changed on disk</h3>
        <p>{conflict.currentHash === "" ? "The file no longer exists." : "The file was changed after it was loaded here, so the edit was not saved. Nothing was overwritten."}</p>
        <div className="dialog-buttons">
          <button onClick={onReload}>Reload (discard my edit)</button>
          {current !== undefined && mine !== undefined && (
            <button aria-pressed={showDiff} onClick={() => setShowDiff((s) => !s)}>Show diff</button>
          )}
          <button onClick={onClose}>Keep editing</button>
        </div>
        {rows && (
          <table className="diff">
            <thead><tr><th>On disk now</th><th>My edit</th></tr></thead>
            <tbody>{rows.map((r, i) => (
              <tr key={i} className={`diff-${r.kind}`}><td><pre>{r.left ?? ""}</pre></td><td><pre>{r.right ?? ""}</pre></td></tr>
            ))}</tbody>
          </table>
        )}
      </div>
    </div>
  );
}
