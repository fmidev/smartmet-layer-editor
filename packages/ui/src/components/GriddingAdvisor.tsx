// Adding a parameter to the definition of a gridded producer (gridding/<name>.json): the advice of
// core's adviseGriddedParameter for the newbase parameter (how well it can be gridded, the
// settings and why), and an edit that appends the entry to the definition's parameters.
import { useState } from "react";
import { adviseGriddedParameter, parseJsonDoc, type JsonValue } from "@smartmet-layer-editor/core";
import { saveBatch } from "../edit/session";

const STATUS: Record<string, string> = {
  validated: "Validated: cross-validated settings",
  recommended: "Recommended: follows from the method, not cross-validated",
  caution: "Caution: works, but misleading in places",
  unsupported: "Not supported: this parameter cannot be gridded",
  unknown: "No specific advice for this parameter",
};

export function GriddingAdvisor({ file, text, hash, onClose }: { file: string; text: string; hash: string; onClose: () => void }) {
  const [name, setName] = useState("");
  const [source, setSource] = useState("");
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ kind: "note" | "error"; text: string }>();

  const value = parseJsonDoc(text).value;
  const params = value !== null && typeof value === "object" && !Array.isArray(value) && Array.isArray(value.parameters) ? value.parameters : undefined;
  const existing = new Set((params ?? []).flatMap((p) => (p !== null && typeof p === "object" && !Array.isArray(p) && typeof p.name === "string" ? [p.name.toLowerCase()] : [])));
  const trimmed = name.trim();
  const advice = trimmed === "" ? undefined : adviseGriddedParameter(trimmed, source.trim() || undefined);
  const duplicate = existing.has(trimmed.toLowerCase());

  const add = async (entry: Record<string, JsonValue>) => {
    if (!params) return;
    setBusy(true);
    setMessage(undefined);
    try {
      const out = await saveBatch({
        edits: [{ file, baseHash: hash, json: [{ op: "insert", path: ["parameters"], index: params.length, value: entry }] }],
        label: `Add gridded parameter ${trimmed}`,
      });
      if (out.kind === "saved") {
        setMessage({ kind: "note", text: `Added ${trimmed} (undo in History)` });
        setName("");
        setSource("");
      } else setMessage({ kind: "error", text: out.kind === "conflict" ? `${file} changed on disk; reload and try again` : out.kind === "refused" ? out.reason : out.message });
    } finally {
      setBusy(false);
    }
  };

  return (
    <section className="gridding-advisor" aria-label="Add a gridded parameter">
      <header className="scale-head">
        <h3>Add a gridded parameter</h3>
        <button onClick={onClose}>Close</button>
      </header>
      {!params && <p className="error" role="alert">The definition has no parameters array to add to.</p>}
      <div className="smooth-form">
        <label htmlFor="advisor-name"><span>parameter</span>
          <input id="advisor-name" value={name} placeholder="newbase name, e.g. Humidity" onChange={(e) => setName(e.target.value)} />
        </label>
        <label htmlFor="advisor-source"><span>source</span>
          <input id="advisor-source" value={source} placeholder="name at the source, if different" onChange={(e) => setSource(e.target.value)} />
        </label>
      </div>
      {advice && (
        <div className="advice" role="status">
          <p><strong>{STATUS[advice.status]}</strong></p>
          <ul>{advice.reasons.map((r) => <li key={r}>{r}</li>)}</ul>
          {advice.entry && <pre className="advice-entry">{JSON.stringify(advice.entry, null, 2)}</pre>}
          {duplicate && <p className="error">The definition already has {trimmed}.</p>}
          {advice.entry && (
            <button disabled={busy || duplicate || !params} onClick={() => void add(advice.entry!)}>Add to parameters</button>
          )}
        </div>
      )}
      {message && <p className={message.kind === "error" ? "error" : "note"} role={message.kind === "error" ? "alert" : "status"}>{message.text}</p>}
    </section>
  );
}
