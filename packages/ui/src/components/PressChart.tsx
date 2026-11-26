// The form of a press chart (docs/press-layers.md 15): placement and font, the location and its observation
// station, the period, the series (observations, forecasts, normals; their colours in the product styles), the
// axes, the grid and the title.

import { useState } from "react";
import {
  CHART_AGGREGATES, CHART_PERIODS, CHART_SERIES_PRESETS, CHART_SERIES_TYPES, chartPeriodId, chartProblems, intListText,
  isObservationProducer, monthlyAggregate, OBSERVATION_PRODUCERS, parseDash, parseIntList, seriesColour, seriesStyle, unusedClass,
  type JsonEdit, type JsonPath, type JsonValue,
} from "@smartmet-layer-editor/core";
import { useHelpTopic } from "../help/Help";
import { Field, Placement, shown } from "./PressBlocks";
import { FontRow } from "./PressTable";

type Obj = { [k: string]: JsonValue };
const isObj = (v: JsonValue | undefined): v is Obj => typeof v === "object" && v !== null && !Array.isArray(v);
type Edit = (edits: JsonEdit[], label: string) => void;

const X_FORMATS = ["%-d", "%-d.%-m.", "%a", "%~b", "%b"];
const TITLE_FORMATS = ["%~B %Y", "%~B", "%Y"];

/** Edits that set (or with undefined remove) `key` of the object at `path`/`sub`, making the object when missing. */
function setIn(obj: Obj, path: JsonPath, sub: string, key: string, v: JsonValue | undefined): JsonEdit[] {
  const o = obj[sub];
  if (v === undefined) return isObj(o) && o[key] !== undefined ? [{ op: "remove", path: [...path, sub, key] }] : [];
  return [isObj(o) ? { op: "set", path: [...path, sub, key], value: v } : { op: "set", path: [...path, sub], value: { [key]: v } }];
}

/** The edits that give the class `cls` the rule in the product's `defs.styles`. */
function styleEdits(root: JsonValue | undefined, cls: string, rule: Obj): JsonEdit[] {
  const defs = isObj(root) ? root.defs : undefined;
  if (!isObj(defs)) return [{ op: "set", path: ["defs"], value: { styles: { [`.${cls}`]: rule } } }];
  if (!isObj(defs.styles)) return [{ op: "set", path: ["defs", "styles"], value: { [`.${cls}`]: rule } }];
  return [{ op: "set", path: ["defs", "styles", `.${cls}`], value: rule }];
}

