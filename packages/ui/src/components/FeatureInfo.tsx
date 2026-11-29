// GetFeatureInfo at a clicked point of the WMS preview: what the server answers there (time, place, the values of
// the layer's parameters), and on request the same point over the layer's times as a table with a sparkline.

import { useEffect, useState } from "react";
import type { JsonValue } from "@smartmet-layer-editor/core";
import type { PreviewFeatureInfoDto } from "@smartmet-layer-editor/server/dto";
import { getJson } from "../api";

export interface InfoPoint { i: number; j: number }
export interface FeatureInfoProps {
  /** the map's request parameters without the box, time and size */
  params: Record<string, string>;
  bbox: string;
  width: number;
  height: number;
  point: InfoPoint;
  time: string;
  times: string[];
  onClose: () => void;
}

type Obj = { [k: string]: JsonValue };
const isObj = (v: JsonValue | undefined): v is Obj => typeof v === "object" && v !== null && !Array.isArray(v);
/** The most times asked in one "Over time" (GetFeatureInfo is one request per time). */
export const MAX_SERIES = 48;
const PARALLEL = 4;

/** The answer as rows: the place first, then the features (nested ones as a.b). */
export function infoRows(info: JsonValue): [string, string][] {
  if (!isObj(info)) return [["Answer", JSON.stringify(info)]];
  const rows: [string, string][] = [];
  const text = (v: JsonValue) => (typeof v === "string" ? v : typeof v === "number" ? String(Math.round(v * 1000) / 1000) : JSON.stringify(v));
  for (const k of ["time", "location", "region", "longitude", "latitude"]) if (info[k] !== undefined) rows.push([k[0]!.toUpperCase() + k.slice(1), text(info[k]!)]);
  const walk = (v: JsonValue, prefix: string) => {
    if (isObj(v)) for (const [k, x] of Object.entries(v)) walk(x, prefix ? `${prefix}.${k}` : k);
    else rows.push([prefix, text(v)]);
  };
  if (info.features !== undefined) walk(info.features, "");
  for (const [k, v] of Object.entries(info)) if (!["time", "location", "region", "longitude", "latitude", "features"].includes(k)) walk(v, k);
  return rows;
}

/** The numeric features of an answer, by name. */
export function numericFeatures(info: JsonValue | undefined): Record<string, number> {
  const out: Record<string, number> = {};
  const walk = (v: JsonValue, prefix: string) => {
    if (isObj(v)) for (const [k, x] of Object.entries(v)) walk(x, prefix ? `${prefix}.${k}` : k);
    else if (typeof v === "number" && Number.isFinite(v)) out[prefix] = v;
  };
  if (isObj(info) && info.features !== undefined) walk(info.features, "");
  return out;
}

/** The times of a series: up to MAX_SERIES from the current one on (the last ones when it is near the end). */
export function seriesTimes(times: string[], current: string): string[] {
  const at = Math.max(0, times.indexOf(current));
  const start = Math.max(0, Math.min(at, times.length - MAX_SERIES));
  return times.slice(start, start + MAX_SERIES);
}

function Sparkline({ values }: { values: (number | undefined)[] }) {
  const ok = values.filter((v): v is number => v !== undefined);
  if (ok.length < 2) return null;
  const lo = Math.min(...ok), hi = Math.max(...ok), w = 160, h = 28;
  const x = (k: number) => (values.length > 1 ? (k / (values.length - 1)) * w : 0);
  const y = (v: number) => (hi === lo ? h / 2 : h - ((v - lo) / (hi - lo)) * (h - 4) - 2);
  const d = values.map((v, k) => (v === undefined ? "" : `${x(k).toFixed(1)},${y(v).toFixed(1)}`)).filter(Boolean).join(" ");
  return <svg className="info-spark" width={w} height={h} viewBox={`0 0 ${w} ${h}`} aria-hidden="true"><polyline points={d} fill="none" stroke="currentColor" strokeWidth="1.5" /></svg>;
}

