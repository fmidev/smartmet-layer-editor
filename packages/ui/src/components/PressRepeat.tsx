// The form of a repeat layer (press-layers.md 8.9): the copies of its inner layers over times and positions. The
// inner layers are written once (for the first copy) and edited as any layer; here the times entries, the grid and
// the settings of single copies.

import { useState } from "react";
import {
  convertEntry, countFromTimesEdits, entryForm, formatRepeatTime, parseIntList, repeatCopies, repeatProblems, repeatSetPaths, repeatZone,
  timesFromCountEdits, zoneEdits, type JsonEdit, type JsonPath, type JsonValue, type RepeatEntryForm,
} from "@smartmet-layer-editor/core";
import { useHelpTopic } from "../help/Help";
import { Field, Placement, shown } from "./PressBlocks";

type Obj = { [k: string]: JsonValue };
const isObj = (v: JsonValue | undefined): v is Obj => typeof v === "object" && v !== null && !Array.isArray(v);
type Edit = (edits: JsonEdit[], label: string) => void;

const FORM_LABELS: Record<RepeatEntryForm, string> = { every: "every N hours", days: "days at an hour", one: "one time" };

/** A whole number lo…hi from a field, else the problem. */
const intIn = (t: string, lo: number, hi: number): number | string => {
  const n = Number(t);
  return t.trim() !== "" && Number.isInteger(n) && n >= lo && n <= hi ? n : `A whole number ${lo}…${hi}`;
};

/** The value a set field means: JSON when it parses, else the text. */
const parseValue = (t: string): JsonValue => { try { return JSON.parse(t) as JsonValue; } catch { return t; } };

/** The value written at `<inner qid>.<path>` in the inner layers (the template a copy's set replaces). */
function templateValue(layers: JsonValue | undefined, key: string): JsonValue | undefined {
  const find = (ls: JsonValue | undefined): JsonValue | undefined => {
    if (!Array.isArray(ls)) return undefined;
    for (const l of ls) {
      if (!isObj(l)) continue;
      if (typeof l.qid === "string" && key.startsWith(`${l.qid}.`)) {
        let v: JsonValue | undefined = l;
        for (const k of key.slice(l.qid.length + 1).split(".")) v = Array.isArray(v) ? v[Number(k)] : isObj(v) ? v[k] : undefined;
        if (v !== undefined) return v;
      }
      const inner = find(l.layers);
      if (inner !== undefined) return inner;
    }
    return undefined;
  };
  return find(layers);
}

