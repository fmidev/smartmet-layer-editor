// The customer settings file of a press product (press.settings, press-layers.md §9.6): its switches, which
// conditions test, and its variables. Every change is one edit of that file; a missing file can be created.

import { Fragment, useCallback, useEffect, useState } from "react";
import { parseJsonDoc, type JsonEdit, type JsonValue } from "@smartmet-layer-editor/core";
import type { FileDto, PressVariablesDto } from "@smartmet-layer-editor/server/dto";
import { api, ApiError } from "../api";
import { saveBatch } from "../edit/session";
import { Fold } from "./Fold";

type Obj = { [k: string]: JsonValue };
const isObj = (v: JsonValue | undefined): v is Obj => typeof v === "object" && v !== null && !Array.isArray(v);
/** The switch names qdpress products use (press-layers.md §9.6). */
const KNOWN_SWITCHES = ["snow_season", "winter_time", "summer", "pollen_season"];
const RANGE = /^\d{4}-\d{4}$/;

/** The checkout path of the settings file, or a reason it cannot be used. */
export function settingsFilePath(productFile: string, setting: string): string | { error: string } {
  const m = /^dali\/customers\/([^/]+)\//.exec(productFile);
  if (!m) return { error: "The product is not in a Dali customer directory" };
  if (setting === "" || setting.startsWith("/") || setting.split("/").includes("..")) return { error: "press.settings must be a path inside the customer directory" };
  if (!setting.endsWith(".json")) return { error: "press.settings must name a .json file" };
  return `dali/customers/${m[1]}/${setting}`;
}

export function PressSettingsFile({ productFile, setting, notify }: { productFile: string; setting: string; notify: (n: { kind: "error" | "note"; text: string }) => void }) {
  const where = settingsFilePath(productFile, setting);
  const file = typeof where === "string" ? where : undefined;
  const [dto, setDto] = useState<FileDto | "missing">();
  const [busy, setBusy] = useState(false);
  const [newSwitch, setNewSwitch] = useState("");
  const [newVar, setNewVar] = useState("");
  // what each variable separates in the customer's symbol mappings
  const customer = /^dali\/customers\/([^/]+)\//.exec(productFile)?.[1];
  const [uses, setUses] = useState<PressVariablesDto["variables"]>();
  useEffect(() => {
    if (!customer) return;
    let live = true;
    api<PressVariablesDto>("/api/press/variables", { customer }).then((d) => { if (live) setUses(d && typeof d.variables === "object" ? d.variables : undefined); }, () => undefined);
    return () => { live = false; };
  }, [customer]);
  const useText = (name: string): string => {
    const list = uses?.[name];
    if (!uses) return "";
    if (!list || list.length === 0) return "not used in the customer's symbol mappings";
    const few = (names: string[]) => names.slice(0, 3).join(", ") + (names.length > 3 ? "…" : "");
    return list.map((u) => `${u.parameter}: ${[u.below.length ? `below ${few(u.below)}` : "", u.above.length ? `from it ${few(u.above)}` : ""].filter(Boolean).join("; ")} (${u.mappings} mapping${u.mappings === 1 ? "" : "s"})`).join(" · ");
  };

  const load = useCallback(() => {
    if (!file) return;
    api<FileDto>("/api/file", { file }).then(setDto, (e: unknown) => {
      if (e instanceof ApiError && e.status === 404) setDto("missing");
      else notify({ kind: "error", text: e instanceof Error ? e.message : String(e) });
    });
  }, [file]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { setDto(undefined); load(); }, [load]);

  if (typeof where !== "string") return <p className="error">{where.error}</p>;
  if (dto === undefined) return <p className="note">Reading {where}…</p>;

  const missing = dto === "missing";
  const root = missing ? {} : dto.text === undefined ? undefined : parseJsonDoc(dto.text).value;
  if (!missing && !isObj(root ?? undefined)) return <p className="error">{where} is not a JSON object; edit it as a file.</p>;
  const doc = root as Obj;
  const switches = isObj(doc.switches) ? doc.switches : {};
  const variables = isObj(doc.variables) ? doc.variables : {};

  /** One edit: creates the file ({}) first when it is missing, and a missing switches/variables object. */
  const edit = async (section: "switches" | "variables", name: string, value: JsonValue | undefined, label: string) => {
    const sec = section === "switches" ? switches : variables;
    const edits: JsonEdit[] = value === undefined
      ? [{ op: "remove", path: [section, name] }]
      : isObj(doc[section]) ? [{ op: "set", path: [section, name], value }] : [{ op: "set", path: [section], value: { ...sec, [name]: value } }];
    setBusy(true);
    try {
      const out = await saveBatch({ edits: [missing ? { file: where, baseHash: "", create: "{\n}\n", json: edits } : { file: where, baseHash: dto.hash!, json: edits }], label });
      if (out.kind !== "saved") notify({ kind: "error", text: out.kind === "conflict" ? "The settings file changed meanwhile; it was read again." : out.kind === "refused" ? out.reason : out.message });
      load();
    } finally { setBusy(false); }
  };

  const setSwitch = (name: string, sw: Obj) => edit("switches", name, sw, `Switch ${name}`);
  const datesText = (v: JsonValue | undefined) => (Array.isArray(v) ? v.filter((d) => typeof d === "string").join(", ") : "");

  return (
    <section className="press-settings" aria-label="Customer settings">
      <Fold id="customer-settings" defaultOpen title={<>Customer settings <span className="note">{where}{missing ? " (not created yet: all switches use their defaults)" : ""}</span></>}>
      <table className="press-switches">
        <thead><tr><th>Switch</th><th>Value</th><th>Default dates (ddmm-ddmm)</th><th /></tr></thead>
        <tbody>
          {Object.entries(switches).map(([name, sw]) => {
            const o = isObj(sw) ? sw : {};
            const value = typeof o.value === "string" ? o.value : "default";
            return (
              <tr key={name}>
                <td>{name}</td>
                <td>
                  <select aria-label={`Value of ${name}`} disabled={busy} value={value}
                    onChange={(e) => { void setSwitch(name, { ...o, value: e.target.value }); }}>
                    <option value="default">default</option><option value="on">on</option><option value="off">off</option>
                  </select>
                </td>
                <td>
                  <DatesField label={`Default dates of ${name}`} disabled={busy} value={datesText(o.default_dates)} onApply={(ranges) => {
                    const next: Obj = { ...o };
                    if (ranges.length === 0) delete next.default_dates; else next.default_dates = ranges;
                    void setSwitch(name, next);
                  }} notify={notify} />
                </td>
                <td><button className="link" disabled={busy} aria-label={`Remove switch ${name}`} onClick={() => { void edit("switches", name, undefined, `Remove switch ${name}`); }}>remove</button></td>
              </tr>
            );
          })}
        </tbody>
      </table>
      <p className="press-add">
        <input list="press-known-switches" aria-label="New switch name" placeholder="switch name" value={newSwitch} onChange={(e) => setNewSwitch(e.target.value)} />
        <datalist id="press-known-switches">{KNOWN_SWITCHES.filter((k) => !Object.hasOwn(switches, k)).map((k) => <option key={k} value={k} />)}</datalist>
        <button disabled={busy || newSwitch.trim() === "" || Object.hasOwn(switches, newSwitch.trim())}
          onClick={() => { const n = newSwitch.trim(); setNewSwitch(""); void setSwitch(n, { value: "default" }); }}>Add switch</button>
      </p>
      <Fold id="variables" className="press-variables-fold" defaultOpen={false} title={`Variables (${Object.keys(variables).length})`}>
      <p className="note">Variables are limits that the symbol mappings use (<code>"$name"</code> in a rule&apos;s range): they decide which weather symbol is drawn, e.g. light or heavy rain.</p>
      <table className="press-variables">
        <thead><tr><th>Variable</th><th>Value</th><th /></tr></thead>
        <tbody>
          {Object.entries(variables).map(([name, v]) => (<Fragment key={name}>
            <tr>
              <td>{name}</td>
              <td><NumberField label={`Value of ${name}`} disabled={busy} value={typeof v === "number" ? v : undefined} onApply={(n) => { void edit("variables", name, n, `Variable ${name}`); }} /></td>
              <td><button className="link" disabled={busy} aria-label={`Remove variable ${name}`} onClick={() => { void edit("variables", name, undefined, `Remove variable ${name}`); }}>remove</button></td>
            </tr>
            {uses && <tr className="press-variable-use-row"><td colSpan={3} className="note press-variable-use" aria-label={`Use of ${name}`}>{useText(name)}</td></tr>}
          </Fragment>))}
        </tbody>
      </table>
      <p className="press-add">
        <input aria-label="New variable name" placeholder="variable name" value={newVar} onChange={(e) => setNewVar(e.target.value)} />
        <button disabled={busy || newVar.trim() === "" || Object.hasOwn(variables, newVar.trim())}
          onClick={() => { const n = newVar.trim(); setNewVar(""); void edit("variables", n, 0, `Variable ${n}`); }}>Add variable</button>
      </p>
      </Fold>
      </Fold>
    </section>
  );
}

