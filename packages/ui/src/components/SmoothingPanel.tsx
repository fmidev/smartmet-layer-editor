// The smoothing of an isoband, isoline or isolabel layer in pipeline order: the grid (smoother,
// sampling), the cells (subdivide) and the contours (filter). Each setting has a form generated from
// the plugin reference's structure (core structSchema) with the values the plugin accepts (core
// allowedValues), presets, and Apply / Remove. A change is one /api/edit batch on the file the
// setting is written in, or on the layer object's file when it is not set: one undo step.
import { useEffect, useMemo, useRef, useState } from "react";
import { allowedValues, KNOWN_GRID_CELLS_M, printedStylePresets, SMOOTHING_PRESETS, smoothingEdits, structSchema, type JsonPath, type JsonValue, type PrintedStylePreset, type SettingDoc } from "@smartmet-layer-editor/core";
import type { SmoothingDto, SmoothingSettingDto } from "@smartmet-layer-editor/server/dto";
import { api, ApiError } from "../api";
import { saveBatch } from "../edit/session";
import { formatRoute } from "../route";
import { useHelpTopic } from "../help/Help";
import { IssueList } from "./IssueList";
import type { Change } from "./ProductView";

export interface SmoothingTargetRef {
  product: string;
  layer: JsonPath;
  variant?: number;
}

type Setting = SmoothingSettingDto["setting"];

/** The structure whose members a setting's form shows; undefined for a plain number. */
const STRUCT: Partial<Record<Setting, string>> = { smoother: "Smoother", sampling: "Sampling", filter: "Isofilter" };

const STAGES: { title: string; doc: string; settings: Setting[] }[] = [
  { title: "1. Grid", doc: "The data is smoothed (or resampled) before contouring.", settings: ["smoother", "sampling"] },
  { title: "2. Cells", doc: "Level curves follow the bilinear surface inside large grid cells.", settings: ["subdivide", "subdivide_min_cell_pixels"] },
  { title: "3. Contours", doc: "The contour lines are smoothed after contouring, in pixels.", settings: ["filter"] },
];

const SCALAR_DOCS: Partial<Record<Setting, string>> = {
  subdivide: "0 off, or 2..10 samples per cell edge segment",
  subdivide_min_cell_pixels: "turn subdivision off when cells are smaller than this many pixels (default 2)",
};

/** The form value of one member, as typed. */
type Fields = Record<string, string>;

const isPlain = (v: JsonValue | undefined): v is Record<string, JsonValue> => v !== null && typeof v === "object" && !Array.isArray(v);
const numeric = (t: string | undefined) => /\b(int|integer|double|number|float)\b/i.test(t ?? "");
const boolean = (t: string | undefined) => /\bbool(ean)?\b/i.test(t ?? "");

/** The members a form edits: scalar ones (objects such as bezier's object form stay as written). */
function formMembers(struct: string): SettingDoc[] {
  return Object.values(structSchema(struct)?.settings ?? {}).filter((d) => numeric(d.type) || boolean(d.type) || /string/i.test(d.type ?? "") || allowedValues(struct, d.name) !== undefined);
}

function toFields(v: JsonValue | undefined): Fields {
  const out: Fields = {};
  if (isPlain(v)) for (const [k, x] of Object.entries(v)) if (x === null || typeof x !== "object") out[k] = String(x);
  return out;
}

/** The value of a struct form: typed members, empty ones left out; members the form does not show are kept. */
function fromFields(struct: string, f: Fields, current: JsonValue | undefined): JsonValue | undefined {
  const out: Record<string, JsonValue> = {};
  const docs = structSchema(struct)?.settings ?? {};
  if (isPlain(current)) for (const [k, x] of Object.entries(current)) if (x !== null && typeof x === "object") out[k] = x;
  for (const [k, raw] of Object.entries(f)) {
    const s = raw.trim();
    if (s === "") continue;
    const t = docs[k]?.type;
    if (boolean(t) && (s === "true" || s === "false")) out[k] = s === "true";
    else if (numeric(t) && Number.isFinite(Number(s))) out[k] = Number(s);
    else out[k] = s;
  }
  return Object.keys(out).length === 0 ? undefined : out;
}

const fileLink = (file: string, line?: number) => <a href={formatRoute({ view: "file", file, ...(line !== undefined ? { line } : {}) })}>{file}{line !== undefined ? `:${line}` : ""}</a>;

