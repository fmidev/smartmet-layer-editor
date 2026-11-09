import { useState } from "react";
import type { ProductEntry } from "@smartmet-layer-editor/server/dto";
import { formatRoute } from "../route";

export interface PrivateCopyOffer {
  product: string;
  defaultName: string;
  /** undefined while the product file is being read */
  check?: (name: string) => string | undefined;
}

/** Shown before the first edit of a file that other products use too (spec §4.8). */
export function UsageDialog({ file, usedBy, copy, onEditShared, onPrivateCopy, onCancel }: {
  file: string;
  usedBy: ProductEntry[];
  /** Offered only from a product that uses the file. */
  copy?: PrivateCopyOffer;
  onEditShared: () => void;
  onPrivateCopy: (name: string) => void;
  onCancel: () => void;
}) {
  const [name, setName] = useState(copy?.defaultName ?? "");
  const reason = copy?.check?.(name);
  return (
    <div className="dialog-backdrop">
      <div className="dialog" role="dialog" aria-modal="true" aria-labelledby="usage-title">
        <h3 id="usage-title">{file} is used by {usedBy.length} products</h3>
        <ul className="usage-list">{usedBy.map((p) => (
          <li key={p.file}><a href={formatRoute({ view: "product", file: p.file, mode: "resolved" })} target="_blank" rel="noreferrer">{p.name}</a> <span className="note">{p.file}</span></li>
        ))}</ul>
        <p>An edit here changes all of them.</p>
        <div className="dialog-buttons">
          <button onClick={onEditShared}>Edit the shared file</button>
          <button onClick={onCancel}>Cancel (discard my edit)</button>
        </div>
        {copy && (
          <fieldset className="private-copy">
            <legend>Make a private copy for this product</legend>
            <p className="note">Copies the file and points {copy.product} at the copy; my edit goes to the copy.</p>
            <label>Copy name <input value={name} onChange={(e) => setName(e.target.value)} size={60} /></label>
            {copy.check === undefined ? <p className="note">Reading {copy.product}…</p>
              : reason !== undefined && <p className="error" role="alert">{reason}</p>}
            <button disabled={copy.check === undefined || reason !== undefined} onClick={() => onPrivateCopy(name)}>Make a private copy for this product</button>
          </fieldset>
        )}
      </div>
    </div>
  );
}