export function FeatureInfo({ params, bbox, width, height, point, time, times, onClose }: FeatureInfoProps) {
  const ask = (t: string) => getJson<PreviewFeatureInfoDto>("/api/preview/featureinfo", { ...params, bbox, width: String(width), height: String(height), i: String(point.i), j: String(point.j), ...(t ? { time: t } : {}) });
  const [info, setInfo] = useState<JsonValue>();
  const [problem, setProblem] = useState<string>();
  const failure = (r: { status: number; body: unknown }) => {
    const b = r.body as { error?: string; text?: string } | undefined;
    return b?.text || b?.error || `The server answered ${r.status}`;
  };
  useEffect(() => {
    let live = true;
    setInfo(undefined); setProblem(undefined);
    ask(time).then((r) => { if (!live) return; if (r.ok) setInfo(r.value.info); else setProblem(failure(r)); },
      (e: unknown) => { if (live) setProblem(e instanceof Error ? e.message : String(e)); });
    return () => { live = false; };
  }, [JSON.stringify([params, bbox, width, height, point, time])]); // eslint-disable-line react-hooks/exhaustive-deps

  // Over time: the point at each time, a few requests at a time.
  const [series, setSeries] = useState<{ times: string[]; values: (Record<string, number> | undefined)[]; done: number }>();
  useEffect(() => { setSeries(undefined); }, [JSON.stringify([params, bbox, point])]); // eslint-disable-line react-hooks/exhaustive-deps
  const overTime = async () => {
    const ts = seriesTimes(times, time);
    const values: (Record<string, number> | undefined)[] = ts.map(() => undefined);
    let done = 0;
    setSeries({ times: ts, values: [...values], done });
    let next = 0;
    const worker = async () => {
      while (next < ts.length) {
        const k = next++;
        try { const r = await ask(ts[k]!); if (r.ok) values[k] = numericFeatures(r.value.info); } catch { /* left empty */ }
        done++;
        setSeries({ times: ts, values: [...values], done });
      }
    };
    await Promise.all(Array.from({ length: PARALLEL }, worker));
  };
  const names = series ? [...new Set(series.values.flatMap((v) => (v ? Object.keys(v) : [])))] : [];

  return (
    <section className="feature-info" aria-label="Values at the point">
      <div className="feature-info-head">
        <strong>Values at pixel {point.i}, {point.j}</strong>
        {times.length > 1 && <button onClick={() => { void overTime(); }} disabled={series !== undefined && series.done < series.times.length}
          title={`The point at up to ${MAX_SERIES} times from the one shown`}>Over time</button>}
        <button aria-label="Close the values" onClick={onClose}>×</button>
      </div>
      {problem && <pre className="error preview-error" role="alert">{problem}</pre>}
      {!problem && info === undefined && <p className="note">Asking the server…</p>}
      {info !== undefined && (
        <table className="caps-table" aria-label="GetFeatureInfo answer">
          <tbody>{infoRows(info).map(([k, v]) => <tr key={k}><th scope="row">{k}</th><td>{v}</td></tr>)}</tbody>
        </table>
      )}
      {series && (
        <>
          {series.done < series.times.length && <p className="note" role="status">{series.done} / {series.times.length} times</p>}
          {names.map((n) => <div key={n} className="info-series"><span>{n}</span> <Sparkline values={series.values.map((v) => v?.[n])} /></div>)}
          <details>
            <summary>The values</summary>
            <table className="caps-table" aria-label="Values over time">
              <thead><tr><th>Time</th>{names.map((n) => <th key={n}>{n}</th>)}</tr></thead>
              <tbody>{series.times.map((t, k) => (
                <tr key={t}><td>{t}</td>{names.map((n) => { const v = series.values[k]?.[n]; return <td key={n}>{v === undefined ? "" : Math.round(v * 100) / 100}</td>; })}</tr>
              ))}</tbody>
            </table>
          </details>
        </>
      )}
    </section>
  );
}
