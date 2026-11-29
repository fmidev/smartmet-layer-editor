// The property panel of the press canvas: the documented settings of the selected layer (or of the product's
// `press` block) as form fields. Every change is one JSON edit of the product file.

import { createContext, useContext, useEffect, useState } from "react";
import { fieldKind, panelSettings, structSettings, type JsonEdit, type JsonPath, type JsonValue, type SettingDoc } from "@smartmet-layer-editor/core";
import { Fold } from "./Fold";

type Obj = { [k: string]: JsonValue };
const isObj = (v: JsonValue | undefined): v is Obj => typeof v === "object" && v !== null && !Array.isArray(v);
const plain = (s: string | undefined) => (s ?? "").replace(/`/g, "");

/** When given, each setting can be exposed as (or removed from) a template field of the customiser. */
export interface ExposeControl { exposed: (path: JsonPath) => boolean; toggle: (path: JsonPath, name: string) => void }
export const ExposeContext = createContext<ExposeControl | undefined>(undefined);

export interface PressPropertiesProps {
  /** what is edited: a layer (its JSON object) or the press block */
  title: string;
  value: JsonValue | undefined;
  path: JsonPath;
  /** the settings of a layer type, or of a structure */
  settings: SettingDoc[];
  readOnly?: string;
  /** only the settings given: no fields for the other keys of the value (the simple mode's template fields) */
  only?: boolean;
  /** collapsible under its title: the section's id and whether it starts open */
  fold?: { id: string; defaultOpen: boolean };
  onEdit: (edits: JsonEdit[], label: string) => void;
}

export function PressProperties({ title, value, path, settings, readOnly, only, fold, onEdit }: PressPropertiesProps) {
  const obj = isObj(value) ? value : {};
  return (
    <section className="press-props" aria-label={`Properties of ${title}`}>
      {fold
        ? <Fold id={fold.id} defaultOpen={fold.defaultOpen} title={title}>
            {readOnly && <p className="note">{readOnly}</p>}
            <Fields obj={obj} exists={isObj(value)} path={path} settings={settings} disabled={!!readOnly} onEdit={onEdit} only={only === true} />
          </Fold>
        : <>
            <h3>{title}</h3>
            {readOnly && <p className="note">{readOnly}</p>}
            <Fields obj={obj} exists={isObj(value)} path={path} settings={settings} disabled={!!readOnly} onEdit={onEdit} only={only === true} />
          </>}
    </section>
  );
}

function Fields({ obj, exists, path, settings, disabled, onEdit, only = false }: {
  obj: Obj; exists: boolean; path: JsonPath; settings: SettingDoc[]; disabled: boolean; onEdit: PressPropertiesProps["onEdit"]; only?: boolean;
}) {
  // A value set inside an object not yet in the file creates the object.
  const set = (name: string, v: JsonValue | undefined) => {
    if (v === undefined) { if (Object.hasOwn(obj, name)) onEdit([{ op: "remove", path: [...path, name] }], `Remove ${name}`); return; }
    onEdit([exists ? { op: "set", path: [...path, name], value: v } : { op: "set", path, value: { [name]: v } }], `Set ${name}`);
  };
  return (
    <dl className="press-fields">
      {settings.map((d) => <SettingField key={d.name} doc={d} value={obj[d.name]} path={[...path, d.name]} disabled={disabled} set={(v) => set(d.name, v)} onEdit={onEdit} />)}
      {!only && Object.keys(obj).filter((k) => !settings.some((d) => d.name === k) && !["layer_type", "qid", "tag", "layers", "attributes"].includes(k)).map((k) => (
        <SettingField key={k} doc={{ name: k, doc: "Not a documented setting here" }} value={obj[k]} path={[...path, k]} disabled={disabled} set={(v) => set(k, v)} onEdit={onEdit} unknown />
      ))}
    </dl>
  );
}

/** One setting as a form field (a nested form for a documented structure). */
export function SettingField({ doc, value, path, disabled, set, onEdit, unknown, labelText }: {
  doc: SettingDoc; value: JsonValue | undefined; path: JsonPath; disabled: boolean; set: (v: JsonValue | undefined) => void;
  onEdit: PressPropertiesProps["onEdit"]; unknown?: boolean; labelText?: string;
}) {
  const expose = useContext(ExposeContext);
  const f = fieldKind(doc);
  const id = `pf-${path.join("-")}`;
  const tip = `${plain(doc.type)}${doc.default ? ` — default ${plain(doc.default)}` : ""}\n${plain(doc.doc)}`;
  const on = expose?.exposed(path) ?? false;
  const label = (
    <dt>
      {expose && !disabled && <button className="icon star" aria-pressed={on} aria-label={`${on ? "Remove" : "Add"} ${doc.name} ${on ? "from" : "to"} the template`}
        title={on ? "A template field: shown in the customiser" : "Show in the template customiser"} onClick={() => expose.toggle(path, doc.name)}>{on ? "★" : "☆"}</button>}
      <label htmlFor={id} title={tip} className={unknown ? "warn" : undefined}>{labelText ?? doc.name}</label>
    </dt>
  );
  if (f.kind === "struct" && (value === undefined || isObj(value))) {
    return (
      <>
        {label}
        <dd>
          <details open={value !== undefined}>
            <summary id={id}>{value === undefined ? <span className="note">not set</span> : <span className="note">{Object.keys(value).length} set</span>}</summary>
            <Fields obj={isObj(value) ? value : {}} exists={value !== undefined} path={path} settings={structSettings(f.struct)} disabled={disabled} onEdit={onEdit} />
            {value !== undefined && !disabled && <button className="link" onClick={() => set(undefined)}>Remove {doc.name}</button>}
          </details>
        </dd>
      </>
    );
  }
  let input: React.ReactNode;
  if (f.kind === "bool") {
    input = (
      <select id={id} disabled={disabled} value={value === true ? "true" : value === false ? "false" : ""}
        onChange={(e) => set(e.target.value === "" ? undefined : e.target.value === "true")}>
        <option value="">{doc.default ? `(default ${plain(doc.default)})` : "(not set)"}</option>
        <option value="true">true</option><option value="false">false</option>
      </select>
    );
  } else if (f.kind === "enum") {
    input = <EnumField id={id} disabled={disabled} value={value} values={f.values} docs={f.docs} other={f.other === true} tip={tip}
      placeholder={doc.default ? `(default ${plain(doc.default)})` : "(not set)"} set={set} />;
  } else if (f.kind === "number" || f.kind === "string" || ((f.kind === "struct" || f.kind === "json") && typeof value === "string")) {
    // a struct-or-string or string-or-array setting holding a string (the format of a time cell, a json: include)
    // is edited as text
    input = <TextField id={id} disabled={disabled} value={value} numeric={f.kind === "number" ? (f.integer ? "int" : "num") : undefined} placeholder={plain(doc.default)} set={set} />;
    if (doc.unit === "minutes" && typeof value === "number" && value !== 0)
      input = <span className="with-unit">{input}<span className="note">= {Math.abs(value) % 60 === 0 ? `${value / 60} h` : `${Math.round((value / 60) * 10) / 10} h`}</span></span>;
    else if (doc.unit === "km/pixel") input = <span className="with-unit">{input}<span className="note">km/pixel</span></span>;
  } else {
    input = <JsonField id={id} disabled={disabled} value={value} set={set} />;
  }
  return <>{label}<dd>{input}</dd></>;
}

/** A menu of documented values, each described; with `other`, a name outside the list is typed as text. */
function EnumField({ id, value, values, docs, other, tip, placeholder, disabled, set }: {
  id: string; value: JsonValue | undefined; values: string[]; docs: Record<string, string> | undefined; other: boolean; tip: string;
  placeholder: string; disabled: boolean; set: (v: JsonValue | undefined) => void;
}) {
  const v = typeof value === "string" ? value : "";
  const outside = v !== "" && !values.includes(v);
  const [typing, setTyping] = useState(other && outside);
  useEffect(() => { setTyping(other && outside); }, [v]); // eslint-disable-line react-hooks/exhaustive-deps
  if (typing) {
    return (
      <span className="enum-other">
        <TextField id={id} disabled={disabled} value={value} placeholder={placeholder} set={set} />
        <button className="link" disabled={disabled} onClick={() => setTyping(false)}>Choose from the list</button>
      </span>
    );
  }
  const OTHER = "\u0000other";
  return (
    <>
      <select id={id} disabled={disabled} value={v} title={tip} onChange={(e) => {
        if (e.target.value === OTHER) { setTyping(true); return; }
        set(e.target.value === "" ? undefined : e.target.value);
      }}>
        <option value="">{placeholder}</option>
        {[...values, ...(outside ? [v] : [])].map((x) => <option key={x} value={x} {...(docs?.[x] ? { title: docs[x] } : {})}>{x}</option>)}
        {other && <option value={OTHER}>Other…</option>}
      </select>
      {docs?.[v] && <span className="note enum-doc">{docs[v]}</span>}
    </>
  );
}

/** A text or number input applied on Enter or blur; empty removes the setting. */
function TextField({ id, value, numeric, placeholder, disabled, set }: {
  id: string; value: JsonValue | undefined; numeric?: "int" | "num"; placeholder: string; disabled: boolean; set: (v: JsonValue | undefined) => void;
}) {
  const shown = value === undefined ? "" : typeof value === "string" || typeof value === "number" ? String(value) : JSON.stringify(value);
  const [text, setText] = useState(shown);
  const [bad, setBad] = useState(false);
  useEffect(() => { setText(shown); setBad(false); }, [shown]);
  const apply = () => {
    if (text === shown) return;
    if (text.trim() === "") { set(undefined); return; }
    if (numeric) {
      const n = Number(text);
      if (!Number.isFinite(n) || (numeric === "int" && !Number.isInteger(n))) { setBad(true); return; }
      set(n);
    } else set(text);
  };
  return <input id={id} className={bad ? "bad" : undefined} aria-invalid={bad} disabled={disabled} value={text} placeholder={placeholder}
    inputMode={numeric ? "decimal" : undefined} onChange={(e) => { setText(e.target.value); setBad(false); }} onBlur={apply}
    onKeyDown={(e) => { if (e.key === "Enter") apply(); if (e.key === "Escape") setText(shown); }} />;
}

/** Arrays, free objects and mixed types: JSON text, applied on blur when valid. */
function JsonField({ id, value, disabled, set }: { id: string; value: JsonValue | undefined; disabled: boolean; set: (v: JsonValue | undefined) => void }) {
  const shown = value === undefined ? "" : JSON.stringify(value, null, 1);
  const [text, setText] = useState(shown);
  const [bad, setBad] = useState<string>();
  useEffect(() => { setText(shown); setBad(undefined); }, [shown]);
  const apply = () => {
    if (text === shown) return;
    if (text.trim() === "") { set(undefined); return; }
    try { set(JSON.parse(text) as JsonValue); } catch (e) { setBad(e instanceof Error ? e.message : "Not JSON"); }
  };
  const rows = Math.min(12, Math.max(1, text.split("\n").length));
  return (
    <>
      <textarea id={id} className={bad ? "bad" : undefined} aria-invalid={!!bad} disabled={disabled} rows={rows} spellCheck={false}
        value={text} onChange={(e) => { setText(e.target.value); setBad(undefined); }} onBlur={apply} />
      {bad && <span className="error" role="alert">{bad}</span>}
    </>
  );
}

/** The press block settings of the product (`press`), from the schema. */
export const pressBlockSettings = (): SettingDoc[] => structSettings("Press");
export { panelSettings };
