// The chart form of the Press editor: the period presets, the series presets and the rules of a press `chart`
// (docs/press-layers.md 15): observation series (a station type of the observation engine, read for
// `location.fmisid`), the aggregate every series needs with monthly slots, and the class a series is coloured by.

import type { JsonValue } from "../types.js";

type Obj = { [k: string]: JsonValue };
const isObj = (v: JsonValue | undefined): v is Obj => typeof v === "object" && v !== null && !Array.isArray(v);

/** Observation station types a chart series reads from the observation engine, with the daily or monthly parameters. */
export const OBSERVATION_PRODUCERS: Record<string, string[]> = {
  opendata_daily: ["MaximumTemperature", "MinimumTemperature", "rrmon"],
  daily: ["tmax", "tmin", "tday", "rrday"],
};

export const isObservationProducer = (p: JsonValue | undefined): boolean => typeof p === "string" && Object.hasOwn(OBSERVATION_PRODUCERS, p);

export const CHART_SERIES_TYPES = ["line", "bar", "reference"] as const;
export const CHART_AGGREGATES = ["min", "max", "mean", "sum"] as const;

/** The period choices of the form: each is the whole `period` value. */
export const CHART_PERIODS: { id: string; label: string; period: Obj }[] = [
  { id: "month", label: "This month so far", period: { from: "month_start", to: { day: 0 } } },
  { id: "30", label: "The last 30 days", period: { from: { day: -30 }, to: { day: -1 } } },
  { id: "60", label: "The last 60 days", period: { from: { day: -60 }, to: { day: -1 } } },
  { id: "year", label: "The last 12 months, by month", period: { from: { month_start: true, months: -11 }, to: { day: -1 }, step: "month" } },
];

const same = (a: JsonValue | undefined, b: JsonValue | undefined): boolean => JSON.stringify(norm(a)) === JSON.stringify(norm(b));
// a period with its defaults filled in, keys sorted, so that equal periods compare equal
function norm(v: JsonValue | undefined): JsonValue {
  const p = isObj(v) ? v : {};
  const end = (x: JsonValue | undefined, start: boolean): JsonValue => {
    if (x === "month_start" || x === undefined && start) return { day: 0, months: 0, month_start: true };
    const o = isObj(x) ? x : {};
    return { day: typeof o.day === "number" ? o.day : 0, months: typeof o.months === "number" ? o.months : 0, month_start: o.month_start === true };
  };
  return { from: end(p.from, true), to: end(p.to, false), step: p.step === "month" ? "month" : "day" };
}

/** The id of the period choice the chart's `period` is, else "" (a period of its own). */
export const chartPeriodId = (period: JsonValue | undefined): string => CHART_PERIODS.find((c) => same(c.period, period))?.id ?? "";

/** The series the form adds: observations of a station, forecasts and normals at the chart location. */
export const CHART_SERIES_PRESETS: { id: string; label: string; series: Obj; colour: string }[] = [
  { id: "obs_tmax", label: "Observed highest temperature", colour: "#d62728",
    series: { type: "line", producer: "opendata_daily", parameter: "MaximumTemperature", class: "tmax" } },
  { id: "obs_tmin", label: "Observed lowest temperature", colour: "#1f77b4",
    series: { type: "line", producer: "opendata_daily", parameter: "MinimumTemperature", class: "tmin" } },
  { id: "obs_rr", label: "Observed daily precipitation", colour: "#2ca02c",
    series: { type: "bar", producer: "daily", parameter: "rrday", class: "rain", min_value: 0 } },
  { id: "obs_rrmon", label: "Observed monthly precipitation", colour: "#2ca02c",
    series: { type: "bar", producer: "opendata_daily", parameter: "rrmon", class: "rain", aggregate: { function: "sum", allow_missing: true } } },
  { id: "fc_tmax", label: "Forecast day maximum temperature", colour: "#d62728",
    series: { type: "line", parameter: "Temperature", class: "tmax", aggregate: { function: "max", hours: [8, 19], allow_missing: true } } },
  { id: "fc_tmin", label: "Forecast night minimum temperature", colour: "#1f77b4",
    series: { type: "line", parameter: "Temperature", class: "tmin", aggregate: { function: "min", hours: [-6, 6], allow_missing: true } } },
  { id: "fc_rr", label: "Forecast daily precipitation", colour: "#2ca02c",
    series: { type: "bar", parameter: "Precipitation1h", class: "rain", min_value: 0, aggregate: { function: "sum", hours: [0, 23] } } },
];

