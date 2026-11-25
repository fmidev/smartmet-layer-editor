// The symbol of a new image layer: the customer's symbols an image can show (a viewBox on the root element, as
// the server reports them), filtered by name, with a preview of the chosen one.

import { useEffect, useMemo, useState } from "react";
import type { PressSymbolsDto } from "@smartmet-layer-editor/server/dto";
import { api } from "../api";
import { SymbolPreview } from "./PressSymbolsView";

export function PressImagePicker({ customer, onPick, onCancel }: { customer: string; onPick: (symbol: string) => void; onCancel: () => void }) {
  const [names, setNames] = useState<string[]>();
  const [problem, setProblem] = useState<string>();
  const [filter, setFilter] = useState("");
  const [chosen, setChosen] = useState("");
  useEffect(() => {
    api<PressSymbolsDto>("/api/press/symbols", { customer }).then((d) => setNames(d.framed ?? []),
      (e: unknown) => setProblem(e instanceof Error ? e.message : String(e)));
  }, [customer]);
  const shown = useMemo(() => (names ?? []).filter((n) => n.toLowerCase().includes(filter.trim().toLowerCase())), [names, filter]);
  useEffect(() => { if (!shown.includes(chosen)) setChosen(shown[0] ?? ""); }, [shown, chosen]);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") { e.stopPropagation(); onCancel(); } };
    document.addEventListener("keydown", onKey, true);
    return () => document.removeEventListener("keydown", onKey, true);
  }, [onCancel]);
  return (
    <div className="dialog-backdrop" onPointerDown={(e) => { if (e.target === e.currentTarget) onCancel(); }}>
      <div className="dialog press-image-picker" role="dialog" aria-modal="true" aria-labelledby="image-pick-title">
        <h3 id="image-pick-title">Image: choose a symbol</h3>
        {problem ? <p className="error" role="alert">{problem}</p> : names === undefined ? <p className="note">Loading the symbols of {customer}…</p>
          : names.length === 0 ? <p className="note">{customer} has no symbols an image can show: an image needs a symbol file with a viewBox on its root element.</p> : (
          <div className="press-image-pick">
            <div>
              <input aria-label="Filter symbols" placeholder="filter, e.g. logo" value={filter} autoFocus onChange={(e) => setFilter(e.target.value)} />
              <select aria-label="Symbol" size={12} value={chosen} onChange={(e) => setChosen(e.target.value)} onDoubleClick={() => { if (chosen) onPick(chosen); }}>
                {shown.map((n) => <option key={n} value={n}>{n}</option>)}
              </select>
            </div>
            <div className="press-image-preview">{chosen && <SymbolPreview key={chosen} customer={customer} name={chosen} />}<span className="note">{chosen}</span></div>
          </div>
        )}
        <div className="dialog-buttons">
          <button disabled={!chosen} onClick={() => onPick(chosen)}>Add image</button>
          <button onClick={onCancel}>Cancel</button>
        </div>
      </div>
    </div>
  );
}