/** The form of a press chart; `root` is the product (its `defs.styles` colour the series). */
export function ChartForm({ obj, path, root, onEdit }: { obj: Obj; path: JsonPath; root: JsonValue | undefined; onEdit: Edit }) {
  useHelpTopic("press-chart");
  const loc = isObj(obj.location) ? obj.location : {};
  const period = isObj(obj.period) ? obj.period : {};
  const series = Array.isArray(obj.series) ? obj.series : [];
  const problems = chartProblems(obj);
  const set = (sub: string, key: string, v: JsonValue | undefined, label: string) => { const e = setIn(obj, path, sub, key, v); if (e.length) onEdit(e, label); };
  const num = (sub: string, key: string, label: string, check: (n: number) => string | undefined, int = true, size = 4) => {
    const o = isObj(obj[sub]) ? obj[sub] as Obj : {};
    return (
      <label key={`${sub}.${key}`}>{label} <Field label={label} numeric size={size} value={shown(o[key])} onApply={(t) => {
        if (t.trim() === "") { set(sub, key, undefined, `${label}: default`); return; }
        const n = Number(t);
        if (!Number.isFinite(n) || (int && !Number.isInteger(n))) return int ? "A whole number" : "Enter a number";
        const bad = check(n);
        if (bad) return bad;
        set(sub, key, n, `${label} ${n}`);
      }} /></label>
    );
  };

  // the period: a choice, or the ends of its own
  const periodId = chartPeriodId(obj.period);
  const pickPeriod = (id: string) => {
    const p = CHART_PERIODS.find((c) => c.id === id);
    if (!p) return;
    const edits: JsonEdit[] = [{ op: "set", path: [...path, "period"], value: p.period }];
    if (p.period.step === "month") edits.push(...monthlyEdits());
    onEdit(edits, p.label);
  };
  const monthlyEdits = (): JsonEdit[] => series.flatMap((s, i) => {
    const a = monthlyAggregate(s);
    return a ? [{ op: "set", path: [...path, "series", i, "aggregate"], value: a } as JsonEdit] : [];
  });
  const end = (which: "from" | "to") => {
    const raw = period[which];
    const o: Obj = raw === "month_start" ? { month_start: true } : isObj(raw) ? raw : {};
    const put = (key: string, v: JsonValue | undefined, label: string) => {
      const next: Obj = { ...o };
      if (v === undefined) delete next[key]; else next[key] = v;
      onEdit([isObj(obj.period) ? { op: "set", path: [...path, "period", which], value: next } : { op: "set", path: [...path, "period"], value: { [which]: next } }], label);
    };
    const field = (key: string, label: string, lim: number) => (
      <label key={key}>{label} <Field label={`${which === "from" ? "From" : "To"} ${key}`} numeric size={4} value={shown(o[key])} onApply={(t) => {
        if (t.trim() === "") { put(key, undefined, `${label}: 0`); return; }
        const n = Number(t);
        if (!Number.isInteger(n) || Math.abs(n) > lim) return `A whole number within ±${lim}`;
        put(key, n, `${which === "from" ? "From" : "To"} ${label.toLowerCase()} ${n}`);
      }} /></label>
    );
    return (
      <div className="press-block-row" role="group" aria-label={which === "from" ? "First day" : "Last day"}>
        <span>{which === "from" ? "From" : "To"}</span>
        {field("day", "Day", 366)}{field("months", "Months", 12)}
        {which === "from" && <label><input type="checkbox" aria-label="From the month start" checked={o.month_start === true || (raw === undefined)}
          onChange={(e) => put("month_start", e.target.checked ? true : undefined, e.target.checked ? "From the first day of the month" : "From the day")} /> first day of the month</label>}
      </div>
    );
  };

  return (
    <section className="press-block-form" aria-label="Chart">
      {problems.map((p) => <p key={p} className="error" role="alert">{p}</p>)}
      <Placement obj={obj} path={path} keys={["x", "y", "width", "height"]} onEdit={onEdit} />
      <FontRow obj={obj} path={path} onEdit={onEdit} />

      <fieldset className="press-block-part"><legend>Place</legend>
        <div className="press-block-row">
          <label>Name <Field label="Place name" size={16} value={shown(loc.name)} onApply={(t) => {
            if (!t.trim()) return "Enter a name";
            set("location", "name", t.trim(), `Place ${t.trim()}`);
          }} /></label>
          {(["longitude", "latitude"] as const).map((k) => (
            <label key={k}>{k === "longitude" ? "Lon" : "Lat"} <Field label={k === "longitude" ? "Longitude" : "Latitude"} numeric size={7} value={shown(loc[k])} onApply={(t) => {
              const n = Number(t);
              const lim = k === "longitude" ? 180 : 90;
              if (t.trim() === "" || !Number.isFinite(n) || Math.abs(n) > lim) return `A number within ±${lim}`;
              set("location", k, n, `Set the ${k}`);
            }} /></label>
          ))}
          <label>Station <Field label="Station fmisid" numeric size={7} value={shown(loc.fmisid)} onApply={(t) => {
            if (t.trim() === "") { set("location", "fmisid", undefined, "No station"); return; }
            const n = Number(t);
            if (!Number.isInteger(n) || n <= 0) return "A station number (fmisid)";
            set("location", "fmisid", n, `Station ${n}`);
          }} /></label>
        </div>
        <p className="note">Forecasts and normals are read at the longitude and latitude, observations at the station.</p>
      </fieldset>

      <fieldset className="press-block-part"><legend>Period</legend>
        <div className="press-block-row">
          <select aria-label="Period" value={periodId} onChange={(e) => pickPeriod(e.target.value)}>
            {CHART_PERIODS.map((p) => <option key={p.id} value={p.id}>{p.label}</option>)}
            <option value="" disabled>Days of its own</option>
          </select>
          <label>Slots <select aria-label="Slots" value={period.step === "month" ? "month" : "day"} onChange={(e) => {
            const month = e.target.value === "month";
            onEdit([...setIn(obj, path, "period", "step", month ? "month" : undefined), ...(month ? monthlyEdits() : [])], month ? "A slot per month" : "A slot per day");
          }}><option value="day">a day each</option><option value="month">a month each</option></select></label>
        </div>
        {end("from")}{end("to")}
        <p className="note">Days are counted from the product day: -1 is yesterday.</p>
      </fieldset>

      <fieldset className="press-block-part"><legend>Series</legend>
        <SeriesList series={series} path={[...path, "series"]} chart={obj} root={root} onEdit={onEdit} />
      </fieldset>

      <fieldset className="press-block-part"><legend>Axes and title</legend>
        <div className="press-block-row">
          <label>Dates as <Field label="Date format" size={9} list="press-chart-x-formats" value={shown(isObj(obj.x_axis) ? obj.x_axis.format : undefined)} onApply={(t) => {
            set("x_axis", "format", t.trim() || undefined, t.trim() ? `Dates as ${t.trim()}` : "Dates as %-d (default)");
          }} /></label>
          <datalist id="press-chart-x-formats">{X_FORMATS.map((f) => <option key={f} value={f} />)}</datalist>
          {num("x_axis", "every", "Every", (n) => (n < 1 ? "At least 1" : undefined), true, 3)}
          <span className="note">slots</span>
        </div>
        <div className="press-block-row">
          {num("y_axis", "max_ticks", "Values at most", (n) => (n < 3 ? "At least 3" : undefined), true, 3)}
          {num("y_axis", "label_every", "Label every", (n) => (n < 1 ? "At least 1" : undefined), true, 3)}
          <label><input type="checkbox" aria-label="Grid lines" checked={isObj(obj.grid)}
            onChange={(e) => onEdit(e.target.checked ? [{ op: "set", path: [...path, "grid"], value: { class: "grid" } }] : [{ op: "remove", path: [...path, "grid"] }],
              e.target.checked ? "Grid lines" : "No grid lines")} /> Grid lines</label>
        </div>
        <TitleRow obj={obj} path={path} onEdit={onEdit} />
      </fieldset>
    </section>
  );
}

