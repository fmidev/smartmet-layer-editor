// Press blocks (press blocks design 2026-11-26): "Add block" (a weather map, a contour map or a superblock of the
// customer) and the forms of the selected block. What a block can name — area presets, symbol sets with a mapping,
// isoband scales, superblock definitions — comes from /api/press/blocks.

import { useEffect, useState, type ReactNode } from "react";
import { MAP_SHOW, MAP_TOWNS, parseParameter, superblockProblems, type JsonEdit, type JsonPath, type JsonValue, type SuperblockParameter } from "@smartmet-layer-editor/core";
import type { PressBlocksDto } from "@smartmet-layer-editor/server/dto";
import { api } from "../api";
import { formatRoute } from "../route";
import { useHelpTopic } from "../help/Help";

type Obj = { [k: string]: JsonValue };
const isObj = (v: JsonValue | undefined): v is Obj => typeof v === "object" && v !== null && !Array.isArray(v);
type Edit = (edits: JsonEdit[], label: string) => void;

/** The block resources of a customer (undefined while loading; a problem text when they cannot be read). */
export function usePressBlocks(customer: string | undefined, reload = 0): PressBlocksDto | string | undefined {
  const [dto, setDto] = useState<PressBlocksDto | string>();
  useEffect(() => {
    if (!customer) { setDto("This product is not in a Dali customer directory"); return; }
    let live = true;
    setDto(undefined);
    Promise.resolve().then(() => api<PressBlocksDto>("/api/press/blocks", { customer })).then((d) => { if (live) setDto(d ?? "No answer about the blocks"); },
      (e: unknown) => { if (live) setDto(e instanceof Error ? e.message : String(e)); });
    return () => { live = false; };
  }, [customer, reload]);
  return dto;
}

export type BlockChoice =
  | { kind: "map"; area?: string; towns: boolean; symbols?: string; contour?: { parameter: string; isobands?: string } }
  | { kind: "superblock"; definition: string };

type MapPreset = "symbols" | "contours" | "both";