function SettingEditor({ s, dto, busy, onSave, printed = [] }: { s: SmoothingSettingDto; dto: SmoothingDto; busy: boolean; onSave: (s: SmoothingSettingDto, value: JsonValue | undefined, label: string) => void; printed?: PrintedStylePreset[] }) {
  const struct = STRUCT[s.setting];
  const [fields, setFields] = useState<Fields>(() => toFields(s.value));
  const [scalar, setScalar] = useState(() => (s.value === undefined || isPlain(s.value) ? "" : String(s.value)));
  useEffect(() => { setFields(toFields(s.value)); setScalar(s.value === undefined || isPlain(s.value) ? "" : String(s.value)); }, [JSON.stringify(s.value)]); // eslint-disable-line react-hooks/exhaustive-deps

  const next: JsonValue | undefined = struct
    ? fromFields(struct, fields, s.value)
    : scalar.trim() === "" ? undefined : Number.isFinite(Number(scalar)) ? Number(scalar) : scalar.trim();
  const changed = JSON.stringify(next) !== JSON.stringify(s.value);
  const presets = SMOOTHING_PRESETS.filter((p) => p.setting === s.setting);
  const locked = busy || s.readOnly !== undefined || s.target === undefined;
  const id = (m: string) => `smooth-${s.setting}-${m}`;

  return (
    <section className="smooth-setting" aria-label={s.setting}>
      <h4><code>{s.setting}</code>{" "}
        <span className="note">{s.source ? <>written in {fileLink(s.source.file, s.source.line)}{s.source.via ? ` (via ${s.source.via})` : ""}</> : "not set"}</span>
      </h4>
      {s.readOnly && <p className="note" role="status">{s.readOnly}</p>}
      {printed.length > 0 && (
        <div className="smooth-presets" role="group" aria-label={`${s.setting} printed style`}>
          {printed.map((p) => (
            <button key={p.name} title={`${p.basis}: ${p.doc}${p.evidence ? ` (${p.evidence})` : ""}`} disabled={locked || (p.value === null && s.value === undefined)}
              onClick={() => (p.value === null ? onSave(s, undefined, `Remove ${s.setting} (printed style)`) : struct ? setFields(toFields(p.value)) : setScalar(String(p.value)))}>
              <span className="suggest-basis">{p.basis}</span>{p.name}</button>
          ))}
        </div>
      )}
      {presets.length > 0 && (
        <div className="smooth-presets" role="group" aria-label={`${s.setting} presets`}>
          {presets.map((p) => (
            <button key={p.name} title={p.doc} disabled={locked} onClick={() => (struct ? setFields(toFields(p.value)) : setScalar(String(p.value)))}>{p.name}</button>
          ))}
        </div>
      )}
      {struct ? (
        <div className="smooth-form">
          {formMembers(struct).map((d) => {
            const allowed = allowedValues(struct, d.name);
            const v = fields[d.name] ?? "";
            const set = (x: string) => setFields((f) => ({ ...f, [d.name]: x }));
            const objectValue = isPlain(s.value) && isPlain(s.value[d.name] as JsonValue);
            return (
              <label key={d.name} htmlFor={id(d.name)} title={d.doc}>
                <span>{d.name}</span>
                {objectValue ? <span className="note">object (edit in Raw)</span>
                  : allowed ? (
                    <select id={id(d.name)} value={v} disabled={locked} onChange={(e) => set(e.target.value)}>
                      <option value="">{d.default && d.default !== "-" ? `(default ${d.default})` : "(not set)"}</option>
                      {[...new Set([...allowed.values.filter((x) => !allowed.unimplemented?.includes(x)), ...(v !== "" ? [v] : [])])].map((x) => <option key={x} value={x}>{x}</option>)}
                    </select>
                  ) : boolean(d.type) ? (
                    <select id={id(d.name)} value={v} disabled={locked} onChange={(e) => set(e.target.value)}>
                      <option value="">{d.default && d.default !== "-" ? `(default ${d.default})` : "(not set)"}</option>
                      <option value="true">true</option>
                      <option value="false">false</option>
                    </select>
                  ) : (
                    <input id={id(d.name)} type={numeric(d.type) ? "number" : "text"} step="any" value={v} disabled={locked}
                      placeholder={d.default && d.default !== "-" ? d.default : ""} onChange={(e) => set(e.target.value)} />
                  )}
              </label>
            );
          })}
        </div>
      ) : (
        <div className="smooth-form">
          <label htmlFor={id("value")}>
            <span>value</span>
            <input id={id("value")} type="number" step="any" value={scalar} disabled={locked} onChange={(e) => setScalar(e.target.value)} />
            <span className="note">{SCALAR_DOCS[s.setting]}</span>
          </label>
        </div>
      )}
      <div className="smooth-actions">
        <button disabled={locked || !changed || next === undefined} onClick={() => onSave(s, next, `${s.value === undefined ? "Set" : "Change"} ${s.setting}`)}>Apply</button>
        <button disabled={locked || s.value === undefined} onClick={() => onSave(s, undefined, `Remove ${s.setting}`)}>Remove</button>
        {changed && <button disabled={busy} onClick={() => { setFields(toFields(s.value)); setScalar(s.value === undefined || isPlain(s.value) ? "" : String(s.value)); }}>Reset</button>}
        {s.target && dto.usedBy?.[s.target.file] && dto.usedBy[s.target.file].length > 1 && (
          <span className="note">{s.target.file} is used by {dto.usedBy[s.target.file].length} products</span>
        )}
      </div>
    </section>
  );
}

