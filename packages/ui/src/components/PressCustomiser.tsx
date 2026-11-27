// The template customiser (press design §7.9): a form over the fields the product's template exposes, with the
// rendered page beside it. No JSON, paths or CSS are shown; every change is one edit of the product file.

import { useEffect, useRef, useState } from "react";
import { linkedEdits, templateFields, templateInfo, type JsonEdit, type JsonPath, type JsonValue, type TemplateField } from "@smartmet-layer-editor/core";
import { getText } from "../api";
import { SLOW_MS } from "./PreviewPanel";
import { saveBatch } from "../edit/session";
import { sanitizeSvg } from "../press/select";
import { SettingField } from "./PressProperties";
import { useHelpTopic } from "../help/Help";

type Obj = { [k: string]: JsonValue };
const isObj = (v: JsonValue | undefined): v is Obj => typeof v === "object" && v !== null && !Array.isArray(v);

export interface PressCustomiserProps {
  file: string;
  hash: string;
  root: JsonValue | undefined;
  refresh: number;
  onSaved: () => Promise<void>;
  notify: (n: { kind: "error" | "note"; text: string }) => void;
}

export function PressCustomiser({ file, hash, root, refresh, onSaved, notify }: PressCustomiserProps) {
  const info = templateInfo(root ?? null);
  const fields = templateFields(root ?? null);
  const [busy, setBusy] = useState(false);
  useHelpTopic("press-customise");

  const edit = async (edits: JsonEdit[], label: string) => {
    setBusy(true);
    try {
      const out = await saveBatch({ edits: [{ file, baseHash: hash, json: edits }], label });
      if (out.kind === "saved") await onSaved();
      else {
        notify({ kind: "error", text: out.kind === "conflict" ? "The product changed meanwhile; it was read again, try once more." : out.kind === "refused" ? out.reason : out.message });
        if (out.kind === "conflict") await onSaved();
      }
    } finally { setBusy(false); }
  };

  if (!info) return <p className="note">This product has no template. In the Press view, mark settings with ☆ to make them template fields.</p>;
  return (
    <div className="press-customiser">
      <section className="press-form" aria-label="Template fields">
        <h3>{info.title ?? "Template"}</h3>
        {info.description && <p className="note">{info.description}</p>}
        {fields.length === 0 && <p className="note">The template has no fields yet. In the Press view, mark settings with ☆.</p>}
        <dl className="press-fields">
          {fields.map((f) => <CustomField key={f.index} field={f} disabled={busy} onEdit={(e, l) => { void edit(e, l); }} />)}
        </dl>
      </section>
      <PagePreview file={file} hash={hash} refresh={refresh} />
    </div>
  );
}

function CustomField({ field, disabled, onEdit: edit }: { field: TemplateField; disabled: boolean; onEdit: (e: JsonEdit[], label: string) => void }) {
  if (!field.path) return <><dt>{field.label}</dt><dd className="error">{field.problem}</dd></>;
  if (field.problem) return <><dt>{field.label}</dt><dd className="error">{field.problem}</dd></>;
  // the same change to the settings the field is linked to (the towns of several maps)
  const onEdit = (e: JsonEdit[], label: string) => edit(linkedEdits(field, e), label);
  const path = field.path;
  // a list of places: by its documented type, or (a superblock setting has no documentation here) by its value
  const places = Array.isArray(field.value) && field.value.length > 0
    && field.value.every((v) => isObj(v) && typeof v.name === "string" && typeof v.longitude === "number" && typeof v.latitude === "number");
  if ((field.doc && /locations/.test(field.doc.type ?? "") && (field.value === undefined || Array.isArray(field.value))) || places)
    return <><dt>{field.label}</dt><dd><LocationList path={path} value={Array.isArray(field.value) ? field.value : []} exists={field.value !== undefined} disabled={disabled} onEdit={onEdit} /></dd></>;
  const doc = field.doc ?? { name: field.key, doc: "" };
  const set = (v: JsonValue | undefined) =>
    onEdit(v === undefined ? [{ op: "remove", path }] : [{ op: "set", path, value: v }], `Set ${field.label}`);
  return <SettingField doc={doc} value={field.value} path={path} disabled={disabled} set={set} onEdit={onEdit} labelText={field.label} />;
}