/** The "Add block" dialog: a weather map (symbols and temperatures, contours, or both) or a superblock. */
export function PressAddBlock({ customer, blocks, onAdd, onCancel }: {
  customer: string; blocks: PressBlocksDto | string | undefined; onAdd: (c: BlockChoice) => void; onCancel: () => void;
}) {
  const [kind, setKind] = useState<BlockChoice["kind"]>("map");
  const [preset, setPreset] = useState<MapPreset>("symbols");
  const [area, setArea] = useState("");
  const [symbols, setSymbols] = useState("");
  const [isobands, setIsobands] = useState("");
  const [parameter, setParameter] = useState("Temperature");
  const [definition, setDefinition] = useState("");
  const dto = typeof blocks === "object" ? blocks : undefined;
  const areas = dto?.areas.filter((a) => !a.problem) ?? [];
  const sets = dto?.symbolSets.filter((s) => !s.problem) ?? [];
  const supers = dto?.superblocks.filter((s) => !s.problem) ?? [];
  useEffect(() => {
    if (!dto) return;
    setArea((a) => a || (areas[0]?.name ?? ""));
    setSymbols((s) => s || (sets[0]?.set ?? ""));
    setIsobands((i) => i || (dto.isobands.find((x) => x.name === "temperature")?.value ?? dto.isobands[0]?.value ?? ""));
    setDefinition((d) => d || (supers[0]?.name ?? ""));
  }, [dto]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") { e.stopPropagation(); onCancel(); } };
    document.addEventListener("keydown", onKey, true);
    return () => document.removeEventListener("keydown", onKey, true);
  }, [onCancel]);

  const towns = kind === "map" && preset !== "contours", contours = kind === "map" && preset !== "symbols";
  const missing = contours && !area ? `Contours need an area preset: ${customer} has none (areas/<name>.json)`
    : contours && !isobands ? `Contours need colours: ${customer} has no isoband scales (layers/isobands/<name>.json)`
    : kind === "superblock" && !definition ? `${customer} has no superblock definitions (superblocks/<name>.json)` : undefined;
  const add = () => {
    if (missing) return;
    if (kind === "superblock") { onAdd({ kind, definition }); return; }
    onAdd({ kind, towns, ...(area ? { area } : {}), ...(towns && symbols ? { symbols } : {}),
      ...(contours ? { contour: { parameter: parameter.trim() || "Temperature", ...(isobands ? { isobands } : {}) } } : {}) });
  };
  const chosen = supers.find((s) => s.name === definition);
  return (
    <div className="dialog-backdrop" onPointerDown={(e) => { if (e.target === e.currentTarget) onCancel(); }}>
      <div className="dialog press-add-block" role="dialog" aria-modal="true" aria-labelledby="add-block-title">
        <h3 id="add-block-title">Add block</h3>
        {typeof blocks === "string" ? <p className="error" role="alert">{blocks}</p> : blocks === undefined ? <p className="note">Loading what {customer} has…</p> : <>
          <div className="press-block-kinds" role="radiogroup" aria-label="Block">
            {([["symbols", "Weather map", "weather symbols and temperatures at towns"], ["contours", "Contour map", "coloured areas of a parameter"],
              ["both", "Contours and symbols", "symbols and temperatures over coloured areas"]] as const).map(([k, title, what]) => (
              <label key={k}><input type="radio" name="block-kind" checked={kind === "map" && preset === k} onChange={() => { setKind("map"); setPreset(k); }} /> <b>{title}</b> <span className="note">{what}</span></label>
            ))}
            <label><input type="radio" name="block-kind" checked={kind === "superblock"} onChange={() => setKind("superblock")} /> <b>Superblock</b> <span className="note">a composed block of this customer</span></label>
          </div>
          <div className="press-block-options">
            {kind === "map" && <label>Area <select aria-label="Area" value={area} onChange={(e) => setArea(e.target.value)}>
              {!contours && <option value="">(none: towns placed by hand)</option>}
              {areas.map((a) => <option key={a.name} value={a.name}>{a.name}</option>)}
            </select></label>}
            {towns && <label>Symbols <select aria-label="Symbol set" value={symbols} onChange={(e) => setSymbols(e.target.value)}>
              <option value="">(none)</option>
              {sets.map((s) => <option key={s.set} value={s.set}>{s.set}{s.parameter ? ` (${s.parameter})` : ""}</option>)}
            </select></label>}
            {contours && <>
              <label>Parameter <input aria-label="Parameter" value={parameter} onChange={(e) => setParameter(e.target.value)} /></label>
              <label>Colours <select aria-label="Isobands" value={isobands} onChange={(e) => setIsobands(e.target.value)}>
                {dto!.isobands.map((i) => <option key={i.value} value={i.value}>{i.name}</option>)}
              </select></label>
            </>}
            {kind === "superblock" && <>
              <label>Definition <select aria-label="Definition" value={definition} onChange={(e) => setDefinition(e.target.value)}>
                {supers.map((s) => <option key={s.name} value={s.name}>{s.title ?? s.name}</option>)}
              </select></label>
              {chosen && <p className="note">{chosen.description ?? ""}{Object.keys(chosen.parameters).length ? ` Settings: ${Object.entries(chosen.parameters).map(([k, p]) => p.label ?? k).join(", ")}.` : ""}</p>}
            </>}
          </div>
          {missing && <p className="note" role="status">{missing}</p>}
        </>}
        <div className="dialog-buttons">
          <button disabled={!dto || !!missing} onClick={add}>Add block</button>
          <button onClick={onCancel}>Cancel</button>
        </div>
      </div>
    </div>
  );
}

/** A value field applied on Enter or leaving it; Esc puts the shown value back. */
function Field({ label, value, onApply, numeric, size, list }: {
  label: string; value: string; onApply: (text: string) => string | undefined | void; numeric?: boolean; size?: number; list?: string;
}) {
  const [text, setText] = useState(value);
  const [bad, setBad] = useState<string>();
  useEffect(() => { setText(value); setBad(undefined); }, [value]);
  const apply = () => { if (text === value) return; const why = onApply(text); setBad(why || undefined); };
  return (
    <span className="press-block-field">
      <input aria-label={label} title={bad} aria-invalid={!!bad} className={bad ? "bad" : undefined} size={size} value={text} list={list}
        inputMode={numeric ? "decimal" : undefined} onChange={(e) => { setText(e.target.value); setBad(undefined); }} onBlur={apply}
        onKeyDown={(e) => { if (e.key === "Enter") apply(); if (e.key === "Escape") setText(value); }} />
      {bad && <span className="error" role="alert"> {bad}</span>}
    </span>
  );
}