/** `qidTaken`: another repeat of the product has the same qid. */
export function RepeatForm({ obj, path, onEdit, qidTaken }: { obj: Obj; path: JsonPath; onEdit: Edit; qidTaken?: boolean }) {
  useHelpTopic("press-repeat");
  const byTimes = obj.times !== undefined || obj.count === undefined;
  const times = Array.isArray(obj.times) ? obj.times : [];
  const copies = repeatCopies(obj);
  const problems = [...(qidTaken ? [`Another repeat has the qid ${String(obj.qid)}: the server refuses the product`] : []), ...repeatProblems(obj)];
  const grid = isObj(obj.grid) ? obj.grid : undefined;
  const zone = repeatZone(times);

  const setEntry = (i: number, value: JsonValue, label: string) => onEdit([{ op: "set", path: [...path, "times", i], value }], label);
  const addEntry = () => {
    const last = copies[copies.length - 1]?.time;
    const value: Obj = { day: last ? last.day + 1 : 0, hour: last?.hour ?? 12, ...(zone === "utc" ? { localtime: "utc" } : zone !== "product" && zone !== "mixed" ? { hour_tz: zone } : {}) };
    onEdit([Array.isArray(obj.times) ? { op: "insert", path: [...path, "times"], index: times.length, value } : { op: "set", path: [...path, "times"], value: [value] }], "Add times");
  };
  const removeEntry = (i: number) => onEdit([{ op: "remove", path: [...path, "times", i] }], `Remove times entry ${i + 1}`);

  const gridSet = (key: string, t: string) => {
    if (t.trim() === "") {
      if (grid?.[key] === undefined) return;
      onEdit(Object.keys(grid).length === 1 ? [{ op: "remove", path: [...path, "grid"] }] : [{ op: "remove", path: [...path, "grid", key] }], `Grid ${key}: default`);
      return;
    }
    const n = Number(t);
    if (key === "columns" ? !(Number.isInteger(n) && n >= 1) : !Number.isFinite(n)) return key === "columns" ? "A whole number from 1" : "Enter a number";
    const v = key === "columns" ? n : Math.round(n * 10) / 10;
    onEdit([grid ? { op: "set", path: [...path, "grid", key], value: v } : { op: "set", path: [...path, "grid"], value: { [key]: v } }], `Grid ${key} ${v}`);
  };

  /** The copies with copy i changed: padded with {} up to i, trailing empty ones dropped, the key removed when none is left. */
  const copyEdit = (i: number, change: (c: Obj) => Obj, label: string) => {
    const list = (Array.isArray(obj.copies) ? obj.copies : []).map((c) => (isObj(c) ? c : {}));
    while (list.length <= i) list.push({});
    list[i] = change(list[i]!);
    while (list.length > 0 && Object.keys(list[list.length - 1]!).length === 0) list.pop();
    onEdit([list.length === 0 ? { op: "remove", path: [...path, "copies"] } : { op: "set", path: [...path, "copies"], value: list }], label);
  };
  const without = (o: Obj, key: string): Obj => Object.fromEntries(Object.entries(o).filter(([k]) => k !== key));
  const copyOf = (i: number): Obj => (Array.isArray(obj.copies) && isObj(obj.copies[i]) ? obj.copies[i] as Obj : {});
  const setOf = (i: number): Obj => (isObj(copyOf(i).set) ? copyOf(i).set as Obj : {});
  const putSet = (i: number, key: string, v: JsonValue | undefined, label: string) => copyEdit(i, (c) => {
    const s = { ...(isObj(c.set) ? c.set : {}) };
    if (v === undefined) delete s[key]; else s[key] = v;
    return Object.keys(s).length === 0 ? without(c, "set") : { ...c, set: s };
  }, label);
  const paths = repeatSetPaths(obj);
  const listId = `repeat-set-${path.join("-")}`;

  return (
    <section className="press-block-form" aria-label="Repeat">
      <Placement obj={obj} path={path} keys={["x", "y"]} onEdit={onEdit} />
      {problems.map((p) => <p key={p} className="error" role="alert">{p}</p>)}
      <div className="press-block-row" role="radiogroup" aria-label="Copies by">
        <label><input type="radio" checked={byTimes} onChange={() => { if (!byTimes) onEdit(timesFromCountEdits(path, obj), "Copies over times"); }} /> one per time</label>
        <label><input type="radio" checked={!byTimes} onChange={() => { if (byTimes) onEdit(countFromTimesEdits(path, obj), "Copies by count"); }} /> a number of copies (positions only)</label>
      </div>

      {byTimes ? (
        <fieldset className="press-block-part"><legend>Times</legend>
          <p className="note">The inner layers are written for the first time; each copy moves all their times by the hours from it.</p>
          {times.map((e, i) => <TimesEntry key={i} entry={e} n={i + 1} onSet={(v, label) => setEntry(i, v, label)} onRemove={() => removeEntry(i)} />)}
          <div className="press-block-row">
            <button onClick={addEntry}>Add times</button>
            <label>Hours in <select aria-label="Hours in" value={zone === "product" || zone === "utc" ? zone : zone === "mixed" ? "" : "zone"}
              onChange={(e) => { const z = e.target.value; if (z === "zone") onEdit(zoneEdits(path, times, "Europe/Helsinki"), "Hours in Europe/Helsinki"); else if (z) onEdit(zoneEdits(path, times, z), z === "utc" ? "Hours in UTC" : "Hours in local time"); }}>
              {zone === "mixed" && <option value="">(different zones)</option>}
              <option value="product">local time</option><option value="utc">UTC</option><option value="zone">a zone…</option>
            </select></label>
            {zone !== "product" && zone !== "utc" && zone !== "mixed" && <Field label="Zone" size={16} value={zone} onApply={(t) => {
              if (t.trim() === "") return "Enter a zone name such as Europe/Helsinki";
              onEdit(zoneEdits(path, times, t.trim()), `Hours in ${t.trim()}`);
            }} />}
          </div>
        </fieldset>
      ) : (
        <div className="press-block-row">
          <label>Copies <Field label="Copies" numeric size={4} value={shown(obj.count)} onApply={(t) => {
            const n = intIn(t, 1, 1000);
            if (typeof n === "string") return n;
            onEdit([{ op: "set", path: [...path, "count"], value: n }], `${n} copies`);
          }} /></label>
        </div>
      )}

      <div className="press-block-row" role="group" aria-label="Grid">
        <span className="note">Grid</span>
        <label>columns <Field label="Grid columns" numeric size={3} value={shown(grid?.columns)} onApply={(t) => gridSet("columns", t)} /></label>
        <label>dx <Field label="Grid dx" numeric size={5} value={shown(grid?.dx)} onApply={(t) => gridSet("dx", t)} /></label>
        <label>dy <Field label="Grid dy" numeric size={5} value={shown(grid?.dy)} onApply={(t) => gridSet("dy", t)} /></label>
        <span className="note">(columns empty: one row)</span>
      </div>

      <fieldset className="press-block-part"><legend>Copies ({copies.length})</legend>
        <datalist id={listId}>{paths.map((p) => <option key={p} value={p} />)}</datalist>
        <table className="press-repeat-copies">
          <thead><tr><th>#</th>{byTimes && <th>Time</th>}<th>x</th><th>y</th><th>Set</th></tr></thead>
          <tbody>
            {copies.map((c) => {
              const own = copyOf(c.index), set = setOf(c.index);
              const axis = (k: "x" | "y") => (
                <Field label={`Copy ${c.index + 1} ${k}`} numeric size={5} value={shown(own[k])} onApply={(t) => {
                  if (t.trim() === "") { if (own[k] !== undefined) copyEdit(c.index, (o) => without(o, k), `Copy ${c.index + 1} ${k}: grid`); return; }
                  const n = Number(t);
                  if (!Number.isFinite(n)) return "Enter a number, or empty for the grid position";
                  copyEdit(c.index, (o) => ({ ...o, [k]: Math.round(n * 10) / 10 }), `Copy ${c.index + 1} ${k} ${n}`);
                }} />
              );
              return (
                <tr key={c.index}>
                  <td>{c.index + 1}</td>
                  {byTimes && <td>{c.time ? formatRepeatTime(c.time) : ""}</td>}
                  <td>{axis("x")}{own.x === undefined && <span className="note"> {c.gridX}</span>}</td>
                  <td>{axis("y")}{own.y === undefined && <span className="note"> {c.gridY}</span>}</td>
                  <td>
                    {Object.entries(set).map(([k, v]) => (
                      <div key={k} className="press-repeat-set">
                        <code>{k}</code> = <Field label={`Copy ${c.index + 1} ${k}`} size={22} value={shown(v)} onApply={(t) => putSet(c.index, k, parseValue(t), `Copy ${c.index + 1}: ${k}`)} />
                        <button aria-label={`Copy ${c.index + 1}: remove ${k}`} title="As in the inner layers again" onClick={() => putSet(c.index, k, undefined, `Copy ${c.index + 1}: ${k} as written`)}>×</button>
                      </div>
                    ))}
                    <AddSet list={listId} n={c.index + 1} taken={Object.keys(set)} onAdd={(k) => {
                      const v = templateValue(obj.layers, k);
                      if (v === undefined) return `No inner layer has ${k}: give <inner qid>.<path> of a value written in it`;
                      putSet(c.index, k, v, `Copy ${c.index + 1}: set ${k}`);
                    }} />
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </fieldset>
    </section>
  );
}

/** One times entry: its form and the fields of that form. */
function TimesEntry({ entry, n, onSet, onRemove }: { entry: JsonValue; n: number; onSet: (v: JsonValue, label: string) => void; onRemove: () => void }) {
  const e = isObj(entry) ? entry : {};
  const form = entryForm(e) ?? "one";
  const from = isObj(e.from) ? e.from : {};
  const num = (label: string, value: JsonValue | undefined, lo: number, hi: number, put: (v: number) => Obj) => (
    <label>{label} <Field label={`Entry ${n} ${label}`} numeric size={3} value={shown(value)} onApply={(t) => {
      const v = intIn(t, lo, hi);
      if (typeof v === "string") return v;
      onSet(put(v), `Times entry ${n}: ${label} ${v}`);
    }} /></label>
  );
  return (
    <div className="press-block-row" role="group" aria-label={`Times entry ${n}`}>
      <select aria-label={`Entry ${n} form`} value={form} onChange={(ev) => onSet(convertEntry(e, ev.target.value as RepeatEntryForm), `Times entry ${n}: ${FORM_LABELS[ev.target.value as RepeatEntryForm]}`)}>
        {(Object.keys(FORM_LABELS) as RepeatEntryForm[]).map((f) => <option key={f} value={f}>{FORM_LABELS[f]}</option>)}
      </select>
      {form === "every" && <>
        {num("from day", from.day, -366, 366, (v) => ({ ...e, from: { ...from, day: v } }))}
        {num("hour", from.hour, 0, 23, (v) => ({ ...e, from: { ...from, hour: v } }))}
        {num("every", e.every, 1, 8784, (v) => ({ ...e, every: v }))}
        {num("count", e.count, 1, 1000, (v) => ({ ...e, count: v }))}
      </>}
      {form === "days" && <>
        <label>days <Field label={`Entry ${n} days`} size={12} value={Array.isArray(e.days) ? e.days.join(", ") : ""} onApply={(t) => {
          const r = parseIntList(t, -366, 366);
          if ("problem" in r) return r.problem;
          if (r.value.length === 0) return "At least one day";
          onSet({ ...e, days: r.value }, `Times entry ${n}: days ${r.value.join(", ")}`);
        }} /></label>
        {num("hour", e.hour, 0, 23, (v) => ({ ...e, hour: v }))}
      </>}
      {form === "one" && <>
        {num("day", e.day, -366, 366, (v) => ({ ...e, day: v }))}
        {num("hour", e.hour, 0, 23, (v) => ({ ...e, hour: v }))}
      </>}
      <button aria-label={`Remove times entry ${n}`} onClick={onRemove}>×</button>
    </div>
  );
}

/** A new set key of a copy, from the paths written in the inner layers. */
function AddSet({ list, n, taken, onAdd }: { list: string; n: number; taken: string[]; onAdd: (key: string) => string | undefined }) {
  const [key, setKey] = useState("");
  const [bad, setBad] = useState<string>();
  const add = () => {
    const k = key.trim();
    if (k === "") return;
    if (taken.includes(k)) { setBad(`${k} is set already`); return; }
    const why = onAdd(k);
    setBad(why);
    if (!why) setKey("");
  };
  return (
    <div className="press-repeat-set">
      <input aria-label={`Copy ${n}: setting to change`} list={list} size={22} placeholder="inner qid.setting" value={key} aria-invalid={!!bad}
        onChange={(e) => { setKey(e.target.value); setBad(undefined); }} onKeyDown={(e) => { if (e.key === "Enter") add(); }} />
      <button onClick={add} disabled={key.trim() === ""}>Set</button>
      {bad && <span className="error" role="alert"> {bad}</span>}
    </div>
  );
}