/** Locations as rows: name, longitude, latitude; rows can be added and removed. */
function LocationList({ path, value, exists, disabled, onEdit }: { path: JsonPath; value: JsonValue[]; exists: boolean; disabled: boolean; onEdit: (e: JsonEdit[], label: string) => void }) {
  const rows = value.map((v) => (isObj(v) ? v : {}));
  const setCell = (i: number, key: string, v: JsonValue) => onEdit([{ op: "set", path: [...path, i, key], value: v }], `Set location ${i + 1} ${key}`);
  // a column position (sunrise and sunset towns: x from the first column, else the step): shown when a row has one
  const hasX = rows.some((r) => typeof r.x === "number");
  const setX = (i: number, t: string) => onEdit(t.trim() === "" ? [{ op: "remove", path: [...path, i, "x"] }] : [{ op: "set", path: [...path, i, "x"], value: Number(t) }], `Set location ${i + 1} column`);
  return (
    <table className="press-locations">
      <thead><tr><th>Name</th><th>Longitude</th><th>Latitude</th>{hasX && <th title="The column's distance from the first column; empty: the step">Column</th>}<th /></tr></thead>
      <tbody>
        {rows.map((r, i) => (
          <tr key={i}>
            <td><Cell label={`Name of location ${i + 1}`} value={typeof r.name === "string" ? r.name : ""} disabled={disabled} onApply={(t) => setCell(i, "name", t)} /></td>
            <td><Cell label={`Longitude of location ${i + 1}`} numeric value={typeof r.longitude === "number" ? String(r.longitude) : ""} disabled={disabled} onApply={(t) => setCell(i, "longitude", Number(t))} /></td>
            <td><Cell label={`Latitude of location ${i + 1}`} numeric value={typeof r.latitude === "number" ? String(r.latitude) : ""} disabled={disabled} onApply={(t) => setCell(i, "latitude", Number(t))} /></td>
            {hasX && <td><Cell label={`Column of location ${i + 1}`} numeric optional value={typeof r.x === "number" ? String(r.x) : ""} disabled={disabled} onApply={(t) => setX(i, t)} /></td>}
            <td><button className="link" disabled={disabled || rows.length <= 1} aria-label={`Remove location ${i + 1}`} title={rows.length <= 1 ? "A layer needs at least one location" : undefined}
              onClick={() => onEdit([{ op: "remove", path: [...path, i] }], `Remove location ${typeof r.name === "string" ? r.name : i + 1}`)}>remove</button></td>
          </tr>
        ))}
      </tbody>
      <tfoot><tr><td colSpan={hasX ? 5 : 4}>
        <button disabled={disabled} onClick={() => {
          const place: JsonValue = { name: "New place", longitude: 0, latitude: 0 };
          onEdit(exists ? [{ op: "insert", path, index: rows.length, value: place }] : [{ op: "set", path, value: [place] }], "Add location");
        }}>Add location</button>
      </td></tr></tfoot>
    </table>
  );
}

function Cell({ label, value, numeric, optional, disabled, onApply }: { label: string; value: string; numeric?: boolean; optional?: boolean; disabled: boolean; onApply: (t: string) => void }) {
  const [text, setText] = useState(value);
  const [bad, setBad] = useState(false);
  useEffect(() => { setText(value); setBad(false); }, [value]);
  const apply = () => {
    if (text === value) return;
    if (numeric && !(optional && text.trim() === "") && (text.trim() === "" || !Number.isFinite(Number(text)))) { setBad(true); return; }
    onApply(text);
  };
  return <input aria-label={label} aria-invalid={bad} className={bad ? "bad" : undefined} disabled={disabled} value={text} inputMode={numeric ? "decimal" : undefined}
    onChange={(e) => { setText(e.target.value); setBad(false); }} onBlur={apply} onKeyDown={(e) => { if (e.key === "Enter") apply(); }} />;
}

/** The page as the server renders it, read only; again after every save. */
function PagePreview({ file, hash, refresh }: { file: string; hash: string; refresh: number }) {
  const host = useRef<HTMLDivElement>(null);
  const [problem, setProblem] = useState<string>();
  const seq = useRef(0);
  const shownHash = useRef(hash);
  const [updating, setUpdating] = useState(false);
  useEffect(() => {
    const n = ++seq.current;
    // A changed file reaches the server only after a while (Dali files, ~12 s).
    const changed = shownHash.current !== hash;
    shownHash.current = hash;
    setUpdating(changed);
    const fetchPage = () => getText("/api/preview/map", { product: file, format: "svg" }).then((r) => {
      if (n !== seq.current || !host.current) return;
      setUpdating(false);
      if (!r.ok) { const b = r.body as { error?: string; text?: string } | undefined; setProblem(b?.error === "no-server" ? "No SmartMet Server for the preview." : b?.text ?? b?.error ?? `The page could not be rendered (${r.status})`); return; }
      const svg = sanitizeSvg(r.value);
      if (typeof svg === "string") { setProblem(svg); return; }
      const w = parseFloat(svg.getAttribute("width") ?? ""), h = parseFloat(svg.getAttribute("height") ?? "");
      if (!svg.hasAttribute("viewBox") && w > 0 && h > 0) svg.setAttribute("viewBox", `0 0 ${w} ${h}`);
      svg.setAttribute("width", "100%"); svg.removeAttribute("height");
      setProblem(undefined);
      host.current.replaceChildren(document.importNode(svg, true));
    }, (e: unknown) => { if (n === seq.current) { setUpdating(false); setProblem(e instanceof Error ? e.message : String(e)); } });
    const timer = changed ? setTimeout(() => { void fetchPage(); }, SLOW_MS) : undefined;
    if (!changed) void fetchPage();
    return () => clearTimeout(timer);
  }, [file, hash, refresh]);
  return (
    <section className="press-preview" aria-label="Page preview">
      {updating && <p className="note" role="status">Saved; the page shows the change in about 10 s…</p>}
      {problem && <p className="error" role="alert">{problem}</p>}
      <div ref={host} className="press-preview-page" />
    </section>
  );
}