/** Date ranges as "ddmm-ddmm, ddmm-ddmm", applied on Enter or blur. */
function DatesField({ label, value, disabled, onApply, notify }: { label: string; value: string; disabled: boolean; onApply: (r: string[]) => void; notify: (n: { kind: "error"; text: string }) => void }) {
  const [text, setText] = useState(value);
  useEffect(() => setText(value), [value]);
  const apply = () => {
    if (text === value) return;
    const ranges = text.split(/[,\s]+/).filter((r) => r !== "");
    const bad = ranges.find((r) => !RANGE.test(r));
    if (bad) { notify({ kind: "error", text: `${bad} is not a ddmm-ddmm range` }); return; }
    onApply(ranges);
  };
  return <input aria-label={label} disabled={disabled} value={text} placeholder="0112-2802" onChange={(e) => setText(e.target.value)} onBlur={apply} onKeyDown={(e) => { if (e.key === "Enter") apply(); }} />;
}

function NumberField({ label, value, disabled, onApply }: { label: string; value: number | undefined; disabled: boolean; onApply: (n: number) => void }) {
  const shown = value === undefined ? "" : String(value);
  const [text, setText] = useState(shown);
  useEffect(() => setText(shown), [shown]);
  const apply = () => { const n = Number(text); if (text !== shown && text.trim() !== "" && Number.isFinite(n)) onApply(n); };
  return <input aria-label={label} disabled={disabled} inputMode="decimal" value={text} onChange={(e) => setText(e.target.value)} onBlur={apply} onKeyDown={(e) => { if (e.key === "Enter") apply(); }} />;
}