/** The title: a fixed text or the date of the period's last day (with a range when the first day differs). */
function TitleRow({ obj, path, onEdit }: { obj: Obj; path: JsonPath; onEdit: Edit }) {
  const t = isObj(obj.title) ? obj.title : undefined;
  const mode = !t ? "none" : t.format !== undefined ? "date" : "text";
  const setMode = (m: string) => {
    if (m === "none") { onEdit([{ op: "remove", path: [...path, "title"] }], "No title"); return; }
    const keep: Obj = {};
    for (const k of ["class", "dy"]) if (t && t[k] !== undefined) keep[k] = t[k];
    onEdit([{ op: "set", path: [...path, "title"], value: m === "date" ? { ...keep, format: "%~B %Y", range_format: "%~B" } : { ...keep, text: "Otsikko" } }], m === "date" ? "Title from the dates" : "Title text");
  };
  const put = (k: string, v: JsonValue | undefined, label: string) => onEdit(v === undefined ? [{ op: "remove", path: [...path, "title", k] }] : [{ op: "set", path: [...path, "title", k], value: v }], label);
  return (
    <div className="press-block-row">
      <label>Title <select aria-label="Title" value={mode} onChange={(e) => setMode(e.target.value)}>
        <option value="none">none</option><option value="text">text</option><option value="date">from the dates</option>
      </select></label>
      {mode === "text" && (typeof t!.text === "string" ? <Field label="Title text" size={18} value={t!.text} onApply={(x) => {
        if (!x.trim()) return "Enter a text";
        put("text", x, "Title text");
      }} /> : <span className="note">a text per language (All settings)</span>)}
      {mode === "date" && <>
        <label>as <Field label="Title format" size={8} list="press-chart-title-formats" value={shown(t!.format)} onApply={(x) => {
          if (!x.trim()) return "Enter a format";
          put("format", x.trim(), `Title as ${x.trim()}`);
        }} /></label>
        <label>from <Field label="Title range format" size={6} list="press-chart-title-formats" value={shown(t!.range_format)} onApply={(x) => {
          put("range_format", x.trim() || undefined, x.trim() ? `Title from ${x.trim()}` : "Title of the last day only");
        }} /></label>
        <datalist id="press-chart-title-formats">{TITLE_FORMATS.map((f) => <option key={f} value={f} />)}</datalist>
      </>}
    </div>
  );
}

