// The variants of a product (spec §4.7) as a table: a row per variant, a column per member (variantTable).
// A cell edit is one setVariantValue batch; a row click selects the variant in the product view.
import { useEffect, useMemo, useState } from "react";
import { setVariantValue, variantTable, type JsonValue } from "@smartmet-layer-editor/core";
import { saveBatch } from "../edit/session";
import type { Notice } from "./LayerActions";

/** A cell's text: strings as they are, other values as JSON; empty for an absent member. */
const cellText = (v: JsonValue | undefined) => (v === undefined ? "" : typeof v === "string" ? v : JSON.stringify(v));

/**
 * The value a cell's text stands for: a string member stays a string; otherwise JSON when the text
 * parses, else a string. Empty text removes the member (undefined).
 */
export function cellValue(text: string, old: JsonValue | undefined): JsonValue | undefined {
  if (text === "") return undefined;
  if (typeof old === "string") return text;
  try { return JSON.parse(text) as JsonValue; } catch { return text; }
}

function VariantCell({ value, label, disabled, onCommit }: { value: JsonValue | undefined; label: string; disabled: boolean; onCommit: (t: string) => void }) {
  const shown = cellText(value);
  const [t, setT] = useState(shown);
  useEffect(() => setT(shown), [shown]);
  const commit = () => { if (t !== shown) onCommit(t); };
  return <input aria-label={label} value={t} disabled={disabled} size={Math.min(40, Math.max(6, t.length))} onChange={(e) => setT(e.target.value)}
    onBlur={commit} onClick={(e) => e.stopPropagation()} onKeyDown={(e) => { if (e.key === "Enter") commit(); else if (e.key === "Escape") setT(shown); }}
    title="Empty removes the member" />;
}

export function VariantsTable({ productFile, text, hash, selected, onSelect, blocked, notify, onChanged }: {
  productFile: string;
  /** the product file's exact text and hash */
  text: string;
  hash: string;
  /** the selected variant's index in `variants` */
  selected?: number;
  onSelect: (variantIndex: number) => void;
  /** why cells cannot be edited now (e.g. unsaved edits) */
  blocked?: string;
  notify: (n: Notice | undefined) => void;
  onChanged: () => void;
}) {
  const table = useMemo(() => variantTable(text), [text]);
  const [busy, setBusy] = useState(false);
  if (table.rows.length === 0) return <p className="note">This product has no variants.</p>;

  const commit = async (index: number, key: string, cell: string, old: JsonValue | undefined) => {
    notify(undefined);
    const r = setVariantValue(text, index, key, cellValue(cell, old));
    if (!r.ok) { notify({ kind: "error", text: r.reason }); return; }
    if (r.edits.length === 0) return;
    setBusy(true);
    try {
      const label = `Set ${key} of variant ${index + 1}`;
      const out = await saveBatch({ edits: [{ file: productFile, baseHash: hash, json: r.edits }], label });
      if (out.kind === "saved") notify({ kind: "note", text: `${label} (undo in History)` });
      else if (out.kind === "conflict") notify({ kind: "error", text: `${productFile} changed on disk; the view was reloaded, try again` });
      else notify({ kind: "error", text: out.kind === "refused" ? out.reason : out.message });
      if (out.kind === "saved" || out.kind === "conflict") onChanged();
    } finally { setBusy(false); }
  };

  return (
    <div className="variants-table">
      {blocked && <p className="note">{blocked}</p>}
      <table>
        <thead><tr><th>#</th>{table.columns.map((c) => <th key={c}>{c}</th>)}</tr></thead>
        <tbody>{table.rows.map((row) => (
          <tr key={row.index} className={row.index === selected ? "selected" : undefined} aria-selected={row.index === selected} onClick={() => onSelect(row.index)}>
            <td>{row.index + 1}</td>
            {table.columns.map((c) => (
              <td key={c}><VariantCell value={row.values[c]} label={`${c} of variant ${row.index + 1}`} disabled={busy || !!blocked}
                onCommit={(t) => { void commit(row.index, c, t, row.values[c]); }} /></td>
            ))}
          </tr>
        ))}</tbody>
      </table>
    </div>
  );
}