const shown = (v: JsonValue | undefined) => (v === undefined ? "" : typeof v === "string" ? v : JSON.stringify(v));

/** x, y, width and height of a block, in page points. */
function Placement({ obj, path, keys, onEdit }: { obj: Obj; path: JsonPath; keys: string[]; onEdit: Edit }) {
  return (
    <div className="press-block-row">
      {keys.map((k) => (
        <label key={k}>{k} <Field label={k} numeric size={5} value={shown(obj[k])} onApply={(t) => {
          const n = Number(t);
          if (t.trim() === "" || !Number.isFinite(n)) return "Enter a number";
          if ((k === "width" || k === "height") && n <= 0) return "Must be more than 0";
          onEdit([{ op: "set", path: [...path, k], value: Math.round(n * 10) / 10 }], `Set ${k}`);
        }} /></label>
      ))}
    </div>
  );
}

/** A choice among names (with the current value kept even when unknown); empty removes the key. */
function NameSelect({ label, value, names, none, onPick }: { label: string; value: string | undefined; names: string[]; none?: string; onPick: (v: string | undefined) => void }) {
  const all = [...new Set([...names, ...(value && !names.includes(value) ? [value] : [])])];
  return (
    <label>{label} <select aria-label={label} value={value ?? ""} onChange={(e) => onPick(e.target.value || undefined)}>
      {none !== undefined && <option value="">{none}</option>}
      {all.map((n) => <option key={n} value={n}>{names.includes(n) ? n : `${n} (not found)`}</option>)}
    </select></label>
  );
}

const setOrRemove = (path: JsonPath, key: string, v: JsonValue | undefined, has: boolean): JsonEdit[] =>
  v === undefined ? (has ? [{ op: "remove", path: [...path, key] }] : []) : [{ op: "set", path: [...path, key], value: v }];

/** The colours of a contour (an isoband scale of the customer or the shared resources; inline isobands are shown as such). */
function ColoursSelect({ value, scales, onPick, label }: { value: JsonValue | undefined; scales: PressBlocksDto["isobands"]; onPick: (v: string | undefined) => void; label: string }) {
  if (Array.isArray(value)) return <span className="note">{value.length} isobands written in the block</span>;
  const iso = typeof value === "string" ? value : undefined;
  return (
    <select aria-label={label} value={iso ?? ""} onChange={(e) => onPick(e.target.value || undefined)}>
      <option value="">(none)</option>
      {[...scales.map((s) => [s.value, s.name] as const), ...(iso && !scales.some((s) => s.value === iso) ? [[iso, `${iso} (not found)`] as const] : [])]
        .map(([v, n]) => <option key={v} value={v}>{n}</option>)}
    </select>
  );
}

/**
 * The form of a weather map block (press blocks design 2026-11-26, amended): placement and area, its contours (drawn
 * first, in order) and its towns with what is shown at them (drawn on top).
 */