/** The series of a chart, drawn in order: what each reads, how it is drawn and its colour. */
function SeriesList({ series, path, chart, root, onEdit }: { series: JsonValue[]; path: JsonPath; chart: Obj; root: JsonValue | undefined; onEdit: Edit }) {
  const [preset, setPreset] = useState(CHART_SERIES_PRESETS[0]!.id);
  const styles = isObj(root) && isObj(root.defs) ? root.defs.styles : undefined;
  const ownCss = typeof chart.css === "string";
  const monthly = isObj(chart.period) && chart.period.step === "month";
  const at = (i: number, key: string, v: JsonValue | undefined, has: boolean, label: string) =>
    onEdit(v === undefined ? (has ? [{ op: "remove", path: [...path, i, key] }] : []) : [{ op: "set", path: [...path, i, key], value: v }], label);

  const add = () => {
    const p = CHART_SERIES_PRESETS.find((x) => x.id === preset)!;
    const s: Obj = { ...p.series, class: unusedClass(series, String(p.series.class)) };
    if (monthly && !isObj(s.aggregate)) s.aggregate = monthlyAggregate(s)!;
    const edits: JsonEdit[] = [series.length || Array.isArray(chart.series) ? { op: "insert", path, index: series.length, value: s } : { op: "set", path, value: [s] }];
    if (!ownCss && !seriesColour(styles, String(s.class), s.type)) edits.push(...styleEdits(root, String(s.class), seriesStyle(s.type, p.colour)));
    onEdit(edits, `Add ${p.label.toLowerCase()}`);
  };

  return (
    <div className="press-items" role="group" aria-label="Series list">
      {series.length === 0 && <p className="note">No series yet.</p>}
      {series.map((raw, i) => {
        const s = isObj(raw) ? raw : {};
        const n = i + 1;
        const type = typeof s.type === "string" ? s.type : "line";
        const producer = typeof s.producer === "string" ? s.producer : undefined;
        const obs = isObservationProducer(producer ?? chart.producer);
        const agg = isObj(s.aggregate) ? s.aggregate : undefined;
        const cls = typeof s.class === "string" ? s.class : "series";
        const colour = seriesColour(styles, cls, type);
        const params = obs ? OBSERVATION_PRODUCERS[String(producer ?? chart.producer)] ?? [] : [];
        return (
          <div key={i} className="press-chart-series" role="group" aria-label={`Series ${n}`}>
            <div className="press-block-row">
              <span>{n}.</span>
              <select aria-label={`Type of series ${n}`} value={type} onChange={(e) => {
                const t = e.target.value;
                const edits: JsonEdit[] = [{ op: "set", path: [...path, i, "type"], value: t }];
                // width and offset are for bars and marks only
                if (t === "line") for (const k of ["width", "offset"]) if (s[k] !== undefined) edits.push({ op: "remove", path: [...path, i, k] });
                if (colour && !ownCss) edits.push(...styleEdits(root, cls, seriesStyle(t, colour, isObj(styles) ? styles[`.${cls}`] : undefined)));
                onEdit(edits, `Series ${n}: ${t}`);
              }}>{CHART_SERIES_TYPES.map((t) => <option key={t} value={t}>{t === "reference" ? "mark" : t}</option>)}</select>
              <label>Data <Field label={`Producer of series ${n}`} size={14} list="press-chart-producers" value={producer ?? ""} onApply={(x) => {
                at(i, "producer", x.trim() || undefined, producer !== undefined, x.trim() ? `Series ${n}: ${x.trim()}` : `Series ${n}: the chart's data`);
              }} /></label>
              {producer === undefined && <span className="note">{chart.producer ? String(chart.producer) : "default model"}</span>}
              <label>Parameter <Field label={`Parameter of series ${n}`} size={16} list={obs ? `press-chart-obs-${i}` : undefined} value={shown(s.parameter)} onApply={(x) => {
                if (!x.trim()) return "Enter a parameter";
                at(i, "parameter", x.trim(), true, `Series ${n}: ${x.trim()}`);
              }} /></label>
              {obs && <datalist id={`press-chart-obs-${i}`}>{params.map((p) => <option key={p} value={p} />)}</datalist>}
              {ownCss ? <span className="note" title={String(chart.css)}>class {cls}</span>
                : <input type="color" aria-label={`Colour of series ${n}`} value={colour && /^#[0-9a-f]{6}$/i.test(colour) ? colour : "#000000"} onChange={(e) => {
                  const c = e.target.value;
                  // a series of the default class shares it with the others: it gets one of its own
                  const own = typeof s.class === "string" ? s.class : unusedClass(series, "series");
                  onEdit([...(typeof s.class === "string" ? [] : [{ op: "set", path: [...path, i, "class"], value: own } as JsonEdit]),
                    ...styleEdits(root, own, seriesStyle(type, c, isObj(styles) ? styles[`.${own}`] : undefined))], `Series ${n}: colour ${c}`);
                }} />}
              <button className="icon" aria-label={`Remove series ${n}`} title="Remove the series" onClick={() => onEdit([{ op: "remove", path: [...path, i] }], `Remove series ${n}`)}>×</button>
            </div>
            <div className="press-block-row">
              <label>Combine <select aria-label={`Aggregate of series ${n}`} value={typeof agg?.function === "string" ? agg.function : ""} onChange={(e) => {
                const f = e.target.value;
                if (!f) { at(i, "aggregate", undefined, agg !== undefined, `Series ${n}: no aggregate`); return; }
                const value: Obj = agg ? { ...agg, function: f } : obs ? { function: f, allow_missing: true } : { function: f, hours: [0, 23], allow_missing: true };
                at(i, "aggregate", value, true, `Series ${n}: ${f}`);
              }}>
                <option value="" disabled={monthly}>{obs ? "the daily value" : "the value at the hour"}</option>
                {CHART_AGGREGATES.map((f) => <option key={f} value={f}>{f}</option>)}
              </select></label>
              {!obs && agg && <label>hours <Field label={`Hours of series ${n}`} size={7} value={intListText(agg.hours)} onApply={(x) => {
                const r = parseIntList(x, -48, 48);
                if ("problem" in r) return r.problem;
                if (r.value.length !== 2 || r.value[0]! > r.value[1]!) return "From and to, e.g. 8, 19";
                at(i, "aggregate", { ...agg, hours: r.value }, true, `Series ${n}: hours ${r.value.join("-")}`);
              }} /></label>}
              {!obs && !agg && <label>Hour <Field label={`Hour of series ${n}`} numeric size={3} value={shown(s.hour)} onApply={(x) => {
                if (x.trim() === "") { at(i, "hour", undefined, s.hour !== undefined, `Series ${n}: hour 12`); return; }
                const h = Number(x);
                if (!Number.isInteger(h) || h < 0 || h > 23) return "A whole hour 0-23";
                at(i, "hour", h, true, `Series ${n}: hour ${h}`);
              }} /></label>}
              {agg && <label><input type="checkbox" aria-label={`Skip missing days of series ${n}`} checked={agg.allow_missing === true}
                onChange={(e) => {
                  const { allow_missing: _, ...rest } = agg;
                  at(i, "aggregate", e.target.checked ? { ...rest, allow_missing: true } : rest, true, `Series ${n}: ${e.target.checked ? "skip" : "keep"} missing days`);
                }} /> skip missing days</label>}
              {type !== "bar" && <label>Dash <Field label={`Dash of series ${n}`} size={5} value={Array.isArray(s.dash) ? s.dash.join(", ") : ""} onApply={(x) => {
                const r = parseDash(x);
                if ("problem" in r) return r.problem;
                at(i, "dash", r.value, s.dash !== undefined, r.value ? `Series ${n}: dashed` : `Series ${n}: solid`);
              }} /></label>}
              {type !== "line" && <>
                <label>Width <Field label={`Width of series ${n}`} numeric size={3} value={shown(s.width)} onApply={(x) => {
                  if (x.trim() === "") { at(i, "width", undefined, s.width !== undefined, `Series ${n}: width 0.8`); return; }
                  const w = Number(x);
                  if (!(w > 0 && w <= 1)) return "A part of the slot, above 0 and at most 1";
                  at(i, "width", w, true, `Series ${n}: width ${w}`);
                }} /></label>
                <label>Shift <Field label={`Offset of series ${n}`} numeric size={3} value={shown(s.offset)} onApply={(x) => {
                  if (x.trim() === "") { at(i, "offset", undefined, s.offset !== undefined, `Series ${n}: centred`); return; }
                  const o = Number(x);
                  if (!(o >= -1 && o <= 1)) return "Between -1 and 1";
                  at(i, "offset", o, true, `Series ${n}: shift ${o}`);
                }} /></label>
              </>}
            </div>
          </div>
        );
      })}
      <datalist id="press-chart-producers">{Object.keys(OBSERVATION_PRODUCERS).map((p) => <option key={p} value={p}>observations</option>)}</datalist>
      <div className="press-block-row">
        <select aria-label="New series" value={preset} onChange={(e) => setPreset(e.target.value)}>
          {CHART_SERIES_PRESETS.map((p) => <option key={p.id} value={p.id}>{p.label}</option>)}
        </select>
        <button onClick={add}>Add series</button>
      </div>
    </div>
  );
}
