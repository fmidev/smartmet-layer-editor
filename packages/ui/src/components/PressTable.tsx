// The form of a press table (docs/press-layers.md 4): placement, the days and hours of its columns, sizes, headers,
// stripes and grid lines, its towns and its cells. And the font control of the layers that draw text (a table, a text
// block, a time text): the font keys of the layer `attributes`.

import { useState } from "react";
import { FONT_KEYS, fontSizeText, hoursFor, intListText, isBold, newCell, parseFontSize, parseIntList, TABLE_CELL_TYPES, type JsonEdit, type JsonPath, type JsonValue, type TableCellType } from "@smartmet-layer-editor/core";
import type { PressBlocksDto } from "@smartmet-layer-editor/server/dto";
import { useHelpTopic } from "../help/Help";
import { Field, Placement, shown, TownTable } from "./PressBlocks";

type Obj = { [k: string]: JsonValue };
const isObj = (v: JsonValue | undefined): v is Obj => typeof v === "object" && v !== null && !Array.isArray(v);
type Edit = (edits: JsonEdit[], label: string) => void;

/** Edits that set (or with undefined remove) `key` of the object `sub` of `obj` at `path`, making `sub` when missing. */
function subEdits(obj: Obj, path: JsonPath, sub: string, key: string, v: JsonValue | undefined, dropEmpty = false): JsonEdit[] {
  const o = obj[sub];
  if (v === undefined) {
    if (!isObj(o) || o[key] === undefined) return [];
    return dropEmpty && Object.keys(o).length === 1 ? [{ op: "remove", path: [...path, sub] }] : [{ op: "remove", path: [...path, sub, key] }];
  }
  return [isObj(o) ? { op: "set", path: [...path, sub, key], value: v } : { op: "set", path: [...path, sub], value: { [key]: v } }];
}

const FONT_FAMILIES = ["Roboto", "Roboto Condensed", "DejaVu Sans", "DejaVu Sans Condensed", "Liberation Sans", "Liberation Serif"];

