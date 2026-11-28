// Press blocks (press blocks design 2026-11-26): "Add block" (a weather map, a contour map or a superblock of the
// customer) and the forms of the selected block. What a block can name — area presets, symbol sets with a mapping,
// isoband scales, superblock definitions — comes from /api/press/blocks.

import { useEffect, useState, type ReactNode } from "react";
import { conditionOf, intersectOf, itemsOfShow, MAP_SHOW, MAP_TOWNS, parseParameter, superblockProblems, type JsonEdit, type JsonPath, type JsonValue, type SuperblockParameter, moveArea } from "@smartmet-layer-editor/core";
import type { PressBlocksDto } from "@smartmet-layer-editor/server/dto";
import { api } from "../api";
import { formatRoute } from "../route";
import { useHelpTopic } from "../help/Help";
import { FontRow } from "./PressTable";

type Obj = { [k: string]: JsonValue };
const isObj = (v: JsonValue | undefined): v is Obj => typeof v === "object" && v !== null && !Array.isArray(v);
type Edit = (edits: JsonEdit[], label: string) => void;

/** The block resources of a customer (undefined while loading; a problem text when they cannot be read). */
export function usePressBlocks(customer: string | undefined, reload = 0): PressBlocksDto | string | undefined {
  const [dto, setDto] = useState<PressBlocksDto | string>();
  useEffect(() => {
    if (!customer) { setDto("This product is not in a Dali customer directory"); return; }
    let live = true;
    // a reload keeps the previous answer until the new one arrives (no "not found" flicker after each save)
    setDto((d) => (typeof d === "object" && d.customer === customer ? d : undefined));
    Promise.resolve().then(() => api<PressBlocksDto>("/api/press/blocks", { customer })).then((d) => { if (live) setDto(d ?? "No answer about the blocks"); },
      (e: unknown) => { if (live) setDto(e instanceof Error ? e.message : String(e)); });
    return () => { live = false; };
  }, [customer, reload]);
  return dto;
}