/** A class not used by the other series: base, else base_2, base_3, … */
export function unusedClass(series: JsonValue[] | undefined, base: string): string {
  const used = new Set((series ?? []).map((s) => (isObj(s) && typeof s.class === "string" ? s.class : "series")));
  if (!used.has(base)) return base;
  for (let i = 2; ; i++) if (!used.has(`${base}_${i}`)) return `${base}_${i}`;
}

/** The colour of a series class in the product's `defs.styles`: the stroke of a line or mark, the fill of a bar. */
export function seriesColour(styles: JsonValue | undefined, cls: string, type: JsonValue | undefined): string | undefined {
  const rule = isObj(styles) ? styles[`.${cls}`] : undefined;
  const v = isObj(rule) ? rule[type === "bar" ? "fill" : "stroke"] : undefined;
  return typeof v === "string" ? v : undefined;
}

/** The `defs.styles` rule of a series class with the colour: a stroke (line, reference) or a fill without a stroke (bar). */
export function seriesStyle(type: JsonValue | undefined, colour: string, rule?: JsonValue): Obj {
  const r: Obj = isObj(rule) ? { ...rule } : {};
  // a bar has no outline; a line or mark is not filled (a CSS fill would fill a polyline)
  if (type === "bar") { r.fill = colour; r.stroke = "none"; } else { r.stroke = colour; delete r.fill; r["stroke-width"] ??= type === "line" ? "1.5" : "1"; }
  return r;
}

/**
 * The aggregate a series gets when the chart turns to monthly slots (every series then needs one): an observation
 * series only the function, a sum for bars, else the mean of the days; a querydata series also its window.
 */
export function monthlyAggregate(series: JsonValue): Obj | undefined {
  if (!isObj(series) || isObj(series.aggregate)) return undefined;
  const fn = series.type === "bar" ? "sum" : "mean";
  return isObservationProducer(series.producer) ? { function: fn, allow_missing: true } : { function: fn, hours: [0, 23], allow_missing: true };
}

/** A dash pattern typed as "2, 1": non-negative numbers; empty is none. */
export function parseDash(text: string): { value: number[] | undefined } | { problem: string } {
  const parts = text.split(/[\s,;]+/).filter((p) => p !== "");
  if (parts.length === 0) return { value: undefined };
  const out = parts.map(Number);
  if (out.some((n) => !Number.isFinite(n) || n < 0)) return { problem: "Numbers 0 or more, e.g. 2, 1" };
  return { value: out };
}

/** What is wrong with the chart for the server (docs 15.1), in words for the form; empty when nothing. */
export function chartProblems(chart: JsonValue): string[] {
  if (!isObj(chart)) return [];
  const out: string[] = [];
  const series = Array.isArray(chart.series) ? chart.series : [];
  const loc = isObj(chart.location) ? chart.location : {};
  if (series.length === 0) out.push("Add a series: a chart needs at least one");
  if (series.some((s) => isObj(s) && isObservationProducer(s.producer ?? chart.producer)) && typeof loc.fmisid !== "number")
    out.push("An observation series needs the station (fmisid)");
  const step = isObj(chart.period) ? chart.period.step : undefined;
  if (step === "month" && series.some((s) => isObj(s) && !isObj(s.aggregate))) out.push("Monthly slots need an aggregate in every series");
  return out;
}