/** The font of a layer that draws text: family, size, bold and italic (the layer `attributes`). */
/** The data (producer) of a layer that reads data of its own, e.g. an extreme value; empty: the product's data. */
export function DataRow({ obj, path, onEdit, label }: { obj: Obj; path: JsonPath; onEdit: Edit; label: string }) {
  return (
    <div className="press-block-row" role="group" aria-label="Data">
      <label>Data <Field label={label} size={14} value={shown(obj.producer)} onApply={(t) => {
        const v = t.trim();
        onEdit(v ? [{ op: "set", path: [...path, "producer"], value: v }] : obj.producer !== undefined ? [{ op: "remove", path: [...path, "producer"] }] : [], v ? `Data ${v}` : "Data: the product's");
      }} /></label>
      {obj.producer === undefined && <span className="note">the product's data</span>}
    </div>
  );
}

export function FontRow({ obj, path, onEdit, defaultSize }: { obj: Obj; path: JsonPath; onEdit: Edit; defaultSize?: string }) {
  const a = isObj(obj.attributes) ? obj.attributes : {};
  const set = (k: (typeof FONT_KEYS)[number] | "fill", v: JsonValue | undefined, label: string) => {
    const edits = subEdits(obj, path, "attributes", k, v, true);
    if (edits.length) onEdit(edits, label);
  };
  return (
    <div className="press-block-row press-font" role="group" aria-label="Font">
      <label>Font <Field label="Font family" size={14} list="press-font-families" value={shown(a["font-family"])} onApply={(t) => {
        const v = t.trim();
        set("font-family", v || undefined, v ? `Font ${v}` : "Default font");
      }} /></label>
      <datalist id="press-font-families">{FONT_FAMILIES.map((f) => <option key={f} value={f} />)}</datalist>
      <label>Size <Field label="Font size" size={5} value={fontSizeText(a["font-size"])} onApply={(t) => {
        if (t.trim() === "") { set("font-size", undefined, "Default font size"); return; }
        const r = parseFontSize(t);
        if ("problem" in r) return r.problem;
        set("font-size", r.value, `Font size ${r.value}`);
      }} /></label>
      {a["font-size"] === undefined && defaultSize && <span className="note">default {defaultSize}</span>}
      <label><input type="checkbox" aria-label="Bold" checked={isBold(a["font-weight"])}
        onChange={(e) => set("font-weight", e.target.checked ? "bold" : undefined, e.target.checked ? "Bold" : "Not bold")} /> Bold</label>
      <label><input type="checkbox" aria-label="Italic" checked={a["font-style"] === "italic"}
        onChange={(e) => set("font-style", e.target.checked ? "italic" : undefined, e.target.checked ? "Italic" : "Not italic")} /> Italic</label>
      <label>Colour <input type="color" aria-label="Text colour" value={typeof a.fill === "string" && /^#[0-9a-f]{6}$/i.test(a.fill) ? a.fill : "#000000"}
        onChange={(e) => set("fill", e.target.value === "#000000" ? undefined : e.target.value, `Text colour ${e.target.value}`)} /></label>
      {typeof obj.css === "string" && <span className="note" title={obj.css}>(rules of its stylesheet may set the font of some texts)</span>}
    </div>
  );
}

const LOCALTIMES = ["product", "utc", "station", "legacy"] as const;
const TIME_FORMATS = ["%a", "%A", "%a %-d.%-m.", "%-d.%-m.", "%H:%M", "%-H"];

/** The text of a new table stylesheet: the classes the form gives stripes and grid lines. */
export const TABLE_CSS_TEXT = ".stripe { fill: #e6eef5; }\n.gridline { stroke: #808080; stroke-width: 0.5; fill: none; }\n";

/** Creates `file` with `text` and makes the edits of the product in the same save. */
export type CreateWith = (file: string, text: string, edits: JsonEdit[], label: string) => void;

/** The form of a press table. */
export function TableForm({ obj, path, blocks, onEdit, onCreate }: { obj: Obj; path: JsonPath; blocks: PressBlocksDto | undefined; onEdit: Edit; onCreate?: CreateWith }) {
  useHelpTopic("press-table");
  const times = isObj(obj.times) ? obj.times : {};
  const geometry = isObj(obj.geometry) ? obj.geometry : {};
  const days = Array.isArray(times.days) ? times.days.filter((d): d is number => typeof d === "number") : [];
  const hasHours = Array.isArray(times.hours);
  const transpose = geometry.transpose === true;
  const timesKey = transpose ? "row_header" : "column_header", namesKey = transpose ? "column_header" : "row_header";
  const timesHeader = isObj(obj[timesKey]) ? obj[timesKey] as Obj : {}, namesHeader = isObj(obj[namesKey]) ? obj[namesKey] as Obj : {};
  const stripes = isObj(obj.stripes) ? obj.stripes : {};
  const grid = isObj(obj.grid) ? obj.grid : {};
  const set = (sub: string, key: string, v: JsonValue | undefined, label: string) => { const e = subEdits(obj, path, sub, key, v); if (e.length) onEdit(e, label); };
  const looks = grid.vertical === true || grid.horizontal === true || (typeof stripes.every === "number" && stripes.every > 0);
  const sheet = blocks?.tableStylesheet;
  // without a class the server draws grey lines and light blue stripes (docs 4.6, 4.7); a stylesheet restyles them:
  // with it the stripes and lines that are on and have no class yet get the classes it colours
  const noClass = (o: Obj) => typeof o.class !== "string" || o.class === "";
  const sheetEdits = (): JsonEdit[] => [{ op: "set", path: [...path, "css"], value: sheet!.value },
    ...((grid.vertical === true || grid.horizontal === true) && noClass(grid) ? [{ op: "set", path: [...path, "grid", "class"], value: "gridline" } as JsonEdit] : []),
    ...(typeof stripes.every === "number" && stripes.every > 0 && noClass(stripes) ? [{ op: "set", path: [...path, "stripes", "class"], value: "stripe" } as JsonEdit] : [])];

  const geometryField = (key: string, label: string, required: boolean) => (
    <label key={key}>{label} <Field label={label} numeric size={5} value={shown(geometry[key])} onApply={(t) => {
      if (t.trim() === "") { if (required) return "Enter a number"; set("geometry", key, undefined, `${label}: none`); return; }
      const n = Number(t);
      if (!Number.isFinite(n)) return "Enter a number";
      if (required ? n <= 0 : n < 0) return required ? "Must be more than 0" : "Must not be negative";
      set("geometry", key, Math.round(n * 10) / 10, `${label} ${n}`);
    }} /></label>
  );

  return (
    <section className="press-block-form" aria-label="Table">
      <Placement obj={obj} path={path} keys={["x", "y"]} onEdit={onEdit} />
      <FontRow obj={obj} path={path} onEdit={onEdit} />

      <fieldset className="press-block-part"><legend>Days</legend>
        <div className="press-block-row">
          <label>Days <Field label="Days" size={14} value={intListText(times.days)} onApply={(t) => {
            const r = parseIntList(t, -366, 366);
            if ("problem" in r) return r.problem;
            const edits = subEdits(obj, path, "times", "days", r.value);
            const h = hoursFor(r.value, times.hours);
            if (h) edits.push({ op: "set", path: [...path, "times", "hours"], value: h });
            onEdit(edits, `Days ${r.value.join(", ")}`);
          }} /></label>
          {hasHours ? <>
            <label>Hours <Field label="Hours" size={14} value={intListText(times.hours)} onApply={(t) => {
              const r = parseIntList(t, 0, 23);
              if ("problem" in r) return r.problem;
              if (r.value.length !== days.length) return `One hour per day (${days.length})`;
              set("times", "hours", r.value, `Hours ${r.value.join(", ")}`);
            }} /></label>
            <button title="Use one hour for every column" onClick={() => {
              const first = (times.hours as JsonValue[]).find((x) => typeof x === "number") ?? 12;
              onEdit([{ op: "remove", path: [...path, "times", "hours"] }, { op: "set", path: [...path, "times", "hour"], value: first }], "Same hour every day");
            }}>Same hour every day</button>
          </> : <>
            <label>Hour <Field label="Hour" numeric size={3} value={shown(times.hour)} onApply={(t) => {
              if (t.trim() === "") { set("times", "hour", undefined, "Hour 12 (default)"); return; }
              const n = Number(t);
              if (!Number.isInteger(n) || n < 0 || n > 23) return "A whole hour 0-23";
              set("times", "hour", n, `Hour ${n}`);
            }} /></label>
            {times.hour === undefined && <span className="note">default 12</span>}
            <button title="Give every column an hour of its own (e.g. 6 and 18 of the same day)" onClick={() => {
              const h = typeof times.hour === "number" ? times.hour : 12;
              onEdit([...(times.hour !== undefined ? [{ op: "remove", path: [...path, "times", "hour"] } as JsonEdit] : []),
                ...subEdits(obj, path, "times", "hours", days.map(() => h))], "An hour per column");
            }}>An hour per column</button>
          </>}
          <label>Data <Field label="Table data" size={14} value={shown(obj.producer)} onApply={(t) => {
            const v = t.trim();
            onEdit(v ? [{ op: "set", path: [...path, "producer"], value: v }] : obj.producer !== undefined ? [{ op: "remove", path: [...path, "producer"] }] : [], v ? `Data ${v}` : "Data: the product's");
          }} /></label>
          {obj.producer === undefined && <span className="note">the product's data</span>}
          <label>Local time <select aria-label="Local time" value={typeof times.localtime === "string" ? times.localtime : ""}
            onChange={(e) => set("times", "localtime", e.target.value || undefined, `Local time ${e.target.value || "default"}`)}>
            <option value="">(default)</option>{LOCALTIMES.map((l) => <option key={l} value={l}>{l}</option>)}
          </select></label>
        </div>
      </fieldset>

      <fieldset className="press-block-part"><legend>Layout</legend>
        <div className="press-block-row">
          {geometryField("row_height", "Row height", true)}
          {geometryField("column_width", "Column width", true)}
        </div>
        <div className="press-block-row">
          {geometryField("header_column_width", "Name column", false)}
          {geometryField("header_row_height", "Header row", false)}
          <label><input type="checkbox" aria-label="Times as rows" checked={transpose}
            onChange={(e) => set("geometry", "transpose", e.target.checked ? true : undefined, e.target.checked ? "Times as rows" : "Times as columns")} /> Times as rows</label>
        </div>
        <div className="press-block-row">
          <label><input type="checkbox" aria-label="Show town names" checked={namesHeader.draw !== false}
            onChange={(e) => set(namesKey, "draw", e.target.checked ? undefined : false, e.target.checked ? "Show the town names" : "Hide the town names")} /> Town names</label>
          <label><input type="checkbox" aria-label="Show times" checked={timesHeader.draw !== false}
            onChange={(e) => set(timesKey, "draw", e.target.checked ? undefined : false, e.target.checked ? "Show the times" : "Hide the times")} /> Times</label>
          <label>as <Field label="Time format" size={10} list="press-time-formats" value={shown(timesHeader.format)} onApply={(t) => {
            set(timesKey, "format", t.trim() || undefined, t.trim() ? `Times as ${t.trim()}` : "Times as %a (default)");
          }} /></label>
          <datalist id="press-time-formats">{TIME_FORMATS.map((f) => <option key={f} value={f} />)}</datalist>
          {timesHeader.format === undefined && <span className="note">default %a (weekday)</span>}
        </div>
        <div className="press-block-row">
          <label>Stripe every <Field label="Stripe every" numeric size={3} value={shown(stripes.every)} onApply={(t) => {
            const n = t.trim() === "" ? 0 : Number(t);
            if (!Number.isInteger(n) || n < 0) return "A whole number (0: no stripes)";
            if (n === 0) { if (obj.stripes !== undefined) onEdit([{ op: "remove", path: [...path, "stripes"] }], "No stripes"); return; }
            set("stripes", "every", n, `Stripe every ${n} rows`);
          }} /> rows</label>
          <span>Lines <label><input type="checkbox" aria-label="Lines between columns" checked={grid.vertical === true}
            onChange={(e) => (e.target.checked ? set("grid", "vertical", true, "Lines between columns") : set("grid", "vertical", undefined, "No lines between columns"))} /> between columns</label>
          <label><input type="checkbox" aria-label="Lines between rows" checked={grid.horizontal === true}
            onChange={(e) => (e.target.checked ? set("grid", "horizontal", true, "Lines between rows") : set("grid", "horizontal", undefined, "No lines between rows"))} /> between rows</label></span>
        </div>
        {looks && obj.css === undefined && <div className="press-block-row">
          <span className="note">Grey lines and light blue stripes by default; other colours come from a stylesheet.</span>
          {sheet?.exists ? <button onClick={() => onEdit(sheetEdits(), `Use ${sheet.value}`)}>Use {sheet.value}</button>
            : sheet?.canCreate && onCreate ? <button title={`Creates ${sheet.file} (grey lines and light blue stripes, as the defaults) to edit the colours in`}
              onClick={() => onCreate(sheet.file, TABLE_CSS_TEXT, sheetEdits(), `Create ${sheet.value}`)}>Create {sheet.value}</button>
            : <span className="note">Set css and the classes in All settings.</span>}
        </div>}
      </fieldset>

      <fieldset className="press-block-part"><legend>Towns</legend>
        <TownTable towns={Array.isArray(obj.locations) ? obj.locations : undefined} path={[...path, "locations"]} onEdit={onEdit} label="Locations" keepOne />
      </fieldset>

      <fieldset className="press-block-part"><legend>Cells</legend>
        <CellList cells={Array.isArray(obj.cells) ? obj.cells : undefined} path={path} geometry={obj.geometry} sets={blocks?.symbolSets ?? []} onEdit={onEdit} />
      </fieldset>
    </section>
  );
}

const CELL_NOUN: Record<string, string> = { number: "number", symbol: "symbol", name: "town name", time: "time", constant: "text", text: "text by value", multisymbol: "symbol by rules" };

/** What each table cell draws, in order (they overlap in the same table cell, each at its own dx, dy). */
function CellList({ cells, path, geometry, sets, onEdit }: { cells: JsonValue[] | undefined; path: JsonPath; geometry: JsonValue | undefined; sets: PressBlocksDto["symbolSets"]; onEdit: Edit }) {
  const [type, setType] = useState<TableCellType>("number");
  const [what, setWhat] = useState("");
  const usable = sets.filter((s) => !s.problem && s.values && Object.keys(s.values).length > 0);
  const [set, setSet] = useState("");
  const list = cells ?? [];
  const cp = [...path, "cells"];
  const at = (i: number, key: string, v: JsonValue | undefined, has: boolean, label: string) =>
    onEdit(v === undefined ? (has ? [{ op: "remove", path: [...cp, i, key] }] : []) : [{ op: "set", path: [...cp, i, key], value: v }], label);
  const num = (i: number, key: string, label: string, o: Obj, positive = false) => (
    <label key={key}>{label} <Field label={`${label} of cell ${i + 1}`} numeric size={4} value={shown(o[key])} onApply={(t) => {
      if (t.trim() === "") { at(i, key, undefined, o[key] !== undefined, `Cell ${i + 1}: ${label} default`); return; }
      const n = Number(t);
      if (!Number.isFinite(n) || (positive && n <= 0)) return positive ? "A number above 0" : "Enter a number";
      at(i, key, n, true, `Cell ${i + 1}: ${label} ${n}`);
    }} /></label>
  );
  const add = () => {
    const chosen = usable.find((s) => s.set === (set || usable[0]?.set));
    const mapping = type === "symbol" && chosen ? { set: chosen.set, values: chosen.values!, ...(chosen.parameter ? { parameter: chosen.parameter } : {}), ...(chosen.scale !== undefined ? { scale: chosen.scale } : {}) } : undefined;
    const value = newCell(type, geometry, what.trim(), mapping);
    onEdit([cells ? { op: "insert", path: cp, index: list.length, value } : { op: "set", path: cp, value: [value] }], `Add a ${CELL_NOUN[type]} cell`);
    setWhat("");
  };
  return (
    <div className="press-items" role="group" aria-label="Cells">
      {list.length === 0 && <p className="note">No cells: only the headers, stripes and lines are drawn.</p>}
      {list.map((c, i) => {
        const o = isObj(c) ? c : {};
        const t = typeof o.type === "string" ? o.type : "number";
        const n = i + 1;
        const fmt = isObj(o.format) ? o.format : undefined;
        return (
          <div key={i} className="press-block-row" role="group" aria-label={`Cell ${n}`}>
            <span>{n}. {CELL_NOUN[t] ?? t}</span>
            {(t === "number" || t === "symbol" || t === "text") && <label>Parameter <Field label={`Parameter of cell ${n}`} size={12} value={shown(o.parameter)} onApply={(x) => {
              if (!x.trim()) return "Enter a parameter";
              at(i, "parameter", x.trim(), true, `Cell ${n}: ${x.trim()}`);
            }} /></label>}
            {t === "constant" && (typeof o.text === "string" ? <label>Text <Field label={`Text of cell ${n}`} size={12} value={o.text} onApply={(x) => {
              if (x === "") return "Enter a text";
              at(i, "text", x, true, `Cell ${n}: text`);
            }} /></label> : <span className="note">a text per language (All settings)</span>)}
            {(t === "time") && <label>Format <Field label={`Format of cell ${n}`} size={8} list="press-time-formats" value={shown(o.format)} onApply={(x) => {
              at(i, "format", x.trim() || undefined, o.format !== undefined, `Cell ${n}: format ${x.trim() || "default"}`);
            }} /></label>}
            {t === "number" && <label>Decimals <Field label={`Decimals of cell ${n}`} numeric size={2} value={shown(fmt?.precision)} onApply={(x) => {
              const p = x.trim() === "" ? 0 : Number(x);
              if (!Number.isInteger(p) || p < 0 || p > 6) return "0-6";
              onEdit(fmt ? [{ op: "set", path: [...cp, i, "format", "precision"], value: p }] : [{ op: "set", path: [...cp, i, "format"], value: { precision: p } }], `Cell ${n}: ${p} decimals`);
            }} /></label>}
            {(t === "number" || t === "symbol" || t === "text" || t === "multisymbol") && <label title="Multiplies the value before the format and the symbol choice, e.g. 1.944 for m/s to knots">× <Field label={`Factor of cell ${n}`} numeric size={4} value={shown(o.factor)} onApply={(x) => {
              if (x.trim() === "") { at(i, "factor", undefined, o.factor !== undefined, `Cell ${n}: no factor`); return; }
              const f = Number(x);
              if (!Number.isFinite(f) || f === 0) return "A number other than 0";
              at(i, "factor", f === 1 ? undefined : f, o.factor !== undefined || f !== 1, `Cell ${n}: factor ${f}`);
            }} /></label>}
            {(t === "symbol" || t === "multisymbol") && num(i, "scale", "Size", o, true)}
            {t === "symbol" && Array.isArray(o.symbols) && <span className="note">{o.symbols.length} symbols</span>}
            {num(i, "dx", "dx", o)}{num(i, "dy", "dy", o)}
            <button className="icon" aria-label={`Remove cell ${n}`} title="Remove the cell" onClick={() => onEdit([{ op: "remove", path: [...cp, i] }], `Remove cell ${n}`)}>×</button>
          </div>
        );
      })}
      <div className="press-block-row">
        <select aria-label="New cell type" value={type} onChange={(e) => setType(e.target.value as TableCellType)}>
          {TABLE_CELL_TYPES.map((x) => <option key={x} value={x}>{CELL_NOUN[x]}</option>)}
        </select>
        {type === "number" && <input aria-label="New cell parameter" size={12} placeholder="Temperature" value={what} onChange={(e) => setWhat(e.target.value)} />}
        {type === "constant" && <input aria-label="New cell text" size={12} placeholder="text" value={what} onChange={(e) => setWhat(e.target.value)} />}
        {type === "symbol" && (usable.length ? <select aria-label="New cell symbol set" value={set || usable[0]!.set} onChange={(e) => setSet(e.target.value)}>
          {usable.map((s) => <option key={s.set} value={s.set}>{s.set}</option>)}
        </select> : <span className="note">no symbol set with a mapping: the symbols are added in All settings</span>)}
        <button onClick={add}>Add cell</button>
      </div>
    </div>
  );
}
