import { useState } from "react";
import type { JsonEdit } from "@smartmet-layer-editor/core";
import type { ScopePlan } from "../edit/variant-scope";

/**
 * Asked before an edit of a base-layer value is saved while a variant is selected: edit the base (all
 * variants) or write a variant override (this variant only). `plan` computes the override edits, with
 * `qid` added to the edited layer first when it has none.
 */
export function ScopeDialog({ variant, plan, onAll, onVariant, onCancel }: {
  variant: string;
  plan: (qid?: string) => ScopePlan;
  onAll: () => void;
  onVariant: (edits: JsonEdit[]) => void;
  onCancel: () => void;
}) {
  const [first] = useState(() => plan());
  const needs = !first.ok && "needsQid" in first ? first.needsQid : undefined;
  const [qid, setQid] = useState(needs?.suggest ?? "");
  const [error, setError] = useState<string>();
  const addAndSave = () => {
    const q = qid.trim();
    if (q === "") { setError("Enter a qid"); return; }
    const p = plan(q);
    if (p.ok) onVariant(p.edits);
    else setError("reason" in p ? p.reason : "The qid did not apply");
  };
  return (
    <div className="dialog-backdrop">
      <div className="dialog" role="dialog" aria-modal="true" aria-labelledby="scope-title">
        <h3 id="scope-title">Variant {variant} is selected</h3>
        <p>This edit changes a value of the base layer. Save it for all variants, or for this variant only (as an override in the variant)?</p>
        <div className="dialog-buttons">
          <button onClick={onAll}>All variants</button>
          <button disabled={!first.ok} onClick={() => { if (first.ok) onVariant(first.edits); }}
            title={!first.ok && "reason" in first ? first.reason : undefined}>This variant only</button>
          <button onClick={onCancel}>Cancel</button>
        </div>
        {!first.ok && "reason" in first && <p className="note">This variant only is not possible: {first.reason}</p>}
        {needs && (
          <fieldset className="scope-qid">
            <legend>The layer has no qid</legend>
            <p className="note">A variant override names the layer by its qid. Add one first:</p>
            <label>qid <input value={qid} onChange={(e) => { setQid(e.target.value); setError(undefined); }} /></label>
            <button onClick={addAndSave}>Add qid and save for this variant only</button>
            {error && <p className="error" role="alert">{error}</p>}
          </fieldset>
        )}
      </div>
    </div>
  );
}
