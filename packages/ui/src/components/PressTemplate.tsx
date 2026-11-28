// The template block of a press product in the press settings panel: title, description and the fields the
// customiser shows (their labels and order). Fields are added with the ☆ of a setting.

import { useEffect, useState } from "react";
import { templateFields, templateInfo, type JsonEdit, type JsonValue } from "@smartmet-layer-editor/core";
import { Fold } from "./Fold";

export function PressTemplate({ root, onEdit }: { root: JsonValue | undefined; onEdit: (edits: JsonEdit[], label: string) => void }) {
  const info = templateInfo(root ?? null);
  const fields = templateFields(root ?? null);
  const setTop = (key: "title" | "description", v: string) => {
    const t = v.trim();
    if (!info) { if (t !== "") onEdit([{ op: "set", path: ["template"], value: { [key]: t, fields: [] } }], `Template ${key}`); return; }
    onEdit(t === "" ? [{ op: "remove", path: ["template", key] }] : [{ op: "set", path: ["template", key], value: t }], `Template ${key}`);
  };
  const move = (i: number, j: number) => {
    const f = (root as { template: { fields: JsonValue[] } }).template.fields[i]!;
    onEdit([{ op: "remove", path: ["template", "fields", i] }, { op: "insert", path: ["template", "fields"], index: j, value: f }], "Reorder template fields");
  };
  return (
    <section className="press-template" aria-label="Template">
      <Fold id="template" defaultOpen title="Template">
      <dl className="press-fields">
        <dt><label htmlFor="pt-title">Title</label></dt>
        <dd><Text id="pt-title" value={info?.title ?? ""} onApply={(v) => setTop("title", v)} /></dd>
        <dt><label htmlFor="pt-desc">Description</label></dt>
        <dd><Text id="pt-desc" value={info?.description ?? ""} onApply={(v) => setTop("description", v)} /></dd>
      </dl>
      {fields.length === 0
        ? <p className="note">Mark settings with ☆ to show them in the customiser.</p>
        : (
          <ol className="press-template-fields">
            {fields.map((f, i) => (
              <li key={i}>
                <Text id={`pt-f${i}`} label={`Label of field ${i + 1}`} value={f.label} onApply={(v) => {
                  if (v.trim() === "" || /^(json|ref):/.test(v)) return;
                  onEdit([{ op: "set", path: ["template", "fields", i, "label"], value: v.trim() }], "Rename template field");
                }} />
                <span className="note" title={f.problem ?? f.path?.join(".")}>{f.problem ? `⚠ ${f.problem}` : `${f.qid ? `${f.qid}: ` : ""}${f.key}`}</span>
                <button className="icon" aria-label={`Move field ${i + 1} up`} disabled={i === 0} onClick={() => move(i, i - 1)}>↑</button>
                <button className="icon" aria-label={`Move field ${i + 1} down`} disabled={i === fields.length - 1} onClick={() => move(i, i + 1)}>↓</button>
                <button className="link" aria-label={`Remove field ${i + 1}`} onClick={() => onEdit([{ op: "remove", path: ["template", "fields", i] }], "Remove template field")}>remove</button>
              </li>
            ))}
          </ol>
        )}
      </Fold>
    </section>
  );
}

function Text({ id, label, value, onApply }: { id: string; label?: string; value: string; onApply: (v: string) => void }) {
  const [text, setText] = useState(value);
  useEffect(() => setText(value), [value]);
  const apply = () => { if (text !== value) onApply(text); };
  return <input id={id} aria-label={label} value={text} onChange={(e) => setText(e.target.value)} onBlur={apply} onKeyDown={(e) => { if (e.key === "Enter") apply(); }} />;
}