export function WeathermapForm({ obj, path, blocks, onEdit }: { obj: Obj; path: JsonPath; blocks: PressBlocksDto | undefined; onEdit: Edit }) {
  useHelpTopic("press-block");
  const scales = blocks?.isobands ?? [];
  const contours = Array.isArray(obj.contours) ? obj.contours : [];
  const hasTowns = Array.isArray(obj.towns);
  const towns = hasTowns ? obj.towns as JsonValue[] : [];
  const show = Array.isArray(obj.show) ? obj.show.filter((s): s is string => typeof s === "string") : ["symbol", "temperature"];
  const [add, setAdd] = useState({ name: "", lon: "", lat: "" });
  const [addBad, setAddBad] = useState<string>();
  const town = (i: number, key: string, t: string): string | undefined => {
    const numeric = key === "longitude" || key === "latitude";
    const v: JsonValue = numeric ? Number(t) : t.trim();
    if (numeric && (t.trim() === "" || !Number.isFinite(v as number))) return "Enter a number";
    if (key === "longitude" && Math.abs(v as number) > 180) return "Between -180 and 180";
    if (key === "latitude" && Math.abs(v as number) > 90) return "Between -90 and 90";
    if (!numeric && v === "") return "Enter a name";
    onEdit([{ op: "set", path: [...path, "towns", i, key], value: v }], `Set the ${key} of a town`);
    return undefined;
  };
  const addTown = () => {
    const lon = Number(add.lon), lat = Number(add.lat);
    if (!add.name.trim()) { setAddBad("Enter a name"); return; }
    if (add.lon.trim() === "" || add.lat.trim() === "" || !Number.isFinite(lon) || !Number.isFinite(lat) || Math.abs(lon) > 180 || Math.abs(lat) > 90) { setAddBad("Enter the longitude and latitude"); return; }
    const value = { name: add.name.trim(), longitude: lon, latitude: lat };
    onEdit([hasTowns ? { op: "insert", path: [...path, "towns"], index: towns.length, value } : { op: "set", path: [...path, "towns"], value: [value] }], `Add the town ${value.name}`);
    setAdd({ name: "", lon: "", lat: "" }); setAddBad(undefined);
  };
  const contourSet = (i: number, key: string, v: JsonValue | undefined, label: string) => {
    const c = isObj(contours[i]) ? contours[i] as Obj : {};
    onEdit(setOrRemove([...path, "contours", i], key, v, c[key] !== undefined), label);
  };
  const addContour = () => {
    const value: Obj = { parameter: "Temperature", ...(scales[0] ? { isobands: (scales.find((x) => x.name === "temperature") ?? scales[0]).value } : {}) };
    onEdit([Array.isArray(obj.contours) ? { op: "insert", path: [...path, "contours"], index: contours.length, value } : { op: "set", path: [...path, "contours"], value: [value] }], "Add contours");
  };
  return (
    <section className="press-block-form" aria-label="Weather map">
      <Placement obj={obj} path={path} keys={["x", "y", "width", "height"]} onEdit={onEdit} />
      <div className="press-block-row">
        <NameSelect label="Area" value={typeof obj.area === "string" ? obj.area : undefined} names={blocks?.areas.filter((a) => !a.problem).map((a) => a.name) ?? []}
          none="(none)" onPick={(v) => onEdit(setOrRemove(path, "area", v, obj.area !== undefined), v ? `Area ${v}` : "Remove the area")} />
        {isObj(obj.area) && <span className="note">area: inline projection</span>}
        <AreaLink area={obj.area} blocks={blocks} />
      </div>
      {contours.length > 0 && !obj.area && <p className="note">Contours need an area.</p>}

      <fieldset className="press-block-part"><legend>Contours</legend>
        {contours.length === 0 && <p className="note">None: a map of symbols only.</p>}
        {contours.map((c, i) => {
          const o = isObj(c) ? c : {};
          const n = i + 1;
          return (
            <div key={i} className="press-block-row" role="group" aria-label={`Contours ${n}`}>
              <label>Parameter <Field label={`Parameter of contours ${n}`} size={12} value={shown(o.parameter)} onApply={(t) => {
                if (!t.trim()) return "Enter a parameter";
                contourSet(i, "parameter", t.trim(), `Contours ${n}: ${t.trim()}`);
              }} /></label>
              <label>Colours <ColoursSelect label={`Colours of contours ${n}`} value={o.isobands} scales={scales}
                onPick={(v) => contourSet(i, "isobands", v, v ? `Contours ${n}: colours` : `Contours ${n}: no colours`)} /></label>
              <label>Smoothing <select aria-label={`Smoothing of contours ${n}`} value={typeof o.smoothing === "string" ? o.smoothing : isObj(o.smoothing) ? "custom" : "none"}
                onChange={(e) => { if (e.target.value !== "custom") contourSet(i, "smoothing", e.target.value === "none" ? undefined : e.target.value, `Contours ${n}: smoothing ${e.target.value}`); }}>
                <option value="none">none</option><option value="shape2ps">as shape2ps</option>
                {isObj(o.smoothing) && <option value="custom">custom (All settings)</option>}
              </select></label>
              {o.isobands === undefined && o.isolines === undefined && <span className="error"> needs colours or isolines</span>}
              <button className="icon" aria-label={`Remove contours ${n}`} title="Remove these contours"
                onClick={() => onEdit(contours.length === 1 ? [{ op: "remove", path: [...path, "contours"] }] : [{ op: "remove", path: [...path, "contours", i] }], `Remove contours ${n}`)}>×</button>
            </div>
          );
        })}
        <button onClick={addContour}>Add contours</button>
      </fieldset>

      <fieldset className="press-block-part"><legend>Towns</legend>
        {!hasTowns ? <>
          <p className="note">None: a contour map only.</p>
          <button onClick={() => onEdit([{ op: "set", path: [...path, "towns"], value: MAP_TOWNS.map(([name, longitude, latitude]) => ({ name, longitude, latitude })) },
            ...(obj.show === undefined ? [{ op: "set", path: [...path, "show"], value: ["symbol", "temperature"] } as JsonEdit] : [])], "Add towns")}>Add towns</button>
        </> : <>
          <div className="press-block-row">
            <NameSelect label="Symbols" value={typeof obj.symbols === "string" ? obj.symbols : undefined} names={blocks?.symbolSets.filter((s) => !s.problem).map((s) => s.set) ?? []}
              none="(none)" onPick={(v) => onEdit(setOrRemove(path, "symbols", v, obj.symbols !== undefined), v ? `Symbols ${v}` : "Remove the symbol set")} />
            {Array.isArray(obj.items) ? <span className="note">Drawn at each town: {obj.items.length} item{obj.items.length === 1 ? "" : "s"} (All settings).</span> : (
              <span role="group" aria-label="Show">Show {MAP_SHOW.map((s) => (
                <label key={s}><input type="checkbox" checked={show.includes(s)} onChange={(e) => {
                  const next = MAP_SHOW.filter((x) => (x === s ? e.target.checked : show.includes(x)));
                  onEdit([{ op: "set", path: [...path, "show"], value: next }], `Show ${next.join(", ") || "nothing"}`);
                }} /> {s}</label>
              ))}</span>
            )}
            <button onClick={() => onEdit(["towns", "show", "items", "symbols", "times"].filter((k) => obj[k] !== undefined).map((k) => ({ op: "remove", path: [...path, k] }) as JsonEdit), "Remove the towns")}>Remove towns</button>
          </div>
          <table className="press-towns" aria-label="Towns">
            <thead><tr><th>Town</th><th>Longitude</th><th>Latitude</th><th /></tr></thead>
            <tbody>
              {towns.map((t, i) => {
                const o = isObj(t) ? t : {};
                return (
                  <tr key={i}>
                    <td><Field label={`Name of town ${i + 1}`} size={12} value={shown(o.name)} onApply={(x) => town(i, "name", x)} /></td>
                    <td><Field label={`Longitude of town ${i + 1}`} numeric size={6} value={shown(o.longitude)} onApply={(x) => town(i, "longitude", x)} /></td>
                    <td><Field label={`Latitude of town ${i + 1}`} numeric size={6} value={shown(o.latitude)} onApply={(x) => town(i, "latitude", x)} /></td>
                    <td>{isObj(o.place) && <span className="note" title="Placed by hand in the block">placed </span>}
                      <button className="icon" aria-label={`Remove town ${i + 1}`} title="Remove the town" onClick={() => onEdit([{ op: "remove", path: [...path, "towns", i] }], `Remove the town ${shown(o.name)}`)}>×</button></td>
                  </tr>
                );
              })}
              <tr>
                <td><input aria-label="New town name" size={12} placeholder="name" value={add.name} onChange={(e) => setAdd({ ...add, name: e.target.value })} /></td>
                <td><input aria-label="New town longitude" size={6} placeholder="lon" value={add.lon} onChange={(e) => setAdd({ ...add, lon: e.target.value })} /></td>
                <td><input aria-label="New town latitude" size={6} placeholder="lat" value={add.lat} onChange={(e) => setAdd({ ...add, lat: e.target.value })}
                  onKeyDown={(e) => { if (e.key === "Enter") addTown(); }} /></td>
                <td><button onClick={addTown}>Add town</button></td>
              </tr>
            </tbody>
          </table>
          {addBad && <p className="error" role="alert">{addBad}</p>}
        </>}
      </fieldset>
    </section>
  );
}