export function SmoothingPanel({ target, change, onClose }: { target: SmoothingTargetRef; change: Change; onClose?: () => void }) {
  useHelpTopic("smoothing");
  const [dto, setDto] = useState<SmoothingDto>();
  const [problem, setProblem] = useState<string>();
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ kind: "note" | "error"; text: string }>();
  const [confirm, setConfirm] = useState<{ s: SmoothingSettingDto; value: JsonValue | undefined; label: string }>();
  const seq = useRef(0);
  const key = JSON.stringify(target);

  const load = () => {
    const n = ++seq.current;
    const params: Record<string, string> = { product: target.product, layer: JSON.stringify(target.layer), ...(target.variant !== undefined ? { variant: String(target.variant) } : {}) };
    return api<SmoothingDto>("/api/smoothing", params).then((d) => { if (n === seq.current) { setDto(d); setProblem(undefined); } },
      (e: unknown) => { if (n === seq.current) { setDto(undefined); setProblem(e instanceof ApiError && e.status === 404 ? "No smoothing settings for this layer" : e instanceof Error ? e.message : String(e)); } });
  };
  useEffect(() => { setDto(undefined); setMessage(undefined); setConfirm(undefined); void load(); return () => { seq.current++; }; }, [key]); // eslint-disable-line react-hooks/exhaustive-deps
  const lastSeq = useRef(change.seq);
  useEffect(() => {
    if (change.seq === lastSeq.current) return;
    lastSeq.current = change.seq;
    if (!dto || !change.files || change.files.some((f) => f in dto.hashes || f === dto.product)) void load();
  }, [change]); // eslint-disable-line react-hooks/exhaustive-deps

  const byName = useMemo(() => new Map((dto?.settings ?? []).map((s) => [s.setting, s])), [dto]);
  // the printed-style presets of the parameter: rule 9.8 needs the grid cell and the map scale
  const [cellText, setCellText] = useState("");
  const [mppText, setMppText] = useState("");
  useEffect(() => {
    setCellText(dto?.producer !== undefined && KNOWN_GRID_CELLS_M[dto.producer] !== undefined ? String(KNOWN_GRID_CELLS_M[dto.producer]) : "");
    setMppText(dto?.metresPerPixel !== undefined ? String(Math.round(dto.metresPerPixel)) : "");
  }, [dto?.producer, dto?.metresPerPixel]);
  const positive = (t: string) => { const n = Number(t); return t.trim() !== "" && n > 0 ? n : undefined; };
  const printed = useMemo(() => printedStylePresets(dto?.parameter, dto?.producer, {
    ...(positive(cellText) !== undefined ? { cellM: positive(cellText)! } : {}), ...(positive(mppText) !== undefined ? { metresPerPixel: positive(mppText)! } : {}),
  }), [dto?.parameter, dto?.producer, cellText, mppText]);

  if (problem) return <div className="smoothing-panel"><p className="error" role="alert">{problem}</p>{onClose && <button onClick={onClose}>Close</button>}</div>;
  if (!dto) return <div className="smoothing-panel"><p className="note">Loading smoothing…</p></div>;

  const send = async (s: SmoothingSettingDto, value: JsonValue | undefined, label: string) => {
    const t = s.target;
    const base = t === undefined ? undefined : dto.hashes[t.file];
    if (t === undefined || base === undefined) { setMessage({ kind: "error", text: "The file is not known as loaded; reloaded, try again" }); void load(); return; }
    const edits = smoothingEdits({ ok: true, ...t, ...(s.value !== undefined ? { current: s.value } : {}) }, value);
    if (edits.length === 0) return;
    setBusy(true); setMessage(undefined);
    try {
      const out = await saveBatch({ edits: [{ file: t.file, baseHash: base, json: edits }], label });
      if (out.kind === "saved") setMessage({ kind: "note", text: `${label} (undo in History)` });
      else if (out.kind === "conflict") setMessage({ kind: "error", text: `${out.conflict.file} changed on disk; reloaded, try again` });
      else setMessage({ kind: "error", text: out.kind === "refused" ? out.reason : out.message });
      if (out.kind === "saved" || out.kind === "conflict") void load();
    } finally { setBusy(false); }
  };
  /** Asks first when the file is shared by other products. */
  const save = (s: SmoothingSettingDto, value: JsonValue | undefined, label: string) => {
    const users = s.target ? dto.usedBy?.[s.target.file] ?? [] : [];
    if (users.length > 1) setConfirm({ s, value, label });
    else void send(s, value, label);
  };

  return (
    <div className="smoothing-panel">
      <header className="scale-head">
        <h3>Smoothing — {dto.layerType} layer</h3>
        <span className="note">layer {fileLink(dto.layerSource.file, dto.layerSource.line)}{dto.source ? `, source ${dto.source}` : ""}</span>
        {onClose && <button onClick={onClose}>Close smoothing</button>}
      </header>
      {target.variant !== undefined && (
        <p className="note variant-note">A variant is selected: these edits change the layer itself, for all variants.</p>
      )}
      {dto.settings.some((s) => s.target?.via === "ref") && (
        <p className="note" role="note">This layer is copied by ref:; edits change the original, and every copy of it.</p>
      )}
      {confirm && confirm.s.target && (
        <div className="confirm" role="alertdialog" aria-label="Shared file">
          <p>{confirm.s.target.file} is used by {dto.usedBy![confirm.s.target.file].length} products:{" "}
            {dto.usedBy![confirm.s.target.file].map((u, i) => <span key={u.file}>{i > 0 ? ", " : ""}{u.name}</span>)}. The change applies to all of them.</p>
          <button onClick={() => { const c = confirm; setConfirm(undefined); void send(c.s, c.value, c.label); }}>Change for all</button>
          <button onClick={() => setConfirm(undefined)}>Cancel</button>
        </div>
      )}
      {message && <p className={message.kind === "error" ? "error" : "note"} role={message.kind === "error" ? "alert" : "status"}>{message.text}</p>}
      <IssueList issues={dto.issues} productFile={dto.product} />
      {printed.parameterClass && (
        <section className="smooth-printed" aria-label="Printed style">
          <h4>Printed style for {dto.parameter} <span className="note">reproduces the qdpress/shape2ps maps; not a claim of accuracy</span></h4>
          {printed.presets.some((p) => p.setting === "smoother") || printed.missing ? (
            <div className="smooth-form">
              <label><span>grid cell (m)</span><input aria-label="Grid cell metres" type="number" min={1} value={cellText} onChange={(e) => setCellText(e.target.value)} /></label>
              <label><span>metres per pixel</span><input aria-label="Metres per pixel" type="number" min={0} step="any" value={mppText} onChange={(e) => setMppText(e.target.value)} /></label>
            </div>
          ) : null}
          {printed.missing && <p className="note">Rule 9.8 box smoother: {printed.missing}{/^The /.test(printed.missing) ? " is needed." : ""}</p>}
          {printed.presets.length > 0 && <p className="note">Use the printed-style buttons below, then Apply.</p>}
        </section>
      )}
      {STAGES.map((st) => (
        <section key={st.title} className="smooth-stage" aria-label={st.title}>
          <h4>{st.title} <span className="note">{st.doc}</span></h4>
          {st.settings.map((n) => {
            const s = byName.get(n);
            return s ? <SettingEditor key={n} s={s} dto={dto} busy={busy} onSave={save} printed={printed.presets.filter((p) => p.setting === n)} /> : null;
          })}
        </section>
      ))}
    </div>
  );
}