export type BlockChoice =
  | { kind: "map"; area?: string; towns: boolean; symbols?: string; contour?: { parameter: string; isobands?: string; css?: string } }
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
    setArea((a) => a || (areas.find((x) => x.name === "finland") ?? areas[0])?.name || "");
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
      ...(contours ? { contour: { parameter: parameter.trim() || "Temperature", ...(isobands ? { isobands } : {}), ...(cssOf(isobands) ? { css: cssOf(isobands)! } : {}) } } : {}) });
  };
  const chosen = supers.find((s) => s.name === definition);
  const cssOf = (v: string) => dto?.isobands.find((i) => i.value === v)?.css;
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
export function Field({ label, value, onApply, numeric, size, list }: {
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

export const shown = (v: JsonValue | undefined) => (v === undefined ? "" : typeof v === "string" ? v : JSON.stringify(v));

/** x, y, width and height of a block, in page points. */
export function Placement({ obj, path, keys, onEdit }: { obj: Obj; path: JsonPath; keys: string[]; onEdit: Edit }) {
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
export function NameSelect({ label, value, names, none, onPick }: { label: string; value: string | undefined; names: string[]; none?: string; onPick: (v: string | undefined) => void }) {
  const all = [...new Set([...names, ...(value && !names.includes(value) ? [value] : [])])];
  return (
    <label>{label} <select aria-label={label} value={value ?? ""} onChange={(e) => onPick(e.target.value || undefined)}>
      {none !== undefined && <option value="">{none}</option>}
      {all.map((n) => <option key={n} value={n}>{names.includes(n) ? n : `${n} (not found)`}</option>)}
    </select></label>
  );
}

export const setOrRemove = (path: JsonPath, key: string, v: JsonValue | undefined, has: boolean): JsonEdit[] =>
  v === undefined ? (has ? [{ op: "remove", path: [...path, key] }] : []) : [{ op: "set", path: [...path, key], value: v }];

/**
 * A shape mask of a block or a part (Dali `inside` / `outside`, a Map): drawn everywhere, only inside a shape of the
 * customer or the shared resources, or only outside it. An inline Map is shown as such (edited in All settings).
 */
function ShapeMask({ obj, path, shapes, onEdit, label }: { obj: Obj; path: JsonPath; shapes: PressBlocksDto["shapes"]; onEdit: Edit; label: string }) {
  const mode = obj.inside !== undefined ? "inside" : obj.outside !== undefined ? "outside" : "";
  const v = mode ? obj[mode] : undefined;
  if (v !== undefined && typeof v !== "string") return <span className="note">{label}: {mode} an inline shape (All settings)</span>;
  const shape = typeof v === "string" ? v : "";
  const write = (m: string, sh: string) => {
    const edits: JsonEdit[] = [];
    for (const k of ["inside", "outside"]) if (obj[k] !== undefined && k !== m) edits.push({ op: "remove", path: [...path, k] });
    if (m && sh) edits.push({ op: "set", path: [...path, m], value: sh });
    else if (m && obj[m] !== undefined) edits.push({ op: "remove", path: [...path, m] });
    if (edits.length) onEdit(edits, m && sh ? `${label}: only ${m} ${sh.replace(/^json:shapes\/|\.json$/g, "")}` : `${label}: everywhere`);
  };
  const names = [...shapes.map((x) => [x.value, x.name] as const), ...(shape && !shapes.some((x) => x.value === shape) ? [[shape, `${shape} (not found)`] as const] : [])];
  return (
    <span className="press-mask" role="group" aria-label={`${label} shape`}>
      <select aria-label={`${label}: where`} value={mode} onChange={(e) => write(e.target.value, shape || (shapes[0]?.value ?? ""))}>
        <option value="">everywhere</option><option value="inside">only inside</option><option value="outside">only outside</option>
      </select>
      {mode && <select aria-label={`${label}: shape`} value={shape} onChange={(e) => write(mode, e.target.value)}>
        {!shape && <option value="">(choose a shape)</option>}
        {names.map(([val, n]) => <option key={val} value={val}>{n}</option>)}
      </select>}
    </span>
  );
}

/**
 * A value condition (Dali `intersect`): drawn always, or only where a parameter is below or above a value. A
 * condition the form cannot show (a list, both limits, more keys) is left to All settings.
 */
function ConditionMask({ value, onSet, label }: { value: JsonValue | undefined; onSet: (v: JsonValue | undefined, what: string) => void; label: string }) {
  const c = conditionOf(value);
  const [parameter, setParameter] = useState(typeof c === "object" ? c.parameter : "Temperature");
  const [num, setNum] = useState(typeof c === "object" ? String(c.value) : "0");
  const [bad, setBad] = useState<string>();
  const [relation, setRelation] = useState<string>(typeof c === "object" ? c.relation : "");
  useEffect(() => {
    if (typeof c === "object") { setParameter(c.parameter); setNum(String(c.value)); setRelation(c.relation); } else if (c === undefined) setRelation("");
  }, [JSON.stringify(value)]); // eslint-disable-line react-hooks/exhaustive-deps
  if (c === "custom") return <span className="note">{label}: a condition of its own (All settings)</span>;
  const write = (rel: string, p: string, t: string) => {
    setRelation(rel);
    if (!rel) { if (value !== undefined) onSet(undefined, `${label}: always`); return; }
    const n = Number(t);
    if (!p.trim()) { setBad("Enter a parameter"); return; }
    if (t.trim() === "" || !Number.isFinite(n)) { setBad("Enter a number"); return; }
    setBad(undefined);
    const next = intersectOf({ parameter: p.trim(), relation: rel as "below" | "above", value: n });
    if (JSON.stringify(next) !== JSON.stringify(value)) onSet(next, `${label}: only where ${p.trim()} is ${rel} ${n}`);
  };
  return (
    <span className="press-mask" role="group" aria-label={`${label} condition`}>
      <select aria-label={`${label}: when`} value={relation} onChange={(e) => write(e.target.value, parameter, num)}>
        <option value="">always</option><option value="below">only where … below</option><option value="above">only where … above</option>
      </select>
      {relation && <>
        <input aria-label={`${label}: parameter`} size={11} value={parameter} onChange={(e) => setParameter(e.target.value)}
          onBlur={() => write(relation, parameter, num)} onKeyDown={(e) => { if (e.key === "Enter") write(relation, parameter, num); }} />
        <input aria-label={`${label}: value`} size={5} inputMode="decimal" value={num} onChange={(e) => setNum(e.target.value)}
          onBlur={() => write(relation, parameter, num)} onKeyDown={(e) => { if (e.key === "Enter") write(relation, parameter, num); }} />
      </>}
      {bad && <span className="error" role="alert"> {bad}</span>}
    </span>
  );
}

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
/** When a weather map shows: its `at` (9.7) day, hour and whether the hour is UTC or the product's local time. */
function MapTime({ obj, path, onEdit }: { obj: Obj; path: JsonPath; onEdit: Edit }) {
  const at = isObj(obj.at) ? obj.at : undefined;
  const put = (key: string, v: JsonValue | undefined, label: string) => {
    if (v === undefined) { if (at && at[key] !== undefined) onEdit(Object.keys(at).length === 1 ? [{ op: "remove", path: [...path, "at"] }] : [{ op: "remove", path: [...path, "at", key] }], label); return; }
    onEdit([at ? { op: "set", path: [...path, "at", key], value: v } : { op: "set", path: [...path, "at"], value: { [key]: v } }], label);
  };
  const int = (key: string, label: string, lo: number, hi: number) => (
    <label>{label} <Field label={`Map ${label.toLowerCase()}`} numeric size={3} value={shown(at?.[key])} onApply={(t) => {
      if (t.trim() === "") { put(key, undefined, `Map ${label.toLowerCase()}: default`); return; }
      const n = Number(t);
      if (!Number.isInteger(n) || n < lo || n > hi) return `A whole number ${lo}…${hi}`;
      put(key, n, `Map ${label.toLowerCase()} ${n}`);
    }} /></label>
  );
  const complex = at && Object.keys(at).some((k) => !["day", "hour", "localtime"].includes(k));
  return (
    <div className="press-block-row" role="group" aria-label="When">
      <span className="note">When</span>
      {complex ? <span className="note">set in All settings (at)</span> : <>
        {int("day", "Day", -366, 366)}{int("hour", "Hour", 0, 23)}
        <select aria-label="Map hour zone" value={at?.localtime === "utc" ? "utc" : "product"} onChange={(e) => put("localtime", e.target.value === "utc" ? "utc" : undefined, e.target.value === "utc" ? "Map hour in UTC" : "Map hour in local time")}>
          <option value="product">local time</option><option value="utc">UTC</option>
        </select>
        {!at && <span className="note">default: the product time</span>}
      </>}
    </div>
  );
}

/** The map's area as an object: an inline area, or a preset's projection (and grid) when the map names one. */
export function areaOf(obj: Obj, blocks: PressBlocksDto | undefined): Obj | undefined {
  if (isObj(obj.area)) return obj.area;
  if (typeof obj.area !== "string") return undefined;
  const a = blocks?.areas.find((x) => x.name === obj.area);
  if (!a?.projection) return undefined;
  return { projection: a.projection, ...(a.gridProducer !== undefined && a.cellM !== undefined ? { grid: { producer: a.gridProducer, cell_m: a.cellM } } : {}) };
}

export function WeathermapForm({ obj, path, blocks, onEdit, onRegion, content }: { obj: Obj; path: JsonPath; blocks: PressBlocksDto | undefined; onEdit: Edit;
  /** the canvas mode in which a drag pans the map's area (its content) instead of moving the map */
  content?: { on: boolean; toggle: () => void };
  /** opens the region picker (a group of municipalities as the map's fill, lines and mask) */
  onRegion?: () => void }) {
  useHelpTopic("press-block");
  const scales = blocks?.isobands ?? [];
  const shapes = blocks?.shapes ?? [];
  const contours = Array.isArray(obj.contours) ? obj.contours : [];
  const hasTowns = Array.isArray(obj.towns);
  const towns = hasTowns ? obj.towns as JsonValue[] : [];
  const show = Array.isArray(obj.show) ? obj.show.filter((s): s is string => typeof s === "string") : ["symbol", "temperature"];
  const contourSet = (i: number, key: string, v: JsonValue | undefined, label: string) => {
    const c = isObj(contours[i]) ? contours[i] as Obj : {};
    onEdit(setOrRemove([...path, "contours", i], key, v, c[key] !== undefined), label);
  };
  const addContour = () => {
    const scale = scales.find((x) => x.name === "temperature") ?? scales[0];
    const value: Obj = { parameter: "Temperature", ...(scale ? { isobands: scale.value, ...(scale.css ? { css: scale.css } : {}) } : {}) };
    onEdit([Array.isArray(obj.contours) ? { op: "insert", path: [...path, "contours"], index: contours.length, value } : { op: "set", path: [...path, "contours"], value: [value] }], "Add contours");
  };
  return (
    <section className="press-block-form" aria-label="Weather map">
      <Placement obj={obj} path={path} keys={["x", "y", "width", "height"]} onEdit={onEdit} />
      {Array.isArray(obj.towns) && <FontRow obj={obj} path={path} onEdit={onEdit} />}
      <div className="press-block-row">
        <NameSelect label="Area" value={typeof obj.area === "string" ? obj.area : undefined} names={blocks?.areas.filter((a) => !a.problem).map((a) => a.name) ?? []}
          none="(none)" onPick={(v) => onEdit(setOrRemove(path, "area", v, obj.area !== undefined), v ? `Area ${v}` : "Remove the area")} />
        {isObj(obj.area) && <span className="note">area: inline projection</span>}
        <AreaLink area={obj.area} blocks={blocks} />
      </div>
      {contours.length > 0 && !obj.area && <p className="note">Contours need an area.</p>}
      {onRegion && <div className="press-block-row">
        <button title="A group of municipalities (or other areas) as the map's fill, lines and mask, simplified together" onClick={onRegion}>Region…</button>
        {isObj(obj.background) && typeof obj.background.map === "string" && obj.background.map.startsWith("json:shapes/region-")
          && <span className="note">{obj.background.map.replace(/^json:shapes\/|\.json$/g, "")}</span>}
      </div>}
      {(() => {
        // the map's content: its area panned on the canvas, or zoomed about its centre
        const area = areaOf(obj, blocks);
        const w = typeof obj.width === "number" ? obj.width : 0, h = typeof obj.height === "number" ? obj.height : 0;
        if (!area || !(w > 0 && h > 0)) return null;
        const zoom = (f: number) => {
          const r = moveArea(area, { zoom: f }, w, h);
          if (!("problem" in r)) onEdit([{ op: "set", path: [...path, "area"], value: r }], `Zoom the content of ${typeof obj.qid === "string" ? obj.qid : "the map"} ${f > 1 ? "in" : "out"}`);
        };
        return (
          <div className="press-block-row">
            <span className="note">Content</span>
            {content && <button aria-pressed={content.on} onClick={content.toggle} title="While on, a drag on the map moves its geography (its area) instead of the map; towns placed by hand stay">Move content</button>}
            <button aria-label="Zoom content out" title="Shows more ground (the area 25 % larger)" onClick={() => zoom(1 / 1.25)}>−</button>
            <button aria-label="Zoom content in" title="Shows less ground (the area 20 % smaller)" onClick={() => zoom(1.25)}>+</button>
            {typeof obj.area === "string" && <span className="note">(changes make the preset {obj.area} an inline area of this map)</span>}
          </div>
        );
      })()}
      <MapTime obj={obj} path={path} onEdit={onEdit} />
      <div className="press-block-row">
        <span className="note">Mask</span>
        <ShapeMask obj={obj} path={path} shapes={shapes} onEdit={onEdit} label="Map" />
        <span className="note">(contours and town items; not the background or the overlay)</span>
      </div>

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
                onPick={(v) => {
                  // the stylesheet of a scale goes with it; a css of the old scale is replaced, another one kept
                  const oldCss = scales.find((x) => x.value === o.isobands)?.css;
                  const css = v ? scales.find((x) => x.value === v)?.css : undefined;
                  const cp = [...path, "contours", i];
                  const edits = [...setOrRemove(cp, "isobands", v, o.isobands !== undefined)];
                  if (css) edits.push({ op: "set", path: [...cp, "css"], value: css });
                  else if (o.css !== undefined && o.css === oldCss) edits.push({ op: "remove", path: [...cp, "css"] });
                  onEdit(edits, v ? `Contours ${n}: colours` : `Contours ${n}: no colours`);
                }} /></label>
              <label>Smoothing <select aria-label={`Smoothing of contours ${n}`} value={typeof o.smoothing === "string" ? o.smoothing : isObj(o.smoothing) ? "custom" : "none"}
                onChange={(e) => { if (e.target.value !== "custom") contourSet(i, "smoothing", e.target.value === "none" ? undefined : e.target.value, `Contours ${n}: smoothing ${e.target.value}`); }}>
                <option value="none">none</option><option value="shape2ps">as shape2ps</option>
                {isObj(o.smoothing) && <option value="custom">custom (All settings)</option>}
              </select></label>
              {o.isobands === undefined && o.isolines === undefined && <span className="error"> needs colours or isolines</span>}
              <ShapeMask obj={o} path={[...path, "contours", i]} shapes={shapes} onEdit={onEdit} label={`Contours ${n}`} />
              <ConditionMask label={`Contours ${n}`} value={o.intersect} onSet={(v, what) => contourSet(i, "intersect", v, what)} />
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
            {Array.isArray(obj.items) ? null : (
              <span role="group" aria-label="Show">Show {MAP_SHOW.map((s) => (
                <label key={s}><input type="checkbox" checked={show.includes(s)} onChange={(e) => {
                  const next = MAP_SHOW.filter((x) => (x === s ? e.target.checked : show.includes(x)));
                  onEdit([{ op: "set", path: [...path, "show"], value: next }], `Show ${next.join(", ") || "nothing"}`);
                }} /> {s}</label>
              ))}</span>
            )}
            {!Array.isArray(obj.items) && <button title="Replace the shortcuts by an item list, so that single items can have masks"
              onClick={() => onEdit([{ op: "set", path: [...path, "items"], value: itemsOfShow(show) }, ...(obj.show !== undefined ? [{ op: "remove", path: [...path, "show"] } as JsonEdit] : [])], "Use an item list")}>Use an item list</button>}
            <button onClick={() => onEdit(["towns", "show", "items", "symbols", "times"].filter((k) => obj[k] !== undefined).map((k) => ({ op: "remove", path: [...path, k] }) as JsonEdit), "Remove the towns")}>Remove towns</button>
          </div>
          {Array.isArray(obj.items) && <ItemList items={obj.items} path={[...path, "items"]} shapes={shapes} onEdit={onEdit} />}
          <TownTable towns={towns} path={[...path, "towns"]} onEdit={onEdit} />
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

const ITEM_TYPES = ["symbol", "number", "text", "wind", "name"] as const;

/** The items drawn at each town (pointgrid cell types), in order, each with its own masks. */
function ItemList({ items, path, shapes, onEdit }: { items: JsonValue[]; path: JsonPath; shapes: PressBlocksDto["shapes"]; onEdit: Edit }) {
  const [type, setType] = useState<string>("number");
  const [parameter, setParameter] = useState("");
  const set = (i: number, key: string, v: JsonValue | undefined, has: boolean, what: string) => onEdit(setOrRemove([...path, i], key, v, has), what);
  return (
    <div className="press-items" role="group" aria-label="Items at each town">
      {items.length === 0 && <p className="note">Nothing is drawn at the towns.</p>}
      {items.map((it, i) => {
        const o = isObj(it) ? it : {};
        const n = i + 1, label = `Item ${n}`;
        return (
          <div key={i} className="press-block-row" role="group" aria-label={label}>
            <span>{n}. {shown(o.type) || "?"}</span>
            {o.type !== "name" && <label>Parameter <Field label={`Parameter of item ${n}`} size={12} value={shown(o.parameter)} onApply={(t) => {
              if (!t.trim()) return "Enter a parameter";
              set(i, "parameter", t.trim(), true, `${label}: ${t.trim()}`);
            }} /></label>}
            {(["dx", "dy"] as const).map((k) => (
              <label key={k}>{k} <Field label={`${k} of item ${n}`} numeric size={3} value={shown(o[k])} onApply={(t) => {
                if (t.trim() === "") { set(i, k, undefined, o[k] !== undefined, `${label}: ${k} default`); return; }
                const v = Number(t);
                if (!Number.isFinite(v)) return "Enter a number";
                set(i, k, v, true, `${label}: ${k} ${v}`);
              }} /></label>
            ))}
            {(o.type === "symbol" || o.type === "wind") && <label>Size <Field label={`Size of item ${n}`} numeric size={4} value={shown(o.scale)} onApply={(t) => {
              if (t.trim() === "") { set(i, "scale", undefined, o.scale !== undefined, `${label}: default size`); return; }
              const v = Number(t);
              if (!Number.isFinite(v) || v <= 0) return "A number above 0";
              set(i, "scale", v, true, `${label}: size ${v}`);
            }} /></label>}
            <ShapeMask obj={o} path={[...path, i]} shapes={shapes} onEdit={onEdit} label={label} />
            <ConditionMask label={label} value={o.intersect} onSet={(v, what) => set(i, "intersect", v, o.intersect !== undefined, what)} />
            <button className="icon" aria-label={`Remove item ${n}`} title="Remove the item" onClick={() => onEdit([{ op: "remove", path: [...path, i] }], `Remove ${label}`)}>×</button>
          </div>
        );
      })}
      <div className="press-block-row">
        <select aria-label="New item type" value={type} onChange={(e) => setType(e.target.value)}>{ITEM_TYPES.map((t) => <option key={t} value={t}>{t}</option>)}</select>
        {type !== "name" && <input aria-label="New item parameter" size={12} placeholder="parameter" value={parameter} onChange={(e) => setParameter(e.target.value)} />}
        <button disabled={type !== "name" && !parameter.trim()} onClick={() => {
          // a town name: above the symbol
          const value: Obj = type === "name" ? { type, dy: -14 } : { type, parameter: parameter.trim() };
          onEdit([{ op: "insert", path, index: items.length, value }], `Add a ${type === "name" ? "town name" : type} item`); setParameter("");
        }}>Add item</button>
      </div>
    </div>
  );
}

/**
 * The towns of a block or the locations of a table (`[{name, longitude, latitude, ...}]` at `path`): a row per town
 * whose cells apply on Enter, × removes one, the last row adds one. A missing list is made by the first town.
 */
export function TownTable({ towns, path, onEdit, label = "Towns", keepOne }: { towns: JsonValue[] | undefined; path: JsonPath; onEdit: Edit; label?: string; /** the list may not become empty */ keepOne?: boolean }) {
  const [add, setAdd] = useState({ name: "", lon: "", lat: "" });
  const [addBad, setAddBad] = useState<string>();
  const list = towns ?? [];
  const town = (i: number, key: string, t: string): string | undefined => {
    const numeric = key === "longitude" || key === "latitude";
    const v: JsonValue = numeric ? Number(t) : t.trim();
    if (numeric && (t.trim() === "" || !Number.isFinite(v as number))) return "Enter a number";
    if (key === "longitude" && Math.abs(v as number) > 180) return "Between -180 and 180";
    if (key === "latitude" && Math.abs(v as number) > 90) return "Between -90 and 90";
    if (!numeric && v === "") return "Enter a name";
    onEdit([{ op: "set", path: [...path, i, key], value: v }], `Set the ${key} of a town`);
    return undefined;
  };
  const addTown = () => {
    const lon = Number(add.lon), lat = Number(add.lat);
    if (!add.name.trim()) { setAddBad("Enter a name"); return; }
    if (add.lon.trim() === "" || add.lat.trim() === "" || !Number.isFinite(lon) || !Number.isFinite(lat) || Math.abs(lon) > 180 || Math.abs(lat) > 90) { setAddBad("Enter the longitude and latitude"); return; }
    const value = { name: add.name.trim(), longitude: lon, latitude: lat };
    onEdit([towns ? { op: "insert", path, index: list.length, value } : { op: "set", path, value: [value] }], `Add the town ${value.name}`);
    setAdd({ name: "", lon: "", lat: "" }); setAddBad(undefined);
  };
  return (
    <>
      <table className="press-towns" aria-label={label}>
        <thead><tr><th>Town</th><th>Longitude</th><th>Latitude</th><th /></tr></thead>
        <tbody>
          {list.map((t, i) => {
            const o = isObj(t) ? t : {};
            return (
              <tr key={i}>
                <td><Field label={`Name of town ${i + 1}`} size={12} value={shown(o.name)} onApply={(x) => town(i, "name", x)} /></td>
                <td><Field label={`Longitude of town ${i + 1}`} numeric size={6} value={shown(o.longitude)} onApply={(x) => town(i, "longitude", x)} /></td>
                <td><Field label={`Latitude of town ${i + 1}`} numeric size={6} value={shown(o.latitude)} onApply={(x) => town(i, "latitude", x)} /></td>
                <td>{isObj(o.place) && <span className="note" title="Placed by hand in the block">placed </span>}
                  <button className="icon" aria-label={`Remove town ${i + 1}`} title="Remove the town" disabled={keepOne && list.length === 1}
                    onClick={() => onEdit([{ op: "remove", path: [...path, i] }], `Remove the town ${shown(o.name)}`)}>×</button></td>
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
    </>
  );
}