/** The form of a superblock instance: its definition and one field per declared parameter. */
export function SuperblockForm({ obj, path, blocks, onEdit }: { obj: Obj; path: JsonPath; blocks: PressBlocksDto | undefined; onEdit: Edit }) {
  useHelpTopic("press-block");
  const name = typeof obj.definition === "string" ? obj.definition : undefined;
  const def = blocks?.superblocks.find((s) => s.name === name);
  const settings = isObj(obj.settings) ? obj.settings : {};
  const params = (def?.parameters ?? {}) as Record<string, SuperblockParameter>;
  const problems = def ? superblockProblems(params, obj.settings) : [];
  const set = (k: string, v: JsonValue | undefined, label: string) => {
    if (v === undefined) { if (Object.hasOwn(settings, k)) onEdit([{ op: "remove", path: [...path, "settings", k] }], `${label}: the default`); return; }
    onEdit([isObj(obj.settings) ? { op: "set", path: [...path, "settings", k], value: v } : { op: "set", path: [...path, "settings"], value: { [k]: v } }], `Set ${label}`);
  };
  let body: ReactNode;
  if (!def) body = <p className="note">{name ? `The definition ${name} is not among the superblocks of this customer.` : "No definition is named."}</p>;
  else if (def.problem) body = <p className="error">{def.file}: {def.problem}</p>;
  else body = (
    <dl className="press-fields">
      {Object.entries(params).map(([k, p]) => {
        const label = p.label ?? k;
        const has = Object.hasOwn(settings, k);
        const id = `sb-${path.join("-")}-${k}`;
        let input: ReactNode;
        if (p.choices || p.type === "bool") {
          const opts = p.choices ?? [true, false];
          input = <select id={id} aria-label={label} value={has ? JSON.stringify(settings[k]) : ""} onChange={(e) => set(k, e.target.value === "" ? undefined : JSON.parse(e.target.value) as JsonValue, label)}>
            <option value="">{p.default !== undefined ? `(default ${shown(p.default)})` : "(not set)"}</option>
            {opts.map((c) => <option key={JSON.stringify(c)} value={JSON.stringify(c)}>{shown(c)}</option>)}
          </select>;
        } else {
          input = <Field label={label} numeric={p.type === "int" || p.type === "number"} size={p.type === "object" ? 30 : 12}
            value={has ? shown(settings[k]) : ""} onApply={(t) => {
              const r = parseParameter(p, t);
              if ("problem" in r) return `${label} ${r.problem}`;
              set(k, r.value, label);
            }} />;
        }
        return (
          <div key={k} className="press-sb-param">
            <dt><label htmlFor={id} title={`${p.type}${p.min !== undefined ? `, at least ${p.min}` : ""}${p.max !== undefined ? `, at most ${p.max}` : ""}`}>{label}</label></dt>
            <dd>{input}{!has && p.default !== undefined && !p.choices && p.type !== "bool" && <span className="note"> default {shown(p.default)}</span>}</dd>
          </div>
        );
      })}
    </dl>
  );
  return (
    <section className="press-block-form" aria-label="Superblock">
      <p><b>{def?.title ?? name ?? "superblock"}</b>{def?.description ? <span className="note"> {def.description}</span> : null}
        {def && <> <a href={formatRoute({ view: "file", file: def.file })} title={def.file}>Edit the definition</a></>}</p>
      <Placement obj={obj} path={path} keys={["x", "y"]} onEdit={onEdit} />
      {body}
      {problems.length > 0 && <ul className="error" role="alert">{problems.map((q) => <li key={q.name}>{q.name} {q.problem}</li>)}</ul>}
    </section>
  );
}

/** A link to the file of the area preset a block names. */
function AreaLink({ area, blocks }: { area: JsonValue | undefined; blocks: PressBlocksDto | undefined }) {
  const a = typeof area === "string" ? blocks?.areas.find((x) => x.name === area) : undefined;
  return a ? <a href={formatRoute({ view: "file", file: a.file })} title={a.file}>Edit the area</a> : null;
}
